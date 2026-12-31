from datetime import date
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction
from django.test import TestCase

from accounts.models import Account
from planning.models import Bill, SpendPlan


class PlanningModelTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user(email="payday@example.com")
        cls.account = Account.objects.create(
            user=cls.user,
            name="Home",
            account_type="checking",
            opening_balance="30.00",
        )
        cls.bill = Bill.objects.create(
            user=cls.user,
            account=cls.account,
            name="Rent",
            kind="bill",
            amount=Decimal("500.00"),
            frequency="monthly",
            start_date=date(2027, 1, 31),
        )
        cls.plan = SpendPlan.objects.create(
            user=cls.user,
            account=cls.account,
            payday=date(2027, 2, 1),
            essentials=Decimal("0.00"),
            other=Decimal("0.00"),
            cushion=Decimal("20.00"),
        )

    def test_invalid_schedule_fields_fail_at_database_level(self):
        for changes in (
            {"name": ""},
            {"amount": 0},
            {"amount": -1},
            {"frequency": "daily"},
            {"kind": "bonus"},
            {"next_index": -1},
            {"next_index": 52001},
        ):
            with (
                self.subTest(changes=changes),
                self.assertRaises(IntegrityError),
                transaction.atomic(),
            ):
                Bill.objects.filter(pk=self.bill.pk).update(**changes)

    def test_one_plan_per_owner_and_reserves_cannot_be_negative(self):
        for field in ("essentials", "other", "cushion"):
            with (
                self.subTest(field=field),
                self.assertRaises(IntegrityError),
                transaction.atomic(),
            ):
                SpendPlan.objects.filter(pk=self.plan.pk).update(
                    **{field: Decimal("-0.01")}
                )
        with self.assertRaises(IntegrityError), transaction.atomic():
            self.plan.pk = None
            self.plan.save(force_insert=True)

    def test_model_validation_rejects_malformed_account_links(self):
        self.account.account_type = "credit_card"
        with self.assertRaises(ValidationError):
            self.plan.full_clean()
        self.bill.full_clean()
        self.account.user = get_user_model().objects.create_user(
            email="stranger@example.com"
        )
        with self.assertRaises(ValidationError):
            self.bill.full_clean()

    def test_deleting_owner_cleans_up_both_planning_records(self):
        self.user.delete()
        self.assertFalse(Bill.objects.exists())
        self.assertFalse(SpendPlan.objects.exists())
