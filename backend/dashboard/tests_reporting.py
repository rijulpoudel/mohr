from datetime import UTC, date, datetime
from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework.test import APITestCase

from accounts.models import Account, AccountType
from budgets.models import MonthlyBudget
from categories.models import Category, CategoryType
from transactions.models import Transaction, TransactionType


class ReportingMonthTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user(email="owner@example.com")
        cls.other = get_user_model().objects.create_user(email="other@example.com")
        account = Account.objects.create(
            user=cls.owner,
            name="Checking",
            account_type=AccountType.CHECKING,
            opening_balance=Decimal("500.00"),
        )
        category = Category.objects.create(
            user=cls.owner,
            name="Food",
            category_type=CategoryType.EXPENSE,
        )
        for day, amount in ((date(2026, 12, 31), "150.00"), (date(2027, 1, 1), "5.00")):
            Transaction.objects.create(
                user=cls.owner,
                account=account,
                category=category,
                transaction_type=TransactionType.EXPENSE,
                amount=Decimal(amount),
                date=day,
            )
            MonthlyBudget.objects.create(
                user=cls.owner,
                category=category,
                month=day.replace(day=1),
                amount=Decimal("200.00"),
            )

    def summary(self, zone=None):
        headers = {} if zone is None else {"HTTP_X_MOHR_TIME_ZONE": zone}
        return self.client.get(reverse("dashboard-summary"), **headers)

    def test_snapshot_matches_cash_flow_and_budget_across_local_midnight(self):
        self.client.force_authenticate(self.owner)
        for zone, instant, month, spent, remaining in [
            (
                "America/Chicago",
                "2027-01-01T02:00:00+00:00",
                "2026-12",
                "150.00",
                "50.00",
            ),
            (
                "America/Chicago",
                "2027-01-01T06:00:00+00:00",
                "2027-01",
                "5.00",
                "195.00",
            ),
            (
                "Asia/Kathmandu",
                "2026-12-31T18:15:00+00:00",
                "2027-01",
                "5.00",
                "195.00",
            ),
        ]:
            with (
                self.subTest(zone=zone, instant=instant),
                patch(
                    "django.utils.timezone.now",
                    return_value=datetime.fromisoformat(instant),
                ),
            ):
                response = self.summary(zone)
                self.assertEqual(response.status_code, 200)
                data = response.json()
                self.assertEqual(data["current_month_expenses"], spent)
                self.assertEqual(data["remaining_budget"], remaining)
                self.assertEqual(response["X-Mohr-Reporting-Month"], month)
                self.assertIn("X-Mohr-Time-Zone", response["Vary"])
                flow = self.client.get(
                    reverse("cash-flow-summary"), {"month": month}
                ).json()
                self.assertEqual(flow["expenses"], spent)
                budgets = self.client.get(reverse("budget-list")).json()
                matching = next(
                    item for item in budgets if item["month"] == month + "-01"
                )
                self.assertEqual(matching["remaining"], remaining)
                self.assertEqual(
                    [entry["date"] for entry in data["recent_transactions"]],
                    ["2027-01-01", "2026-12-31"],
                )

    @patch(
        "django.utils.timezone.now", return_value=datetime(2027, 1, 1, 2, tzinfo=UTC)
    )
    def test_zone_and_totals_are_request_scoped(self, _clock):
        self.client.force_authenticate(self.owner)
        self.assertEqual(
            self.summary("America/Chicago")["X-Mohr-Reporting-Month"], "2026-12"
        )
        self.client.force_authenticate(self.other)
        response = self.summary()
        self.assertEqual(response["X-Mohr-Reporting-Month"], "2027-01")
        self.assertEqual(response.json()["current_month_expenses"], "0.00")
        self.assertEqual(response.json()["recent_transactions"], [])

    def test_invalid_zone_is_checked_only_after_authentication(self):
        self.assertEqual(self.summary("invalid").status_code, 401)
        self.client.force_authenticate(self.owner)
        response = self.summary("invalid")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.json(), {"time_zone": ["Choose a valid IANA time zone."]}
        )
