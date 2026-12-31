from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime
from threading import Barrier
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.db import connections
from django.test import skipUnlessDBFeature
from rest_framework.test import APIClient, APITestCase, APITransactionTestCase

from accounts.models import Account
from categories.models import Category
from plaid_integration.models import PlaidAccountLink, PlaidConnection
from planning.models import Bill, BillReview
from transactions.models import Transaction

HISTORY = "/api/planning/history/"
BILLS = "/api/planning/bills/"


def dismissal(pk):
    return f"/api/planning/dismissals/{pk}/"


class ChargeFixtures:
    @classmethod
    def seed(cls):
        cls.owner = get_user_model().objects.create_user("owner@example.com")
        cls.other = get_user_model().objects.create_user("other@example.com")
        cls.account = Account.objects.create(
            user=cls.owner,
            name="Everyday",
            account_type="checking",
            opening_balance="100.00",
        )
        cls.category = Category.objects.create(
            user=cls.owner, name="Leisure", category_type="expense"
        )
        cls.charge = Transaction.objects.create(
            user=cls.owner,
            account=cls.account,
            category=cls.category,
            note="Music",
            date=date(2025, 4, 30),
            amount="12.90",
            transaction_type="expense",
        )
        cls.bill = {
            "source_transaction": cls.charge.pk,
            "account": cls.account.pk,
            "name": "My subscription",
            "kind": "subscription",
            "amount": "13.00",
            "frequency": "monthly",
            "start_date": "2025-05-31",
            "next_index": 0,
            "paused": False,
        }

    def add(self, **changes):
        row = {
            "user": self.owner,
            "account": self.account,
            "category": self.category,
            "transaction_type": "expense",
            "note": "Subscription",
            "date": date(2025, 5, 1),
            "amount": "19.95",
        }
        if "connection" in changes:
            row.update(source="plaid", plaid_transaction_id=changes["provider_name"])
        return Transaction.objects.create(**{**row, **changes})


