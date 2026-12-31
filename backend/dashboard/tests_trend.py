from datetime import date
from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APITestCase

from accounts.models import Account, AccountType
from categories.models import Category, CategoryType
from plaid_integration.models import PlaidConnection
from transactions.models import Transaction, TransactionSource


def month_row(month, income="0.00", expenses="0.00", count=0):
    return {
        "month": month,
        "income": income,
        "expenses": expenses,
        "transaction_count": count,
    }


class DashboardTrendTests(APITestCase):
    url = "/api/dashboard/trend/"

    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user(email="owner@example.com")
        cls.other = get_user_model().objects.create_user(email="other@example.com")
        cls.account = Account.objects.create(
            user=cls.owner,
            name="Checking",
            account_type=AccountType.CHECKING,
            opening_balance=Decimal("400.00"),
        )
        cls.salary = Category.objects.create(
            user=cls.owner, name="Salary", category_type=CategoryType.INCOME
        )
        cls.food = Category.objects.create(
            user=cls.owner, name="Food", category_type=CategoryType.EXPENSE
        )

    def setUp(self):
        self.client.force_authenticate(self.owner)

    def entry(self, day, category, amount, **kwargs):
        return Transaction.objects.create(
            date=day,
            user=kwargs.pop("user", self.owner),
            account=kwargs.pop("account", self.account),
            category=category,
            transaction_type=category.category_type,
            amount=Decimal(amount),
            **kwargs,
        )

    def assert_reports_agree(self, expected):
        params = {"month": expected["month"]}
        trend = self.client.get(self.url, params).json()["months"][-1]
        flow = self.client.get(reverse("cash-flow-summary"), params).json()
        today = date.fromisoformat(expected["month"] + "-01")
        with patch("dashboard.views.reporting_date", return_value=today):
            dashboard = self.client.get(reverse("dashboard-summary")).json()
        self.assertEqual(trend, expected)
        with self.subTest(report="cash flow"):
            self.assertEqual({key: flow[key] for key in trend}, trend)
        with self.subTest(report="dashboard"):
            self.assertEqual(dashboard["current_month_income"], trend["income"])
            self.assertEqual(dashboard["current_month_expenses"], trend["expenses"])

    def test_route_requires_authentication_before_validation(self):
        self.assertEqual(reverse("dashboard-trend"), self.url)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get(self.url).status_code, 401)

    def test_invalid_month_duplicate_and_unknown_parameters(self):
        for query in (
            "",
            "month=",
            "month=0000-01",
            "month=００００-01",
            "month=%202026-01",
            "month=2026-13",
            "month=2026-1",
            "month=2026-01&month=2026-02",
            "month=2026-01&user=1",
        ):
            with self.subTest(query=query):
                response = self.client.get(f"{self.url}?{query}")
                self.assertEqual(response.status_code, 400)

    def test_rejects_writes_without_changing_transactions(self):
        for method in ("post", "put", "patch", "delete"):
            with self.subTest(method=method):
                response = getattr(self.client, method)(self.url)
                self.assertEqual(response.status_code, 405)
        self.assertFalse(Transaction.objects.exists())

    def test_one_query_six_exact_months_with_gaps_and_leap_day(self):
        self.entry(date(2023, 8, 31), self.food, "601.00")
        self.entry(date(2023, 9, 1), self.salary, "9999999999.99")
        self.entry(date(2023, 9, 30), self.salary, "0.02")
        self.entry(date(2024, 1, 31), self.food, "0.10")
        self.entry(date(2024, 1, 31), self.food, "0.20")
        self.entry(date(2024, 2, 29), self.food, "4.25")
        self.entry(date(2024, 3, 1), self.food, "502.00")
        with self.assertNumQueries(1):
            response = self.client.get(self.url, {"month": "2024-02"})
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response["Cache-Control"])
        self.assertEqual(
            response.json(),
            {
                "months": [
                    month_row("2023-09", income="10000000000.01", count=2),
                    month_row("2023-10"),
                    month_row("2023-11"),
                    month_row("2023-12"),
                    month_row("2024-01", expenses="0.30", count=2),
                    month_row("2024-02", expenses="4.25", count=1),
                ]
            },
        )

    def test_refunds_reduce_spending_and_only_posted_activity_counts(self):
        day = date(2026, 2, 10)
        self.entry(day, self.salary, "55.00")
        self.entry(day, self.food, "3.50")
        self.entry(day, self.salary, "12.99", refund_category=self.food)
        self.entry(day, self.salary, "500.00", is_transfer=True)
        self.entry(day, self.food, "500.00", is_transfer=True)
        self.entry(day, self.food, "200.00", is_planned=True)
        connection = PlaidConnection.objects.create(
            user=self.owner, item_id="test-trend", institution_name="Bank"
        )
        self.entry(
            day,
            self.food,
            "100.00",
            source=TransactionSource.PLAID,
            connection=connection,
            plaid_transaction_id="test-pending",
            is_pending=True,
        )
        self.assert_reports_agree(month_row("2026-02", "55.00", "-9.49", 3))

    def test_archiving_owned_links_preserves_posted_bank_spending(self):
        connection = PlaidConnection.objects.create(
            user=self.owner, item_id="archived-trend", institution_name="Bank"
        )
        self.entry(
            date(2026, 3, 2),
            self.food,
            "12.34",
            source=TransactionSource.PLAID,
            connection=connection,
            plaid_transaction_id="test-posted",
        )
        Account.objects.filter(pk=self.account.pk).update(is_archived=True)
        Category.objects.filter(pk=self.food.pk).update(is_archived=True)
        self.assert_reports_agree(month_row("2026-03", expenses="12.34", count=1))

    def test_foreign_rows_and_invalid_ownership_links_do_not_count(self):
        day = date(2026, 3, 1)
        foreign = Account.objects.create(
            user=self.other,
            name="Other",
            account_type=AccountType.CHECKING,
            opening_balance=Decimal("0.00"),
        )
        meals = Category.objects.create(
            user=self.other, name="Meals", category_type=CategoryType.EXPENSE
        )
        self.entry(day, meals, "15.00", account=foreign, user=self.other)
        self.entry(day, self.food, "40.00", account=foreign)
        self.entry(day, meals, "60.00")
        self.entry(day, self.salary, "80.00", refund_category=meals)
        self.assert_reports_agree(month_row("2026-03"))
        self.client.force_authenticate(self.other)
        self.assert_reports_agree(month_row("2026-03", expenses="15.00", count=1))

    def test_supported_date_limits_clip_only_before_year_one(self):
        self.entry(date.min, self.food, "12.00")
        self.entry(date.max, self.salary, "13.00")
        early = self.client.get(self.url, {"month": "0001-02"}).json()["months"]
        self.assertEqual(
            early,
            [month_row("0001-01", expenses="12.00", count=1), month_row("0001-02")],
        )
        late = self.client.get(self.url, {"month": "9999-12"}).json()["months"]
        self.assertEqual(len(late), 6)
        self.assertEqual(late[-1], month_row("9999-12", income="13.00", count=1))
