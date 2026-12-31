from datetime import UTC, date, datetime, timedelta
from unittest.mock import patch

from django.core.exceptions import ValidationError
from django.test import skipUnlessDBFeature
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from accounts.models import Account
from plaid_integration.models import PlaidAccountLink, PlaidConnection
from plaid_integration.services import apply_sync_page
from plaid_integration.tests_sync_page import (
    SYNTHETIC_ACCOUNT_ID,
    added_tx,
    make_page,
    modified_tx,
)
from planning.models import Bill, IgnoredPayment
from planning.test_history import ChargeFixtures
from transactions.models import Transaction

ROOT = "/api/planning/"
HEADERS = {"HTTP_X_MOHR_PAYMENTS": "1"}


class PaymentTests(ChargeFixtures, APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.seed()
        cls.due = date(2025, 5, 1)
        cls.correct = {"ignored": True, "due_date": cls.due.isoformat()}

    def setUp(self):
        self.client.force_authenticate(self.owner)
        self.schedule = self.new_bill()

    def new_bill(self, **overrides):
        fields = {
            "user": self.owner,
            "account": self.account,
            "name": "Subscription",
            "amount": "19.95",
            "kind": "subscription",
            "frequency": "monthly",
            "start_date": self.due,
        }
        return Bill.objects.create(**{**fields, **overrides})

    def snapshot(self, **headers):
        response = self.client.get(ROOT, **HEADERS, **headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        return response.json()

    def change(self, charge_id, data=None, bill_id=None):
        url = f"{ROOT}bills/{bill_id or self.schedule.pk}/payments/{charge_id}/"
        body = self.correct if data is None else data
        return self.client.put(url, body, format="json")

    def test_posted_balance_and_occurrences_change_together_without_writes(self):
        self.assertNotIn("payments", self.client.get(ROOT).json())
        charge = self.add(is_planned=True, note="  POS PURCHASE subscription*2345  ")
        planned = self.snapshot()
        self.assertEqual(planned["payments"], [])
        self.assertEqual(planned["accounts"][0]["current_balance"], "87.10")
        self.assertEqual(planned["expenses"][0]["status"], "planned")
        Transaction.objects.filter(pk=charge.pk).update(is_planned=False)
        before = list(Transaction.objects.values())
        paid = self.snapshot()
        self.assertEqual(
            paid["payments"],
            [
                {
                    "bill": self.schedule.pk,
                    "transaction": charge.pk,
                    "index": 0,
                    "due_date": "2025-05-01",
                    "date": "2025-05-01",
                    "name": "POS PURCHASE subscription*2345",
                    "amount": "19.95",
                    "ignored": False,
                }
            ],
        )
        self.assertEqual(paid["expenses"], [])
        self.assertEqual(paid["accounts"][0]["current_balance"], "67.15")
        self.assertEqual(paid["bills"], planned["bills"])
        self.assertEqual(self.snapshot(), paid)
        self.assertEqual(list(Transaction.objects.values()), before)
        charge.delete()
        self.assertEqual(self.snapshot()["payments"], [])

    def test_gaps_and_month_end_anchors_use_original_occurrence_numbers(self):
        self.schedule.start_date = date(2024, 1, 31)
        self.schedule.next_index = 1
        self.schedule.save()
        self.add(date=date(2024, 1, 31))
        for day in [date(2024, 2, 29), date(2024, 4, 2), date(2024, 5, 29)]:
            self.add(date=day)
        result = self.snapshot()["payments"]
        self.assertEqual(
            [(row["due_date"], row["index"]) for row in result],
            [("2024-05-31", 4), ("2024-03-31", 2), ("2024-02-29", 1)],
        )

    @patch("planning.history.reporting_date", return_value=date.max)
    def test_other_frequencies_and_terminal_dates(self, reporting_date):
        for period, anchor, posted, index in [
            ("weekly", date(2025, 2, 1), date(2025, 2, 15), 2),
            ("biweekly", date(2025, 2, 1), date(2025, 3, 1), 2),
            ("quarterly", date(2023, 11, 30), date(2024, 2, 29), 1),
            ("yearly", date(2020, 2, 29), date(2024, 2, 29), 4),
            ("yearly", date.min, date.min, 0),
            ("monthly", date.max, date.max, 0),
            ("weekly", date.min, date.min + timedelta(weeks=52000), 52000),
            ("weekly", date.min, date.min + timedelta(weeks=52001), None),
        ]:
            with self.subTest(period=period, index=index):
                self.schedule.frequency = period
                self.schedule.start_date = anchor
                self.schedule.save()
                row = self.add(date=posted)
                matched = self.snapshot()["payments"]
                self.assertEqual(
                    [r["index"] for r in matched], [] if index is None else [index]
                )
                row.delete()

    def test_skip_ambiguous_matches_on_both_sides(self):
        second = self.new_bill(start_date=self.due + timedelta(days=1))
        charge = self.add()
        self.add(date=self.due + timedelta(days=3))
        self.assertEqual(self.snapshot()["payments"], [])
        self.assertEqual(self.change(charge.pk).status_code, 400)
        second.delete()
        duplicate = self.add(date=self.due - timedelta(days=1))
        self.assertEqual(self.snapshot()["payments"], [])
        duplicate.delete()
        self.assertEqual(len(self.snapshot()["payments"]), 1)

    def test_handling_one_bill_cannot_reassign_its_charge_to_another(self):
        first = self.new_bill(name="Ridge Mobile", amount="56.00")
        second = self.new_bill(name="Ridge Mobile", amount="56.00")
        charge = self.add(note="Ridge Mobile", amount="56.00")
        self.assertEqual(self.snapshot()["payments"], [])
        result = self.client.patch(
            f"{ROOT}bills/{first.pk}/", {"next_index": 1}, format="json"
        )
        self.assertEqual(result.status_code, 200)
        self.assertEqual(self.snapshot()["payments"], [])
        self.assertEqual(self.change(charge.pk, bill_id=second.pk).status_code, 400)

    def test_same_merchant_and_price_can_match_independently_across_accounts(self):
        other = Account.objects.create(
            user=self.owner, name="Other", account_type="checking", opening_balance="0"
        )
        second = self.new_bill(account=other)
        first_charge = self.add()
        second_charge = self.add(account=other)
        self.assertEqual(
            [(r["bill"], r["transaction"]) for r in self.snapshot()["payments"]],
            [(second.pk, second_charge.pk), (self.schedule.pk, first_charge.pk)],
        )

    @skipUnlessDBFeature("uses_savepoints")
    def test_constant_query_count_and_deterministic_order(self):
        for i in range(12):
            name = f"Studio {i}"
            self.new_bill(name=name)
            self.add(note=name)
        # A savepoint, five baseline snapshot reads, three payment reads
        # (aliases, posted expenses and corrections), then release.
        with self.assertNumQueries(10):
            payments = self.snapshot()["payments"]
        self.assertEqual(
            [row["name"] for row in payments],
            [f"Studio {i}" for i in reversed(range(12))],
        )

    def test_exact_amount_merchant_and_account_are_all_required(self):
        savings = Account.objects.create(
            user=self.owner, name="Other", account_type="savings", opening_balance="0"
        )
        self.add(account=savings)
        self.add(note="Subscription 2")
        self.add(amount="19.94")
        self.add(date=self.due - timedelta(days=3))
        self.add(date=self.due + timedelta(days=3))
        self.add(is_transfer=True)
        self.add(transaction_type="income", refund_category=self.category)
        self.assertEqual(self.snapshot()["payments"], [])
        candidate = self.add()
        self.assertEqual(len(self.snapshot()["payments"]), 1)
        for name in ["Cash", "Payment", "Groceries", "012345", " "]:
            self.schedule.name = name
            self.schedule.save()
            candidate.note = name
            candidate.save()
            self.assertEqual(self.snapshot()["payments"], [])

    def test_early_evidence_before_creation_cannot_pay_a_new_schedule(self):
        self.schedule.start_date = self.due + timedelta(days=2)
        self.schedule.save()
        charge = self.add()
        Transaction.objects.filter(pk=charge.pk).update(
            created_at=self.schedule.created_at
        )
        self.assertEqual(self.snapshot()["payments"], [])
        Transaction.objects.filter(pk=charge.pk).update(
            created_at=self.schedule.created_at + timedelta(seconds=1)
        )
        self.assertEqual(len(self.snapshot()["payments"]), 1)
        self.schedule.paused = True
        self.schedule.save()
        self.assertEqual(self.snapshot()["payments"], [])
        self.schedule.paused = False
        self.schedule.save()
        self.account.is_archived = True
        self.account.save()
        self.assertEqual(self.snapshot()["payments"], [])

    def test_older_plan_posted_early_after_scheduling_counts_once(self):
        charge = self.add(note="Rent", is_planned=True)
        bill = self.new_bill(name="Rent", start_date=self.due + timedelta(days=1))
        url = f"/api/transactions/{charge.pk}/"
        self.assertEqual(self.snapshot()["payments"], [])
        posted = self.client.patch(url, {"is_planned": False}, format="json")
        self.assertEqual(posted.status_code, 200)
        self.assertNotIn("posted_at", posted.json())
        self.assertEqual(
            [row["bill"] for row in self.snapshot()["payments"]], [bill.pk]
        )
        charge.refresh_from_db()
        first_post = charge.posted_at
        self.assertGreater(first_post, bill.created_at)
        self.client.patch(url, {"is_planned": False}, format="json")
        charge.refresh_from_db()
        self.assertEqual(charge.posted_at, first_post)

    def test_editing_an_existing_debit_cannot_make_it_an_early_payment(self):
        charge = self.add(note="Rent")
        self.new_bill(name="Rent", start_date=self.due + timedelta(days=1))
        response = self.client.patch(
            f"/api/transactions/{charge.pk}/",
            {"note": "RENT", "is_planned": False},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.snapshot()["payments"], [])

    def test_earlier_hold_settled_in_place_after_scheduling_counts_once(self):
        bank = PlaidConnection.objects.create(
            user=self.owner, item_id="bank", institution_name="Bank"
        )
        PlaidAccountLink.objects.create(
            user=self.owner,
            account=self.account,
            connection=bank,
            plaid_account_id=SYNTHETIC_ACCOUNT_ID,
            anchor_applied_at=timezone.now(),
        )
        fields = {"transaction_date": self.due, "amount": "19.95", "name": "Rent"}
        page = make_page(
            added=[added_tx(is_pending=True, **fields)], next_cursor="first"
        )
        self.assertEqual(apply_sync_page(bank, page, request_cursor=None).added, 1)
        bill = self.new_bill(name="Rent", start_date=self.due + timedelta(days=1))
        self.assertEqual(self.snapshot()["payments"], [])
        page = make_page(modified=[modified_tx(**fields)], next_cursor="second")
        self.assertEqual(
            apply_sync_page(bank, page, request_cursor="first").modified, 1
        )
        self.assertEqual(
            [row["bill"] for row in self.snapshot()["payments"]], [bill.pk]
        )
        posted = Transaction.objects.get(connection=bank)
        self.assertGreater(posted.posted_at, bill.created_at)
        first_post = posted.posted_at
        fields["name"] = "RENT"
        page = make_page(modified=[modified_tx(**fields)], next_cursor="third")
        self.assertEqual(
            apply_sync_page(bank, page, request_cursor="second").modified, 1
        )
        posted.refresh_from_db()
        self.assertEqual(posted.posted_at, first_post)

    def test_linked_merchant_survives_renaming_without_matching_display_name(self):
        data = {**self.bill, "start_date": "2025-05-01"}
        saved = self.client.post(ROOT + "bills/", data, format="json")
        self.assertEqual(saved.status_code, 201)
        self.add(note="My subscription", amount="13.00")
        self.assertEqual(self.snapshot()["payments"], [])
        charge = self.add(note="Music #9290", amount="13.00")
        (payment,) = self.snapshot()["payments"]
        self.assertEqual(payment["bill"], saved.json()["id"])
        self.assertEqual(payment["transaction"], charge.pk)

    def test_bank_posting_replacement_and_removal(self):
        bank = PlaidConnection.objects.create(
            user=self.owner, item_id="bank", institution_name="Bank"
        )
        pending = self.add(
            connection=bank, provider_name="Subscription", is_pending=True
        )
        self.assertEqual(self.snapshot()["payments"], [])
        posted = self.add(
            connection=bank, provider_name="Subscription #9024", note="Noise"
        )
        pending.is_superseded = True
        pending.superseded_by = posted
        pending.save()
        link = PlaidAccountLink.objects.create(
            user=self.owner,
            account=self.account,
            connection=bank,
            plaid_account_id="card",
        )
        self.assertEqual(self.snapshot()["payments"], [])
        link.delete()
        paid = self.snapshot()
        self.assertEqual(paid["expenses"], [])
        self.assertEqual([row["transaction"] for row in paid["payments"]], [posted.pk])
        posted.is_provider_removed = True
        posted.save()
        self.assertEqual(self.snapshot()["payments"], [])

    @patch(
        "django.utils.timezone.now",
        return_value=datetime(2025, 5, 1, 0, 30, tzinfo=UTC),
    )
    def test_reporting_day_applies_to_reads_and_corrections(self, now):
        charge = self.add()
        self.client.credentials(HTTP_X_MOHR_TIME_ZONE="America/Chicago")
        self.assertEqual(self.snapshot()["payments"], [])
        self.assertEqual(self.change(charge.pk).status_code, 400)
        self.client.credentials(HTTP_X_MOHR_TIME_ZONE="UTC")
        self.assertEqual(len(self.snapshot()["payments"]), 1)
        self.assertEqual(self.change(charge.pk).status_code, 204)

    def test_undo_and_restore_are_idempotent_and_scoped_to_one_occurrence(self):
        first = self.add()
        self.add(date=date(2025, 6, 1))
        snapshot = self.snapshot()
        before = list(Transaction.objects.values())
        for ignored in (True, False):
            body = {**self.correct, "ignored": ignored}
            for _ in range(2):
                self.assertEqual(self.change(first.pk, body).status_code, 204)
            snapshot["payments"][1]["ignored"] = ignored
            self.assertEqual(self.snapshot(), snapshot)
        self.assertEqual(list(Transaction.objects.values()), before)

    def test_reject_invalid_body_and_changed_payment(self):
        charge = self.add()
        for fields in [
            {},
            [],
            {**self.correct, "ignored": "false"},
            {**self.correct, "ignored": 0},
            {**self.correct, "due_date": "20250501"},
            {**self.correct, "due_date": "2025-05-02"},
        ]:
            self.assertEqual(self.change(charge.pk, fields).status_code, 400)
        self.assertFalse(self.snapshot()["payments"][0]["ignored"])
        charge.is_transfer = True
        charge.save()
        self.assertEqual(self.change(charge.pk).status_code, 400)

    def test_correction_does_not_transfer_to_another_due_date_or_replacement(self):
        charge = self.add()
        self.assertEqual(self.change(charge.pk).status_code, 204)
        self.schedule.start_date = self.due - timedelta(days=1)
        self.schedule.save()
        self.assertFalse(self.snapshot()["payments"][0]["ignored"])
        self.assertEqual(self.change(charge.pk).status_code, 400)
        charge.delete()
        self.assertFalse(IgnoredPayment.objects.exists())
        self.add()
        self.assertFalse(self.snapshot()["payments"][0]["ignored"])

    def test_hidden_foreign_objects_and_malformed_references(self):
        other = Account.objects.create(
            user=self.other,
            name="Other",
            account_type="checking",
            opening_balance="0.00",
        )
        theirs = self.new_bill(user=self.other, account=other)
        foreign = self.add(user=self.other, account=other)
        malformed = self.add(account=other)
        owned = self.add()
        with self.assertRaises(ValidationError):
            IgnoredPayment(
                bill=self.schedule, transaction=foreign, due_date=self.due
            ).clean()
        self.assertEqual(
            [row["transaction"] for row in self.snapshot()["payments"]], [owned.pk]
        )
        for transaction in [foreign.pk, malformed.pk, 9999999, 2**64]:
            self.assertEqual(self.change(transaction).status_code, 404)
        for bill in [theirs.pk, 9999999, 2**64]:
            self.assertEqual(self.change(owned.pk, bill_id=bill).status_code, 404)

    def test_requires_session_csrf_and_put(self):
        charge = self.add()
        url = f"{ROOT}bills/{self.schedule.pk}/payments/{charge.pk}/"
        for method in ["get", "patch", "post", "delete"]:
            self.assertEqual(getattr(self.client, method)(url).status_code, 405)
        self.client.force_authenticate(None)
        self.assertEqual(self.change(charge.pk).status_code, 401)
        csrf = APIClient(enforce_csrf_checks=True)
        csrf.force_login(self.owner)
        self.assertEqual(csrf.put(url, self.correct, format="json").status_code, 403)
