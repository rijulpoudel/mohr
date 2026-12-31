from datetime import UTC, date, datetime
from decimal import Decimal
from importlib import import_module
from unittest.mock import patch

from django.apps import apps
from django.contrib.auth import get_user_model
from django.db import IntegrityError, connection, transaction
from django.urls import reverse
from rest_framework.test import APITestCase

from accounts.models import Account
from budgets.models import MonthlyBudget
from categories.models import Category
from plaid_integration.models import PlaidConnection
from transactions.models import Transaction


class PlannedTransactionsTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user(email="planner@example.com")
        cls.other = get_user_model().objects.create_user(email="other@example.com")
        cls.account = Account.objects.create(
            user=cls.owner,
            name="Checking",
            account_type="checking",
            opening_balance=Decimal("200.00"),
        )
        cls.pay = Category.objects.create(
            user=cls.owner, name="Pay", category_type="income"
        )
        cls.food = Category.objects.create(
            user=cls.owner, name="Food", category_type="expense"
        )
        cls.budget = MonthlyBudget.objects.create(
            user=cls.owner, category=cls.food, month=date(2026, 12, 1), amount="100.00"
        )

    def setUp(self):
        self.client.force_authenticate(self.owner)
        self.clock = self.enterContext(
            patch(
                "django.utils.timezone.now",
                return_value=datetime(2026, 12, 17, 12, tzinfo=UTC),
            )
        )

    def create(self, *, category=None, **fields):
        category = category or self.pay
        payload = {
            "account": self.account.pk,
            "category": category.pk,
            "transaction_type": category.category_type,
            "date": "2026-12-24",
            "amount": "850.00",
            **fields,
        }
        return self.client.post(reverse("transaction-list"), payload, format="json")

    def plan(self, **fields):
        response = self.create(**fields)
        self.assertEqual(response.status_code, 201, response.data)
        return reverse("transaction-detail", args=[response.data["id"]])

    def edit(self, url, **fields):
        return self.client.patch(url, fields, format="json")

    def test_refund_requires_a_posted_inflow_even_after_a_date_edit(self):
        mark = {"refund_category": self.food.pk}
        for data in ({}, {"is_planned": True, "date": "2026-12-15"}):
            result = self.create(**data, **mark)
            self.assertEqual(result.status_code, 400)
            self.assertIn("refund_category", result.data)

        url = self.plan()
        self.assertEqual(self.edit(url, **mark).status_code, 400)
        posted = self.edit(url, date="2026-12-16", is_planned=False, **mark)
        self.assertEqual(posted.status_code, 200)
        self.assertFalse(posted.data["is_planned"])
        self.assertEqual(posted.data["refund_category"], self.food.pk)
        for data in ({"is_planned": True}, {"date": "2026-12-23"}):
            result = self.edit(url, **data)
            self.assertEqual(result.status_code, 400)
            self.assertIn("refund_category", result.data)
        entry = Transaction.objects.get()
        self.assertEqual(entry.date, date(2026, 12, 16))
        self.assertEqual(entry.refund_category, self.food)
        self.assertFalse(entry.is_planned)

        moved = self.edit(url, date="2026-12-23", refund_category=None)
        self.assertEqual(moved.status_code, 200)
        self.assertTrue(moved.data["is_planned"])
        self.assertIsNone(moved.data["refund_category"])

    def test_database_rejects_classifying_an_unposted_plan_as_a_refund(self):
        self.plan()
        with self.assertRaises(IntegrityError), transaction.atomic():
            Transaction.objects.filter(user=self.owner).update(
                refund_category=self.food
            )

    def get(self, name, **params):
        response = self.client.get(reverse(name), params)
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def assert_unposted(self):
        self.assertEqual(self.get("account-list")[0]["current_balance"], "200.00")
        self.assertEqual(self.account.current_balance, Decimal("200.00"))
        dashboard = self.get("dashboard-summary")
        self.assertEqual(dashboard["total_balance"], "200.00")
        self.assertEqual(dashboard["current_month_income"], "0.00")
        self.assertEqual(dashboard["current_month_expenses"], "0.00")
        self.assertEqual(dashboard["remaining_budget"], "100.00")
        self.assertEqual(dashboard["recent_transactions"], [])
        self.assertEqual(self.get("budget-list")[0]["spent"], "0.00")
        flow = self.get("cash-flow-summary", month="2026-12")
        self.assertEqual(flow["transaction_count"], 0)
        self.assertEqual(flow["income_categories"], [])
        self.assertEqual(flow["expense_categories"], [])

    def test_future_pay_and_expenses_visible_but_not_posted(self):
        url = self.plan()
        self.plan(category=self.food, amount="25.00")
        self.assert_unposted()
        self.assertTrue(self.client.get(url).data["is_planned"])
        for row in self.get("transaction-list"):
            self.assertTrue(row["is_planned"])
            self.assertFalse(row["is_pending"])
        exported = self.get("auth-export")["transactions"]
        self.assertEqual([row["is_planned"] for row in exported], [True, True])

    def test_confirmation_posts_same_row_once_after_date_arrives(self):
        url = self.plan()
        self.clock.return_value = datetime(2026, 12, 24, 12, tzinfo=UTC)
        self.assert_unposted()
        self.assertTrue(self.edit(url, note="Expected").data["is_planned"])
        first = self.edit(url, is_planned=False)
        self.assertEqual(first.status_code, 200)
        self.assertFalse(first.data["is_planned"])
        self.clock.return_value = datetime(2026, 12, 25, 12, tzinfo=UTC)
        repeated = self.edit(url, is_planned=False)
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(repeated.data, first.data)
        self.assertEqual(Transaction.objects.count(), 1)
        self.assertEqual(self.account.current_balance, Decimal("1050.00"))
        summary = self.get("dashboard-summary")
        self.assertEqual(summary["current_month_income"], "850.00")
        self.assertEqual(summary["recent_transactions"], [first.data])
        self.assertEqual(
            self.get("cash-flow-summary", month="2026-12")["income"], "850.00"
        )

    def test_edit_date_cancel_and_explicit_early_confirmation(self):
        url = self.plan(category=self.food, amount="20.00")
        edited = self.edit(url, date="2026-12-15", amount="18.00")
        self.assertTrue(edited.data["is_planned"])
        self.assert_unposted()
        self.assertEqual(self.client.delete(url).status_code, 204)
        self.assertFalse(Transaction.objects.exists())
        self.assert_unposted()
        url = self.plan(category=self.food, amount="35.00")
        confirmed = self.edit(url, date="2026-12-17", is_planned=False)
        self.assertFalse(confirmed.data["is_planned"])
        self.assertEqual(self.get("budget-list")[0]["spent"], "35.00")
        self.assertEqual(self.get("dashboard-summary")["remaining_budget"], "65.00")
        self.assertEqual(
            self.get("cash-flow-summary", month="2026-12")["expenses"], "35.00"
        )

    def test_move_posted_row_to_future_and_keep_unconfirmed_at_month_boundary(self):
        url = self.plan(date="2026-12-17")
        self.assertEqual(self.account.current_balance, Decimal("1050.00"))
        future = self.edit(url, date="2027-01-01")
        self.assertTrue(future.data["is_planned"])
        self.assert_unposted()
        self.clock.return_value = datetime(2027, 1, 2, 12, tzinfo=UTC)
        self.assertTrue(self.edit(url, amount="700.00").data["is_planned"])
        self.assertEqual(
            self.get("cash-flow-summary", month="2027-01")["income"], "0.00"
        )
        self.assertEqual(self.edit(url, is_planned=False).status_code, 200)
        self.assertEqual(
            self.get("cash-flow-summary", month="2027-01")["income"], "700.00"
        )
        self.assertEqual(
            self.get("cash-flow-summary", month="2026-12")["income"], "0.00"
        )

    def test_cannot_post_future_date_or_confirm_by_accident(self):
        response = self.create(is_planned=False)
        self.assertEqual(response.status_code, 400)
        self.assertIn("date", response.data)
        self.assertFalse(Transaction.objects.exists())
        url = self.plan()
        response = self.edit(url, is_planned=False, amount="1.00")
        self.assertEqual(response.status_code, 400)
        self.assertIn("date", response.data)
        self.clock.return_value = datetime(2026, 12, 24, 12, tzinfo=UTC)
        for value in (None, 0, "false", "no"):
            with self.subTest(value=value):
                response = self.edit(url, is_planned=value)
                self.assertEqual(response.status_code, 400)
                self.assertIn("is_planned", response.data)
        row = Transaction.objects.get()
        self.assertTrue(row.is_planned)
        self.assertEqual(row.amount, Decimal("850.00"))

    def test_confirmation_requires_owner_and_correct_method(self):
        url = self.plan()
        self.clock.return_value = datetime(2026, 12, 24, 12, tzinfo=UTC)
        missing = reverse("transaction-detail", args=[999999])
        self.assertEqual(self.edit(missing, is_planned=False).status_code, 404)
        self.assertEqual(self.client.put(url, {}, format="json").status_code, 405)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.edit(url, is_planned=False).status_code, 404)
        self.assertEqual(self.client.delete(url).status_code, 404)
        self.assertEqual(self.get("transaction-list"), [])
        self.client.force_authenticate(None)
        self.assertEqual(self.edit(url, is_planned=False).status_code, 401)
        self.assertTrue(Transaction.objects.get().is_planned)

    def test_planned_transfer_moves_balance_only_after_confirmation(self):
        url = self.plan(is_transfer=True)
        self.assert_unposted()
        result = self.edit(url, date="2026-12-17", is_planned=False)
        self.assertTrue(result.data["is_transfer"])
        self.assertEqual(self.account.current_balance, Decimal("1050.00"))
        self.assertEqual(self.get("dashboard-summary")["current_month_income"], "0.00")
        self.assertEqual(
            self.get("cash-flow-summary", month="2026-12")["transaction_count"], 0
        )

    def test_future_classification_uses_same_local_date_as_dashboard(self):
        self.clock.return_value = datetime(2027, 1, 1, 2, tzinfo=UTC)
        self.client.credentials(HTTP_X_MOHR_TIME_ZONE="America/Chicago")
        url = self.plan(date="2027-01-01")
        self.assertTrue(self.client.get(url).data["is_planned"])
        self.assertEqual(self.edit(url, is_planned=False).status_code, 400)
        self.clock.return_value = datetime(2027, 1, 1, 6, tzinfo=UTC)
        self.assertFalse(self.edit(url, is_planned=False).data["is_planned"])

    def bank_row(self):
        return Transaction.objects.create(
            user=self.owner,
            account=self.account,
            category=self.pay,
            transaction_type="income",
            date=date(2026, 12, 24),
            amount="20.00",
            source="plaid",
            connection=PlaidConnection.objects.create(
                user=self.owner, item_id="plan-test"
            ),
            plaid_transaction_id="bank-id",
        )

    def test_bank_rows_cannot_be_plans_even_if_dated_in_the_future(self):
        row = self.bank_row()
        url = reverse("transaction-detail", args=[row.pk])
        self.assertEqual(self.edit(url, is_planned=True).status_code, 400)
        with self.assertRaises(IntegrityError), transaction.atomic():
            Transaction.objects.filter(pk=row.pk).update(is_planned=True)
        self.assertFalse(self.client.get(url).data["is_planned"])

    def test_migration_flags_only_future_manual_rows_and_preserves_history(self):
        bank = self.bank_row()
        for day in (16, 17, 18):
            Transaction.objects.create(
                user=self.owner,
                account=self.account,
                category=self.pay,
                transaction_type="income",
                date=date(2026, 12, day),
                amount="850.00",
            )
        original = list(
            Transaction.objects.values_list("pk", "date", "amount", "updated_at")
        )
        migration = import_module("transactions.migrations.0004_transaction_is_planned")
        migration.plan_future_manual_entries(apps, connection.schema_editor())
        self.assertEqual(
            list(Transaction.objects.values_list("pk", "date", "amount", "updated_at")),
            original,
        )
        planned = Transaction.objects.get(is_planned=True)
        self.assertEqual(planned.date, date(2026, 12, 18))
        self.assertNotEqual(planned.pk, bank.pk)
