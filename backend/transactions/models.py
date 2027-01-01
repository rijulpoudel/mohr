from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models


class TransactionType(models.TextChoices):
    INCOME = "income", "Income"
    EXPENSE = "expense", "Expense"


class TransactionSource(models.TextChoices):
    MANUAL = "manual", "Manual"
    PLAID = "plaid", "Plaid"


class Transaction(models.Model):
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="transactions",
    )
    account = models.ForeignKey(
        "accounts.Account",
        on_delete=models.RESTRICT,
        related_name="transactions",
    )
    category = models.ForeignKey(
        "categories.Category",
        on_delete=models.RESTRICT,
        related_name="transactions",
    )
    transaction_type = models.CharField(
        max_length=20,
        choices=TransactionType.choices,
    )
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    date = models.DateField()
    note = models.TextField(blank=True, default="")
    source = models.CharField(
        max_length=10,
        choices=TransactionSource.choices,
        default=TransactionSource.MANUAL,
    )
    # Original import identity stays stable when an owner edits a historical row.
    origin_fingerprint = models.CharField(max_length=64, null=True, editable=False)
    provider_name = models.CharField(max_length=200, blank=True, default="")
    plaid_transaction_id = models.CharField(max_length=100, null=True, blank=True)
    plaid_pending_transaction_id = models.CharField(
        max_length=100, null=True, blank=True
    )
    is_planned = models.BooleanField(default=False)
    is_pending = models.BooleanField(default=False)
    # Only new replacements wait for the final sync page before inheriting edits.
    awaiting_pending_match = models.BooleanField(
        default=False, db_default=False, editable=False
    )
    is_provider_removed = models.BooleanField(default=False)
    is_superseded = models.BooleanField(default=False)
    superseded_by = models.ForeignKey(
        "self",
        on_delete=models.RESTRICT,
        null=True,
        blank=True,
        related_name="superseded_rows",
    )
    category_customized = models.BooleanField(default=False)
    note_customized = models.BooleanField(default=False)
    is_transfer = models.BooleanField(default=False)
    refund_category = models.ForeignKey(
        "categories.Category",
        on_delete=models.RESTRICT,
        related_name="refund_transactions",
        null=True,
        blank=True,
    )
    connection = models.ForeignKey(
        "plaid_integration.PlaidConnection",
        on_delete=models.RESTRICT,
        null=True,
        blank=True,
        related_name="transactions",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    # Set only when an existing plan or pending hold posts in place.
    # For charges entered as posted, created_at already records that event.
    posted_at = models.DateTimeField(null=True, editable=False)
    updated_at = models.DateTimeField(auto_now=True)

    @property
    def is_pending_initial_import(self):
        """True while the linked account has not yet applied its anchor.

        This is a synced-row display state: manual rows are always False,
        even when their account has an unanchored link. Prefers the
        ``_is_pending_initial_import`` annotation produced by
        ``transactions.selectors`` and falls back to one lookup only for
        synced rows serialized without an annotated queryset.
        """
        if self.source != TransactionSource.PLAID:
            return False
        annotated = getattr(self, "_is_pending_initial_import", None)
        if annotated is not None:
            return annotated
        from plaid_integration.models import PlaidAccountLink

        return PlaidAccountLink.objects.filter(
            account_id=self.account_id,
            user_id=self.user_id,
            anchor_applied_at__isnull=True,
        ).exists()

    class Meta:
        ordering = ("-date", "-created_at", "-id")
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(refund_category__isnull=True)
                    | models.Q(
                        transaction_type=TransactionType.INCOME, is_transfer=False
                    )
                ),
                name="transactions_refund_inflow_only",
            ),
            models.CheckConstraint(
                condition=models.Q(is_planned=False)
                | models.Q(refund_category__isnull=True),
                name="transactions_refund_not_planned",
            ),
            models.CheckConstraint(
                condition=models.Q(transaction_type__in=TransactionType.values),
                name="transactions_transaction_type_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(amount__gt=0),
                name="transactions_amount_positive",
            ),
            models.CheckConstraint(
                condition=models.Q(source__in=TransactionSource.values),
                name="transactions_source_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(is_planned=False)
                | models.Q(source=TransactionSource.MANUAL),
                name="transactions_plans_are_manual",
            ),
            models.CheckConstraint(
                condition=(
                    ~models.Q(source=TransactionSource.MANUAL)
                    | (
                        models.Q(connection__isnull=True)
                        & models.Q(plaid_transaction_id__isnull=True)
                        & models.Q(plaid_pending_transaction_id__isnull=True)
                        & models.Q(is_pending=False)
                        & models.Q(is_provider_removed=False)
                        & models.Q(is_superseded=False)
                        & models.Q(superseded_by__isnull=True)
                        & models.Q(category_customized=False)
                        & models.Q(note_customized=False)
                        & models.Q(provider_name="")
                    )
                ),
                name="transactions_manual_row_no_provider_state",
            ),
            models.CheckConstraint(
                condition=(
                    ~models.Q(source=TransactionSource.PLAID)
                    | (
                        models.Q(connection__isnull=False)
                        & models.Q(plaid_transaction_id__isnull=False)
                    )
                ),
                name="transactions_plaid_row_requires_provider_identity",
            ),
            models.CheckConstraint(
                condition=(
                    (
                        models.Q(is_superseded=True)
                        & models.Q(superseded_by__isnull=False)
                    )
                    | (
                        models.Q(is_superseded=False)
                        & models.Q(superseded_by__isnull=True)
                    )
                ),
                name="transactions_superseded_requires_superseded_by",
            ),
            models.UniqueConstraint(
                fields=["user", "origin_fingerprint"],
                condition=models.Q(origin_fingerprint__isnull=False),
                name="transactions_owner_origin_unique",
            ),
            models.CheckConstraint(
                condition=models.Q(origin_fingerprint__isnull=True)
                | models.Q(source=TransactionSource.MANUAL),
                name="transactions_origin_manual",
            ),
            models.UniqueConstraint(
                fields=["user", "plaid_transaction_id"],
                condition=models.Q(plaid_transaction_id__isnull=False),
                name="transactions_user_plaid_transaction_id_unique",
            ),
        ]
        indexes = [
            models.Index(fields=["user", "date"], name="transactions_user_date_idx"),
        ]

    def __str__(self):
        return f"{self.date} {self.transaction_type} {self.amount}"

    def clean(self):
        if self.account_id and self.account.user_id != self.user_id:
            raise ValidationError(
                {"account": "Account must belong to the same user as the transaction."}
            )
        if self.category_id and self.category.user_id != self.user_id:
            raise ValidationError(
                {
                    "category": "Category must belong to the same user as the transaction."
                }
            )
        if (
            self.category_id
            and self.transaction_type
            and self.category.category_type != self.transaction_type
        ):
            raise ValidationError(
                {"category": "Category type must match the transaction type."}
            )
        if self.refund_category_id and (
            self.refund_category.user_id != self.user_id
            or self.refund_category.category_type != TransactionType.EXPENSE
        ):
            raise ValidationError(
                {"refund_category": "Choose one of your own expense categories."}
            )
        if self.connection_id and self.connection.user_id != self.user_id:
            raise ValidationError(
                {
                    "connection": (
                        "Connection must belong to the same user as the transaction."
                    )
                }
            )
        if self.superseded_by_id and self.superseded_by_id == self.pk:
            raise ValidationError(
                {"superseded_by": "A transaction cannot supersede itself."}
            )
        if self.superseded_by_id and self.superseded_by.user_id != self.user_id:
            raise ValidationError(
                {
                    "superseded_by": (
                        "Superseding transaction must belong to the same user "
                        "as the transaction."
                    )
                }
            )


class MerchantRule(models.Model):
    """An owner's category for future postings with the same bank description."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="merchant_rules",
    )
    merchant = models.CharField(max_length=200)
    merchant_key = models.TextField()
    transaction_type = models.CharField(max_length=20, choices=TransactionType.choices)
    category = models.ForeignKey(
        "categories.Category",
        on_delete=models.RESTRICT,
        related_name="merchant_rules",
    )
    enabled = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ("merchant_key", "transaction_type", "id")
        constraints = [
            models.UniqueConstraint(
                fields=["user", "merchant_key", "transaction_type"],
                name="merchant_rule_owner_key_type_unique",
            ),
            models.CheckConstraint(
                condition=models.Q(transaction_type__in=TransactionType.values),
                name="merchant_rule_transaction_type_valid",
            ),
            models.CheckConstraint(
                condition=~models.Q(merchant_key="") & ~models.Q(merchant=""),
                name="merchant_rule_description_required",
            ),
        ]
