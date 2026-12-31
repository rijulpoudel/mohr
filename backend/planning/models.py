from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models


class BillKind(models.TextChoices):
    BILL = "bill", "Bill"
    SUBSCRIPTION = "subscription", "Subscription"


class Frequency(models.TextChoices):
    WEEKLY = "weekly", "Weekly"
    BIWEEKLY = "biweekly", "Every two weeks"
    MONTHLY = "monthly", "Monthly"
    QUARTERLY = "quarterly", "Quarterly"
    YEARLY = "yearly", "Yearly"


MAX_NEXT_INDEX = 52000


class Bill(models.Model):
    """Advance from a fixed anchor so shorter months never shift later due dates."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="bills"
    )
    account = models.ForeignKey(
        "accounts.Account", on_delete=models.RESTRICT, related_name="bills"
    )
    name = models.CharField(max_length=100)
    kind = models.CharField(max_length=12, choices=BillKind.choices)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    frequency = models.CharField(max_length=10, choices=Frequency.choices)
    start_date = models.DateField()
    next_index = models.PositiveIntegerField(default=0)
    paused = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("id",)
        constraints = [
            models.CheckConstraint(
                condition=~models.Q(name=""), name="planning_bill_name_present"
            ),
            models.CheckConstraint(
                condition=models.Q(amount__gt=0), name="planning_bill_amount_positive"
            ),
            models.CheckConstraint(
                condition=models.Q(kind__in=BillKind.values),
                name="planning_bill_kind_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(frequency__in=Frequency.values),
                name="planning_bill_frequency_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(next_index__lte=MAX_NEXT_INDEX),
                name="planning_bill_index_valid",
            ),
        ]

    def clean(self):
        if self.account_id and self.account.user_id != self.user_id:
            raise ValidationError({"account": "Choose your own account."})


class BillReview(models.Model):
    """One decision per account and merchant. A null bill means dismissal."""

    account = models.ForeignKey(
        "accounts.Account",
        on_delete=models.CASCADE,
        related_name="bill_reviews",
    )
    merchant_key = models.CharField(max_length=64)
    bill = models.OneToOneField(
        Bill,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="charge_review",
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["account", "merchant_key"], name="planning_one_merchant_review"
            ),
        ]

    def clean(self):
        if (
            self.bill_id
            and self.account_id
            and self.bill.user_id != self.account.user_id
        ):
            raise ValidationError(
                {"bill": "Choose a bill belonging to the same owner."}
            )


class IgnoredPayment(models.Model):
    """Keep a user's correction for this specific charge and due date only."""

    bill = models.ForeignKey(Bill, on_delete=models.CASCADE, related_name="+")
    transaction = models.ForeignKey(
        "transactions.Transaction", on_delete=models.CASCADE, related_name="+"
    )
    due_date = models.DateField()

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=("bill", "transaction", "due_date"),
                name="planning_one_payment_correction",
            ),
        ]

    def clean(self):
        if (
            self.bill_id
            and self.transaction_id
            and (
                self.transaction.user_id != self.bill.user_id
                or self.transaction.account_id != self.bill.account_id
            )
        ):
            raise ValidationError(
                {"transaction": "Choose a charge on the bill's account."}
            )


class SpendPlan(models.Model):
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="spend_plan"
    )
    account = models.ForeignKey(
        "accounts.Account", on_delete=models.RESTRICT, related_name="spend_plans"
    )
    payday = models.DateField()
    essentials = models.DecimalField(max_digits=12, decimal_places=2)
    other = models.DecimalField(max_digits=12, decimal_places=2)
    cushion = models.DecimalField(max_digits=12, decimal_places=2)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(essentials__gte=0, other__gte=0, cushion__gte=0),
                name="planning_reserves_nonnegative",
            )
        ]

    def clean(self):
        if self.account_id and (
            self.account.user_id != self.user_id
            or self.account.account_type != "checking"
        ):
            raise ValidationError({"account": "Choose your own checking account."})
