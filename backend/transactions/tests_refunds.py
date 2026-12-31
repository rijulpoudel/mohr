from datetime import date
from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import Account, AccountType
from budgets.models import MonthlyBudget
from categories.models import Category, CategoryType
from plaid_integration.models import PlaidAccountLink, PlaidConnection
from transactions.models import Transaction, TransactionSource, TransactionType


class RefundTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user(email="owner@example.com")
        cls.other = get_user_model().objects.create_user(email="other@example.com")
        cls.account = Account.objects.create(
            user=cls.user,
            name="Checking",
            account_type=AccountType.CHECKING,
            opening_balance=Decimal("200.00"),
        )
        cls.income = Category.objects.create(
            user=cls.user, name="Deposits", category_type=CategoryType.INCOME
        )
        cls.food = Category.objects.create(
            user=cls.user, name="Food", category_type=CategoryType.EXPENSE
        )
        cls.foreign = Category.objects.create(
            user=cls.other, name="Private", category_type=CategoryType.EXPENSE
        )

    def setUp(self):
        self.client.force_login(self.user)

    def deposit(self, **overrides):
        return Transaction.objects.create(
            **{
                "user": self.user,
                "account": self.account,
                "transaction_type": TransactionType.INCOME,
                "category": self.income,
                "amount": Decimal("25.00"),
                "date": date(2024, 9, 5),
                **overrides,
            }
        )

    def update(self, row, **fields):
        return self.client.patch(
            reverse("transaction-detail", args=[row.pk]), fields, format="json"
        )

    def test_manual_create_refund_keeps_amount_and_direction(self):
        response = self.client.post(
            reverse("transaction-list"),
            {
                "account": self.account.pk,
                "transaction_type": "income",
                "category": self.income.pk,
                "refund_category": self.food.pk,
                "amount": "0.01",
                "date": "2024-09-08",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["refund_category"], self.food.pk)
        self.assertEqual(response.data["category"], self.income.pk)
        self.assertEqual(self.account.current_balance, Decimal("200.01"))
        rows = self.client.get(reverse("auth-export")).json()["transactions"]
        self.assertEqual(rows[0]["refund_category_id"], self.food.pk)

    def test_expense_filter_finds_refund_and_undo_restores_income_filter(self):
        row = self.deposit()
        response = self.update(row, refund_category=self.food.pk)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["refund_category"], self.food.pk)
        url = reverse("transaction-list")
        filtered = self.client.get(
            url, {"category": self.food.pk, "transaction_type": "income"}
        )
        self.assertEqual(filtered.data, [response.data])
        self.assertEqual(self.client.get(url, {"category": self.income.pk}).data, [])
        self.food.is_archived = True
        self.food.save()
        changed = self.update(row, note="kept")
        self.assertEqual(changed.data["refund_category"], self.food.pk)
        undone = self.update(row, refund_category=None)
        self.assertIsNone(undone.data["refund_category"])
        self.assertEqual(
            self.client.get(url, {"category": self.income.pk}).data, [undone.data]
        )

    def test_missing_foreign_invalid_and_archived_targets_leave_row_unchanged(self):
        row = self.deposit()
        self.food.is_archived = True
        self.food.save()
        for target in (
            self.foreign.pk,
            self.food.pk,
            self.income.pk,
            999999,
            True,
            "",
            1.2,
        ):
            with self.subTest(target=target):
                result = self.update(row, refund_category=target, note="must not save")
                self.assertEqual(result.status_code, 400)
                self.assertIn("refund_category", result.data)
        self.assertEqual(
            self.update(row, refund_category=self.foreign.pk).json(),
            self.update(row, refund_category=999999).json(),
        )
        row.refresh_from_db()
        self.assertEqual(row.note, "")
        self.assertIsNone(row.refund_category_id)

    def test_foreign_row_missing_row_and_unauthenticated_request(self):
        row = self.deposit()
        self.client.force_login(self.other)
        foreign = self.update(row, refund_category=self.foreign.pk)
        self.assertEqual(foreign.status_code, 404)
        missing = self.client.patch(
            reverse("transaction-detail", args=[999999]),
            {"refund_category": self.foreign.pk},
            format="json",
        )
        self.assertEqual(missing.status_code, 404)
        self.client.logout()
        self.assertEqual(
            self.update(row, refund_category=self.food.pk).status_code, 401
        )
        row.refresh_from_db()
        self.assertIsNone(row.refund_category_id)

    def test_transfer_and_outflow_cannot_be_refunds_even_on_partial_updates(self):
        row = self.deposit()
        expense = {"transaction_type": "expense", "category": self.food.pk}
        for conflict in ({"is_transfer": True}, expense):
            result = self.update(row, refund_category=self.food.pk, **conflict)
            self.assertEqual(result.status_code, 400)
            self.assertIn("refund_category", result.data)
        self.assertEqual(
            self.update(row, refund_category=self.food.pk).status_code, 200
        )
        for conflict in ({"is_transfer": True}, expense):
            self.assertEqual(self.update(row, **conflict).status_code, 400)
            with self.assertRaises(IntegrityError), transaction.atomic():
                Transaction.objects.filter(pk=row.pk).update(**conflict)
        switched = self.update(row, refund_category=None, is_transfer=True)
        self.assertTrue(switched.data["is_transfer"])
        self.assertEqual(
            self.update(row, refund_category=self.food.pk).status_code, 400
        )
        self.assertEqual(self.account.current_balance, Decimal("225.00"))

    def test_malformed_refund_targets_never_disclose_another_users_id_or_name(self):
        row = self.deposit()
        for target in (self.income, self.foreign):
            row.refund_category = target
            with self.assertRaises(ValidationError):
                row.full_clean()
        Transaction.objects.filter(pk=row.pk).update(refund_category=self.foreign)
        self.assertEqual(self.client.get(reverse("transaction-list")).data, [])
        self.assertEqual(
            self.client.get(reverse("dashboard-summary")).data["recent_transactions"],
            [],
        )
        exported = self.client.get(reverse("auth-export")).json()["transactions"][0]
        self.assertIsNone(exported["refund_category_id"])
        flow = self.client.get(reverse("cash-flow-summary"), {"month": "2024-09"})
        self.assertEqual(flow.data["transaction_count"], 0)

    def test_plaid_refund_requires_settlement_and_completed_import(self):
        connection = PlaidConnection.objects.create(
            user=self.user, item_id="refund-test", institution_name="Test Bank"
        )

        def imported(provider_id, **state):
            return self.deposit(
                source=TransactionSource.PLAID,
                connection=connection,
                plaid_transaction_id=provider_id,
                **state,
            )

        posted = imported("posted")
        for row in (
            imported("pending", is_pending=True),
            imported("removed", is_provider_removed=True),
            imported("prior", is_superseded=True, superseded_by=posted),
        ):
            result = self.update(row, refund_category=self.food.pk)
            self.assertEqual(result.status_code, 400)
            row.refresh_from_db()
            self.assertIsNone(row.refund_category_id)
        link = PlaidAccountLink.objects.create(
            user=self.user,
            connection=connection,
            account=self.account,
            plaid_account_id="refund-account",
            plaid_type="depository",
            plaid_subtype="checking",
        )
        self.assertEqual(
            self.update(posted, refund_category=self.food.pk).status_code, 400
        )
        link.anchor_applied_at = timezone.now()
        link.save()
        result = self.update(posted, refund_category=self.food.pk)
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data["refund_category"], self.food.pk)
        self.assertEqual(self.update(posted, refund_category=None).status_code, 200)
        posted.refresh_from_db()
        self.assertIsNone(posted.refund_category_id)
        self.assertFalse(posted.category_customized)

    def test_partial_full_and_later_refunds_change_only_the_posting_month(self):
        self.deposit(
            transaction_type=TransactionType.EXPENSE,
            category=self.food,
            amount=Decimal("80.00"),
            date=date(2024, 9, 1),
        )
        returned = self.deposit(note="Store refund")
        for month in (9, 10):
            MonthlyBudget.objects.create(
                user=self.user,
                category=self.food,
                month=date(2024, month, 1),
                amount=Decimal("100.00"),
            )

        def check_month(month, income, spending, net, remaining, count):
            key = f"2024-{month:02}"
            with patch(
                "django.utils.timezone.localdate", return_value=date(2024, month, 20)
            ):
                summary = self.client.get(reverse("dashboard-summary")).data
            self.assertEqual(summary["current_month_income"], income)
            self.assertEqual(summary["current_month_expenses"], spending)
            self.assertEqual(summary["remaining_budget"], remaining)
            budgets = self.client.get(reverse("budget-list")).data
            budget = next(b for b in budgets if b["month"] == f"{key}-01")
            self.assertEqual(budget["spent"], spending)
            self.assertEqual(budget["remaining"], remaining)
            flow = self.client.get(reverse("cash-flow-summary"), {"month": key}).data
            self.assertEqual(flow["income"], income)
            self.assertEqual(flow["expenses"], spending)
            self.assertEqual(flow["net"], net)
            self.assertEqual(
                flow["expense_categories"],
                [
                    {
                        "category_id": self.food.pk,
                        "category_name": "Food",
                        "amount": spending,
                        "transaction_count": count,
                    }
                ],
            )
            if income == "0.00":
                self.assertEqual(flow["income_categories"], [])
                self.assertEqual(flow["transaction_count"], count)
            return summary

        check_month(9, "25.00", "80.00", "-55.00", "20.00", 1)
        self.assertEqual(
            self.update(returned, refund_category=self.food.pk).status_code, 200
        )
        summary = check_month(9, "0.00", "55.00", "-55.00", "45.00", 2)
        self.assertEqual(summary["total_balance"], "145.00")
        self.assertEqual(
            summary["recent_transactions"][0]["refund_category"], self.food.pk
        )
        self.update(returned, refund_category=None)
        check_month(9, "25.00", "80.00", "-55.00", "20.00", 1)
        self.update(returned, refund_category=self.food.pk, amount="80.00")
        check_month(9, "0.00", "0.00", "0.00", "100.00", 2)
        self.update(returned, date="2024-10-01")
        check_month(9, "0.00", "80.00", "-80.00", "20.00", 1)
        check_month(10, "0.00", "-80.00", "80.00", "180.00", 1)