class ChargeHistoryTests(ChargeFixtures, APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.seed()

    def setUp(self):
        self.client.force_authenticate(self.owner)

    def accept(self, **changes):
        return self.client.post(BILLS, {**self.bill, **changes}, format="json")

    def test_only_settled_named_charges_with_no_extra_account_or_bank_fields(self):
        bank = PlaidConnection.objects.create(
            user=self.owner, item_id="bank", institution_name="Example"
        )
        posted = self.add(connection=bank, provider_name="Cable", note="Personal note")
        self.add(connection=bank, provider_name="Pending", is_pending=True)
        self.add(connection=bank, provider_name="Removed", is_provider_removed=True)
        self.add(
            connection=bank,
            provider_name="Old",
            is_superseded=True,
            superseded_by=posted,
        )
        self.add(note=" ")
        self.add(is_planned=True)
        self.add(is_transfer=True)
        self.add(date=date(9999, 1, 1))
        income = Category.objects.create(
            user=self.owner, name="Pay", category_type="income"
        )
        self.add(category=income, transaction_type="income")
        self.add(
            category=income, transaction_type="income", refund_category=self.category
        )
        with self.assertNumQueries(2):
            result = self.client.get(HISTORY)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result["Cache-Control"], "private, no-store")
        self.assertEqual(
            result.json(),
            [
                {
                    "id": posted.pk,
                    "account": self.account.pk,
                    "name": "Cable",
                    "date": "2025-05-01",
                    "amount": "19.95",
                    "review": None,
                },
                {
                    "id": self.charge.pk,
                    "account": self.account.pk,
                    "name": "Music",
                    "date": "2025-04-30",
                    "amount": "12.90",
                    "review": None,
                },
            ],
        )
        link = PlaidAccountLink.objects.create(
            user=self.owner,
            account=self.account,
            connection=bank,
            plaid_account_id="card",
        )
        self.assertEqual(self.client.get(HISTORY).json(), [])
        self.assertEqual(self.accept().status_code, 404)
        link.delete()
        self.account.is_archived = True
        self.account.save()
        self.assertEqual(self.client.get(HISTORY).json(), [])
        self.assertEqual(self.client.post(dismissal(posted.pk)).status_code, 404)

    @patch(
        "django.utils.timezone.now",
        return_value=datetime(2025, 5, 1, 0, 30, tzinfo=UTC),
    )
    def test_history_and_writes_use_the_same_local_day(self, now):
        early = self.add()
        self.client.credentials(HTTP_X_MOHR_TIME_ZONE="America/Chicago")
        self.assertEqual(
            [r["id"] for r in self.client.get(HISTORY).json()], [self.charge.pk]
        )
        self.assertEqual(self.accept(source_transaction=early.pk).status_code, 404)
        self.assertEqual(self.client.post(dismissal(early.pk)).status_code, 404)

    def test_cross_owner_and_malformed_links_are_invisible(self):
        other_account = Account.objects.create(
            user=self.other, name="Other", account_type="cash", opening_balance="0.00"
        )
        other_category = Category.objects.create(
            user=self.other, name="Other", category_type="expense"
        )
        other_bank = PlaidConnection.objects.create(
            user=self.other, item_id="bank", institution_name="Other"
        )
        hidden = [
            self.add(user=self.other, account=other_account, category=other_category),
            self.add(account=other_account),
            self.add(category=other_category),
            self.add(connection=other_bank, provider_name="Other"),
            self.add(is_transfer=True),
        ]
        self.assertEqual(
            [r["id"] for r in self.client.get(HISTORY).json()], [self.charge.pk]
        )
        for pk in [0, 2**64, 1000000, *(row.pk for row in hidden)]:
            with self.subTest(pk=pk):
                self.assertEqual(self.client.post(dismissal(pk)).status_code, 404)
                self.assertEqual(self.client.delete(dismissal(pk)).status_code, 404)
                if 0 < pk < 2**63:
                    self.assertEqual(
                        self.accept(source_transaction=pk).status_code, 404
                    )
        self.assertFalse(Bill.objects.exists())

    def test_dismiss_restore_and_accept_never_change_a_transaction_or_balance(self):
        self.account.refresh_from_db()
        before = list(Transaction.objects.values())
        balance = self.account.current_balance
        url = dismissal(self.charge.pk)
        for _ in range(2):
            self.assertEqual(self.client.post(url).status_code, 204)
        self.assertEqual(self.client.get(HISTORY).json()[0]["review"], "dismissed")
        self.assertEqual(self.accept().status_code, 400)
        self.assertFalse(Bill.objects.exists())
        for _ in range(2):
            self.assertEqual(self.client.delete(url).status_code, 204)
        self.assertIsNone(self.client.get(HISTORY).json()[0]["review"])
        result = self.accept()
        self.assertEqual(result.status_code, 201)
        pk = result.json()["id"]
        expected = {**self.bill, "id": pk}
        del expected["source_transaction"]
        self.assertEqual(result.json(), expected)
        self.assertEqual(self.client.get(HISTORY).json()[0]["review"], "tracked")
        self.assertEqual(self.accept().status_code, 400)
        self.assertEqual(Bill.objects.count(), 1)
        self.assertEqual(self.client.post(url).status_code, 400)
        self.assertEqual(self.client.delete(url).status_code, 400)
        detail = f"{BILLS}{pk}/"
        self.assertEqual(
            self.client.patch(
                detail, {"source_transaction": self.charge.pk}, format="json"
            ).status_code,
            400,
        )
        self.assertEqual(self.client.delete(detail).status_code, 204)
        self.assertIsNone(self.client.get(HISTORY).json()[0]["review"])
        self.assertEqual(list(Transaction.objects.values()), before)
        self.assertEqual(self.account.current_balance, balance)

    def test_invalid_source_or_account_cannot_create_a_schedule(self):
        second = Account.objects.create(
            user=self.owner,
            name="Savings",
            account_type="savings",
            opening_balance="25.00",
        )
        for source in (None, 0, -1, True, str(self.charge.pk), 2**64, [], {}):
            with self.subTest(source=source):
                self.assertEqual(
                    self.accept(source_transaction=source).status_code, 400
                )
        self.assertEqual(self.accept(account=second.pk).status_code, 400)
        self.assertFalse(Bill.objects.exists())
        self.assertIsNone(self.client.get(HISTORY).json()[0]["review"])

    def test_renamed_schedule_stays_with_original_merchant_after_edits_or_deletion(
        self,
    ):
        second = self.add(note="  POS Purchase   ＭＵＳＩＣ #13579 ")
        third = self.add(note="Music*1234")
        other = Account.objects.create(
            user=self.owner, name="Other", account_type="cash", opening_balance="0.00"
        )

        def states():
            return {row["id"]: row["review"] for row in self.client.get(HISTORY).json()}

        self.assertEqual(self.accept().status_code, 201)
        self.assertEqual(
            states(),
            {self.charge.pk: "tracked", second.pk: "tracked", third.pk: "tracked"},
        )
        self.assertEqual(self.accept(source_transaction=second.pk).status_code, 400)
        self.assertEqual(self.client.post(dismissal(third.pk)).status_code, 400)
        self.charge.note = "An unrelated purchase"
        self.charge.save()
        second.account = other
        second.save()
        self.assertEqual(
            states(), {self.charge.pk: None, second.pk: None, third.pk: "tracked"}
        )
        self.charge.delete()
        self.assertEqual(states(), {second.pk: None, third.pk: "tracked"})
        self.assertEqual(self.accept(source_transaction=third.pk).status_code, 400)
        self.assertEqual(Bill.objects.count(), 1)
        self.assertEqual(
            self.accept(source_transaction=second.pk, account=other.pk).status_code, 201
        )

    def test_dismissal_stays_on_merchant_and_can_be_restored_from_another_charge(self):
        self.charge.note = "  ACH DEBIT  Résumé.com  #123456"
        self.charge.save()
        self.assertEqual(self.client.post(dismissal(self.charge.pk)).status_code, 204)
        self.charge.delete()
        match = self.add(note="Re\u0301sume\u0301  COM")
        self.assertEqual(self.client.get(HISTORY).json()[0]["review"], "dismissed")
        self.assertEqual(self.accept(source_transaction=match.pk).status_code, 400)
        self.assertEqual(self.client.delete(dismissal(match.pk)).status_code, 204)
        self.assertIsNone(self.client.get(HISTORY).json()[0]["review"])
        self.assertEqual(self.accept(source_transaction=match.pk).status_code, 201)

    def test_malformed_foreign_schedule_cannot_be_read_or_changed(self):
        foreign = Account.objects.create(
            user=self.other,
            name="Private",
            account_type="checking",
            opening_balance="0.00",
        )
        bill = Bill.objects.create(
            user=self.other,
            account=foreign,
            name="Private plan",
            amount="10.00",
            frequency="monthly",
            kind="bill",
            start_date=self.charge.date,
        )
        self.assertEqual(self.client.post(dismissal(self.charge.pk)).status_code, 204)
        review = BillReview.objects.get()
        review.bill = bill
        with self.assertRaises(ValidationError):
            review.full_clean()
        review.save()
        self.assertEqual(self.client.get(HISTORY).json(), [])
        self.assertEqual(self.client.delete(dismissal(self.charge.pk)).status_code, 404)
        self.assertEqual(self.accept().status_code, 404)
        self.assertEqual(BillReview.objects.get().bill_id, bill.pk)

    def test_dismissal_requires_csrf_protection(self):
        client = APIClient(enforce_csrf_checks=True)
        client.force_login(
            self.owner, backend="django.contrib.auth.backends.ModelBackend"
        )
        url = dismissal(self.charge.pk)
        self.assertEqual(client.get(HISTORY).status_code, 200)
        self.assertEqual(client.post(url).status_code, 403)
        self.assertEqual(client.delete(url).status_code, 403)
        self.assertFalse(BillReview.objects.exists())

    def test_authentication_and_methods(self):
        url = dismissal(self.charge.pk)
        self.assertEqual(self.client.get(url).status_code, 405)
        self.assertEqual(self.client.put(url).status_code, 405)
        self.assertEqual(self.client.post(HISTORY).status_code, 405)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(HISTORY).status_code, 401)
        self.assertEqual(self.client.post(url).status_code, 401)
        self.assertEqual(self.client.delete(url).status_code, 401)
        self.assertEqual(self.accept().status_code, 401)
        self.assertFalse(Bill.objects.exists())


class ConcurrentReviewTests(ChargeFixtures, APITransactionTestCase):
    @skipUnlessDBFeature("has_select_for_update")
    def test_two_tabs_reviewing_different_charges_for_one_merchant(self):
        self.seed()
        other = self.add(note="Music #9900")

        def submit(action):
            try:
                client = APIClient()
                client.force_authenticate(self.owner)
                ready.wait(timeout=10)
                if action == "dismiss":
                    return client.post(dismissal(other.pk)).status_code
                body = {**self.bill, "source_transaction": action}
                return client.post(BILLS, body, format="json").status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            for second in (other.pk, "dismiss"):
                with self.subTest(second=second):
                    ready = Barrier(2)
                    results = sorted(pool.map(submit, [self.charge.pk, second]))
                    self.assertIn(results, [[201, 400], [204, 400]])
                    self.assertEqual(BillReview.objects.count(), 1)
                    self.assertEqual(Bill.objects.count(), results.count(201))
                    BillReview.objects.all().delete()
                    Bill.objects.all().delete()
