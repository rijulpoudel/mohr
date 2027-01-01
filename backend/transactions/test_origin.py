from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from decimal import Decimal
from threading import Barrier
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import IntegrityError, connections
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase, APITransactionTestCase

from accounts.models import Account, AccountType
from categories.models import Category
from config.pilot import OWNER_EMAIL, OWNER_GROUP
from plaid_integration.models import (
    PlaidAccountLink,
    PlaidConnection,
    TransactionsUpdateStatus,
)
from transactions.models import Transaction
from transactions.selectors import reporting_transactions

PREVIEW = "/api/transactions/origin/preview/"
IMPORT = "/api/transactions/origin/import/"


class OriginFixtures:
    def setUp(self):
        super().setUp()
        self.owner = get_user_model().objects.create_user(email=OWNER_EMAIL)
        self.owner.groups.create(name=OWNER_GROUP)
        self.other = get_user_model().objects.create_user(email="other@example.com")
        self.enterContext(
            self.settings(
                PRODUCTION=True,
                DEBUG=False,
                GOOGLE_AUTH_ENABLED=False,
                MOHR_PRIVATE_PILOT=True,
                PLAID_PILOT_USER_ID=self.owner.pk,
            )
        )
        self.client.force_login(self.owner)
        self.account = Account.objects.create(
            user=self.owner,
            name="Main",
            account_type=AccountType.CHECKING,
            opening_balance="401.00",
        )
        self.food = Category.objects.create(
            user=self.owner, name="Food", category_type="expense"
        )
        self.row = {
            "date": "2023-05-06",
            "amount": "11.02",
            "transaction_type": "expense",
            "note": "Example cafe",
            "account": "Main",
            "category": " Food ",
            "is_transfer": False,
        }

    def preview(self, *rows):
        response = self.client.post(PREVIEW, {"rows": rows}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def submit(self, preview, *rows):
        return self.client.post(
            IMPORT,
            {"rows": rows, "preview_token": preview["preview_token"]},
            format="json",
        )


class OriginImportTests(OriginFixtures, APITestCase):
    def test_preview_does_not_write_and_confirm_saves_only_archived_history(self):
        rows = [
            self.row,
            {**self.row, "amount": "5.80", "category": "Books", "note": "River"},
            {**self.row, "transaction_type": "income", "category": "Pay"},
            {**self.row, "amount": "9.99", "is_transfer": True},
        ]
        preview = self.preview(*rows)
        self.assertEqual(preview["accepted"], [0, 1, 2, 3])
        self.assertEqual(preview["imported"], 0)
        self.assertEqual(preview["duplicates"], 0)
        self.assertEqual(preview["skipped"], 0)
        self.assertTrue(preview["balance_unchanged"])
        self.assertNotIn("Example cafe", str(preview))
        self.assertFalse(Transaction.objects.exists())
        self.assertEqual(Account.objects.count(), 1)
        self.assertEqual(Category.objects.count(), 1)

        response = self.submit(preview, *rows)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json(), {**preview, "imported": 4})
        history = Account.objects.get(is_archived=True)
        self.assertEqual(history.user, self.owner)
        self.assertIn("Origin", history.name)
        self.assertIn("Main", history.name)
        self.account.refresh_from_db()
        self.assertEqual(self.account.current_balance, Decimal("401.00"))
        self.assertEqual(
            Transaction.objects.filter(source="manual", account=history).count(), 4
        )
        self.assertEqual(Transaction.objects.filter(category=self.food).count(), 2)
        self.assertEqual(reporting_transactions(self.owner).count(), 3)
        self.assertEqual(Category.objects.filter(is_archived=True).count(), 2)
        self.assertFalse(PlaidAccountLink.objects.exists())
        self.assertEqual(Transaction.objects.get(note="River").amount, Decimal("5.80"))
        result = self.client.get("/api/transactions/")
        self.assertEqual(len(result.json()), 4)
        self.assertNotIn("origin_fingerprint", result.json()[0])

    def test_blank_names_leave_uncategorized_available_for_bank_sync(self):
        row = {**self.row, "account": "", "category": "uncategorized", "note": ""}
        self.assertEqual(self.submit(self.preview(row), row).status_code, 200)
        self.assertFalse(Category.objects.filter(name__iexact="uncategorized").exists())
        saved = Transaction.objects.get()
        self.assertTrue(saved.category.name)
        self.assertTrue(saved.account.name)
        self.assertTrue(saved.account.is_archived)

    def test_later_files_reuse_archive_and_never_attach_to_a_manual_namesake(self):
        unrelated = Account.objects.create(
            user=self.owner,
            account_type="cash",
            opening_balance="9.00",
            name="Origin · Main",
            is_archived=True,
        )
        row = {**self.row, "category": "Books"}
        other = {
            **row,
            "note": "Another shop",
            "amount": "8.12",
            "account": " MAIN ",
            "category": "books",
        }
        for record in [row, other]:
            self.assertEqual(self.submit(self.preview(record), record).status_code, 200)
        self.assertEqual(Account.objects.count(), 3)
        self.assertFalse(unrelated.transactions.exists())
        self.assertEqual(Category.objects.count(), 2)
        self.assertEqual(
            Transaction.objects.order_by()
            .values("account", "category")
            .distinct()
            .count(),
            1,
        )

    def test_preview_is_bound_to_owner_payload_and_eligible_positions(self):
        preview = self.preview(self.row)
        changed = {**self.row, "note": "Different shop"}
        self.assertEqual(self.submit(preview, changed).status_code, 409)
        tampered = {"preview_token": preview["preview_token"] + "x"}
        self.assertEqual(self.submit(tampered, self.row).status_code, 409)
        self.assertFalse(Transaction.objects.exists())
        Transaction.objects.create(
            user=self.owner,
            account=self.account,
            category=self.food,
            transaction_type="expense",
            date=self.row["date"],
            amount=self.row["amount"],
            note="Shop",
        )
        self.assertEqual(self.submit(preview, self.row).status_code, 409)
        self.assertEqual(Transaction.objects.count(), 1)
        self.assertEqual(Account.objects.count(), 1)
        fresh = self.preview(self.row)
        self.assertEqual(fresh["accepted"], [])
        self.assertEqual(fresh["duplicates"], 1)

    def test_preview_expires_in_fifteen_minutes(self):
        with patch("django.core.signing.time.time", return_value=1_000_000_000):
            preview = self.preview(self.row)
        self.assertEqual(self.submit(preview, self.row).status_code, 409)
        self.assertFalse(Transaction.objects.exists())

    def test_repeated_file_and_edited_import_are_idempotent(self):
        copy = {
            **self.row,
            "note": " EXAMPLE  CAFE ",
            "category": "Other",
            "account": " mAin ",
        }
        other = {**self.row, "note": "Separate vendor"}
        rows = [self.row, copy, other]
        preview = self.preview(*rows)
        self.assertEqual(preview["accepted"], [0, 2])
        self.assertEqual(preview["duplicates"], 1)
        self.assertEqual(self.submit(preview, *rows).status_code, 200)
        self.assertEqual(self.submit(preview, *rows).status_code, 409)
        Transaction.objects.all().update(
            note="New note", date=date(2022, 1, 1), amount="9.99"
        )
        fresh = self.preview(*rows)
        self.assertEqual(fresh["duplicates"], 3)
        self.assertEqual(fresh["accepted"], [])
        self.assertEqual(self.submit(fresh, *rows).json()["imported"], 0)
        self.assertEqual(Transaction.objects.count(), 2)

    def test_same_price_different_merchant_or_account_survives_batch_boundaries(self):
        second_account = {**self.row, "account": "Travel"}
        second_vendor = {**self.row, "note": "Other seller"}
        together = self.preview(self.row, second_account, second_vendor)
        self.assertEqual(together["accepted"], [0, 1, 2])
        self.assertEqual(self.submit(self.preview(self.row), self.row).status_code, 200)
        separate = self.preview(second_account, second_vendor)
        self.assertEqual(separate["accepted"], [0, 1])
        self.assertEqual(
            self.submit(separate, second_account, second_vendor).status_code, 200
        )
        self.assertEqual(Account.objects.filter(is_archived=True).count(), 2)
        self.assertEqual(
            self.preview(second_account, second_vendor, self.row)["duplicates"], 3
        )

    def test_cutoff_skips_bank_history_and_future_dates(self):
        connection = PlaidConnection.objects.create(
            user=self.owner,
            item_id="test",
            institution_name="Test Bank",
            transactions_update_status=TransactionsUpdateStatus.HISTORICAL_UPDATE_COMPLETE,
        )
        link = PlaidAccountLink.objects.create(
            user=self.owner,
            connection=connection,
            account=self.account,
            plaid_account_id="main",
            plaid_type="depository",
            plaid_subtype="checking",
            mask="5678",
        )
        self.assertEqual(
            self.client.post(PREVIEW, {"rows": [self.row]}, format="json").status_code,
            409,
        )
        link.anchor_applied_at = timezone.now()
        link.save()
        recent = {
            **self.row,
            "date": (timezone.localdate() - timedelta(days=40)).isoformat(),
        }
        future = {**self.row, "date": "9999-12-31"}
        preview = self.preview(self.row, recent, future)
        self.assertEqual(preview["accepted"], [0])
        self.assertEqual(preview["skipped"], 2)
        Transaction.objects.create(
            user=self.owner,
            account=self.account,
            category=self.food,
            date=self.row["date"],
            amount="18.91",
            transaction_type="expense",
            source="plaid",
            connection=connection,
            plaid_transaction_id="test-charge",
        )
        self.assertEqual(
            self.submit(preview, self.row, recent, future).status_code, 409
        )
        previous = {**self.row, "date": "2023-05-05"}
        updated = self.preview(self.row, recent, future, previous)
        self.assertEqual(updated["accepted"], [3])
        self.assertEqual(updated["skipped"], 3)
        self.assertEqual(Transaction.objects.count(), 1)

    def test_failure_after_creating_archives_rolls_back_entire_batch(self):
        row = {**self.row, "category": "New category"}
        preview = self.preview(row)
        with patch.object(
            Transaction.objects, "bulk_create", side_effect=IntegrityError()
        ):
            self.assertEqual(self.submit(preview, row).status_code, 409)
        self.assertFalse(Transaction.objects.exists())
        self.assertEqual(Category.objects.count(), 1)
        self.assertEqual(Account.objects.count(), 1)
        self.assertEqual(self.submit(preview, row).status_code, 200)

    def test_max_batch_fits_in_one_atomic_import_and_repeating_is_safe(self):
        rows = [
            {**self.row, "note": f"Merchant {i}", "amount": f"{i + 1}.25"}
            for i in range(3000)
        ]
        preview = self.preview(*rows)
        self.assertEqual(len(preview["accepted"]), 3000)
        response = self.submit(preview, *rows)
        self.assertEqual(response.json()["imported"], 3000)
        self.assertEqual(self.preview(*rows)["duplicates"], 3000)
        self.assertEqual(Transaction.objects.count(), 3000)
        self.assertEqual(Account.objects.count(), 2)

    def test_first_bank_sync_window_is_protected_before_linking_any_account(self):
        today = date(2027, 1, 1)
        rows = [
            {**self.row, "date": (today - timedelta(days=offset)).isoformat()}
            for offset in (91, 90, 89, 0)
        ]
        with patch("transactions.origin.reporting_date", return_value=today):
            preview = self.preview(*rows)
            self.assertEqual(preview["accepted"], [0])
            self.assertEqual(preview["skipped"], 3)
            self.assertEqual(self.submit(preview, *rows).json()["imported"], 1)
        self.assertEqual(Transaction.objects.get().date, today - timedelta(days=91))

    def test_unknown_bank_history_and_explicit_future_dates_cannot_import(self):
        future = {**self.row, "date": "9999-12-31"}
        preview = self.preview(future)
        self.assertEqual(preview["skipped"], 1)
        self.assertEqual(preview["accepted"], [])
        PlaidConnection.objects.create(
            user=self.owner, item_id="importing", institution_name="Pending"
        )
        self.assertEqual(
            self.client.post(PREVIEW, {"rows": [self.row]}, format="json").status_code,
            409,
        )
        self.assertFalse(Transaction.objects.exists())

    def test_bad_rows_and_extra_fields_cannot_post_or_overwrite_data(self):
        for invalid in (
            {"amount": 0.1},
            {"amount": "0.00"},
            {"amount": "1.005"},
            {"amount": "-1.25"},
            {"amount": "10000000000.00"},
            {"amount": "1e2"},
            {"date": "2024-02-31"},
            {"date": "20240101"},
            {"date": "bad"},
            {"transaction_type": "credit"},
            {"is_transfer": "false"},
            {"is_pending": True},
            {"is_planned": True},
            {"source": "plaid"},
            {"user": self.other.pk},
            {"account": self.account.pk},
            {"category": self.food.pk},
            {"note": "a" * 1001},
            {"category": "b" * 101},
            {"account": "c" * 101},
            {"note": "\x00"},
            {"provider_name": "untrusted"},
        ):
            with self.subTest(fields=list(invalid)):
                response = self.client.post(
                    PREVIEW,
                    {"rows": [self.row, {**self.row, **invalid}]},
                    format="json",
                )
                self.assertEqual(response.status_code, 400, response.content)
        for data in (
            [],
            {},
            {"rows": []},
            {"rows": [self.row] * 3001},
            {"rows": [self.row], "user": self.owner.pk},
        ):
            self.assertEqual(
                self.client.post(PREVIEW, data, format="json").status_code, 400
            )
        self.assertEqual(
            self.client.post(IMPORT, {"rows": [self.row]}, format="json").status_code,
            400,
        )
        self.assertFalse(Transaction.objects.exists())
        self.assertEqual(Account.objects.count(), 1)
        self.assertEqual(Category.objects.count(), 1)

    def test_reject_wrong_owner_missing_session_public_site_and_no_csrf(self):
        body = {"rows": [self.row]}
        preview = self.preview(self.row)
        for path in (PREVIEW, IMPORT):
            data = (
                body
                if path == PREVIEW
                else {**body, "preview_token": preview["preview_token"]}
            )
            with self.settings(MOHR_PRIVATE_PILOT=False):
                self.assertEqual(
                    self.client.post(path, data, format="json").status_code, 404
                )
            self.assertEqual(self.client.get(path).status_code, 405)
            self.assertEqual(
                APIClient().post(path, data, format="json").status_code, 401
            )
            other = APIClient()
            other.force_login(self.other)
            self.assertIn(other.post(path, data, format="json").status_code, (401, 404))
            csrf = APIClient(enforce_csrf_checks=True)
            csrf.force_login(self.owner)
            self.assertEqual(csrf.post(path, data, format="json").status_code, 403)
        self.assertFalse(Transaction.objects.exists())

    def test_other_user_activity_cannot_change_import_eligibility(self):
        account = Account.objects.create(
            user=self.other, name="Main", account_type="checking", opening_balance=0
        )
        category = Category.objects.create(
            user=self.other, name="Food", category_type="expense"
        )
        connection = PlaidConnection.objects.create(
            user=self.other, item_id="other", institution_name="Other"
        )
        Transaction.objects.create(
            user=self.other,
            account=account,
            category=category,
            amount=self.row["amount"],
            transaction_type="expense",
            date=self.row["date"],
            source="plaid",
            connection=connection,
            plaid_transaction_id="outside",
        )
        self.assertEqual(self.submit(self.preview(self.row), self.row).status_code, 200)
        owned = Transaction.objects.get(user=self.owner)
        self.assertEqual(owned.category, self.food)
        self.assertEqual(owned.account.user, self.owner)


class ConcurrentOriginImportTests(OriginFixtures, APITransactionTestCase):
    def test_two_confirmations_commit_once(self):
        preview = self.preview(self.row)
        barrier = Barrier(2)

        def send():
            try:
                client = APIClient()
                client.force_login(self.owner)
                barrier.wait(timeout=5)
                return client.post(
                    IMPORT,
                    {"rows": [self.row], "preview_token": preview["preview_token"]},
                    format="json",
                ).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(lambda _: send(), range(2))), [200, 409])
        self.assertEqual(Transaction.objects.count(), 1)
        self.assertEqual(Account.objects.count(), 2)
