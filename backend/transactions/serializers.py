from collections.abc import Mapping
from decimal import Decimal

from django.utils import timezone
from rest_framework import serializers

from accounts.models import Account
from categories.models import Category, CategoryType
from config.reporting import reporting_date
from transactions.models import Transaction, TransactionSource, TransactionType

ARCHIVED_ACCOUNT_MESSAGE = "Archived accounts cannot be used for new transactions."
ARCHIVED_CATEGORY_MESSAGE = "Archived categories cannot be used for new transactions."
CATEGORY_TYPE_MISMATCH_MESSAGE = "Category type must match the transaction type."
SYNCED_PATCH_MESSAGE = (
    "Synced transactions accept only category, note, transfer, and refund edits."
)
SYNCED_DELETE_MESSAGE = (
    "Synced transactions are retained for audit and cannot be deleted."
)
AUDIT_TRANSFER_EDIT_MESSAGE = (
    "Transfers cannot be classified on pending, removed, superseded, or "
    "not-yet-anchored transactions."
)


# DRF treats an explicit blank value for an optional field in QueryDict/HTML
# input as "not provided" (get_value returns the `empty` sentinel), but this
# API must reject explicit blanks with a field-level 400.
class StrictPrimaryKeyRelatedField(serializers.PrimaryKeyRelatedField):
    def get_value(self, dictionary):
        value = super().get_value(dictionary)
        if value is serializers.empty and self.field_name in dictionary:
            return ""
        return value


class StrictChoiceField(serializers.ChoiceField):
    def get_value(self, dictionary):
        value = super().get_value(dictionary)
        if value is serializers.empty and self.field_name in dictionary:
            return ""
        return value


class StrictDateField(serializers.DateField):
    def get_value(self, dictionary):
        value = super().get_value(dictionary)
        if value is serializers.empty and self.field_name in dictionary:
            return ""
        return value


REVERSED_DATE_RANGE_MESSAGE = "Start date must not be after end date."


class TransactionFilterSerializer(serializers.Serializer):
    account = StrictPrimaryKeyRelatedField(
        queryset=Account.objects.none(),
        required=False,
        error_messages={
            "does_not_exist": "Invalid account.",
            "incorrect_type": "Invalid account.",
        },
    )
    category = StrictPrimaryKeyRelatedField(
        queryset=Category.objects.none(),
        required=False,
        error_messages={
            "does_not_exist": "Invalid category.",
            "incorrect_type": "Invalid category.",
        },
    )
    transaction_type = StrictChoiceField(
        choices=TransactionType.choices,
        required=False,
    )
    start_date = StrictDateField(required=False)
    end_date = StrictDateField(required=False)
    search = serializers.CharField(
        required=False,
        allow_blank=True,
        trim_whitespace=True,
        max_length=200,
    )

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context["request"]
        self.fields["account"].queryset = Account.objects.filter(user=request.user)
        self.fields["category"].queryset = Category.objects.filter(user=request.user)

    def validate(self, attrs):
        start_date = attrs.get("start_date")
        end_date = attrs.get("end_date")
        if start_date is not None and end_date is not None and start_date > end_date:
            raise serializers.ValidationError(
                {"end_date": [REVERSED_DATE_RANGE_MESSAGE]}
            )
        return attrs


class PlanFlagField(serializers.BooleanField):
    # Confirmation must be explicit. An omitted checkbox, numeric zero or
    # string such as "off" must never turn a plan into posted income.
    default_empty_html = serializers.empty

    def to_internal_value(self, data):
        if not isinstance(data, bool):
            self.fail("invalid", input=data)
        return data


class TransactionSerializer(serializers.ModelSerializer):
    account = serializers.PrimaryKeyRelatedField(
        queryset=Account.objects.none(),
        error_messages={"does_not_exist": "Invalid account."},
    )
    category = serializers.PrimaryKeyRelatedField(
        queryset=Category.objects.none(),
        error_messages={"does_not_exist": "Invalid category."},
    )
    refund_category = serializers.PrimaryKeyRelatedField(
        queryset=Category.objects.none(),
        required=False,
        allow_null=True,
        pk_field=serializers.IntegerField(min_value=1, max_value=2**63 - 1),
        error_messages={"does_not_exist": "Choose an active expense category."},
    )
    amount = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        coerce_to_string=True,
        min_value=Decimal("0.01"),
    )
    note = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    source = serializers.CharField(read_only=True)
    provider_name = serializers.CharField(read_only=True)
    is_planned = PlanFlagField(required=False)
    is_pending = serializers.BooleanField(read_only=True)
    is_pending_initial_import = serializers.SerializerMethodField()

    class Meta:
        model = Transaction
        fields = (
            "id",
            "account",
            "category",
            "transaction_type",
            "amount",
            "date",
            "note",
            "source",
            "provider_name",
            "is_planned",
            "is_pending",
            "is_pending_initial_import",
            "is_transfer",
            "refund_category",
            "created_at",
            "updated_at",
        )
        read_only_fields = (
            "id",
            "created_at",
            "updated_at",
            "source",
            "provider_name",
            "is_pending",
        )

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context["request"]
        self.fields["account"].queryset = Account.objects.filter(user=request.user)
        self.fields["category"].queryset = Category.objects.filter(user=request.user)
        self.fields["refund_category"].queryset = Category.objects.filter(
            user=request.user, category_type=CategoryType.EXPENSE, is_archived=False
        )

    def get_is_pending_initial_import(self, transaction):
        return transaction.is_pending_initial_import

    def _validate_refund(self, attrs, transaction_type):
        row = self.instance
        if "refund_category" in attrs:
            # DRF maps blank relationship values to null. Only explicit null
            # should undo a refund.
            if self.initial_data.get("refund_category") == "":
                raise serializers.ValidationError(
                    {"refund_category": "Choose an expense category or send null."}
                )
            if row is not None and (
                row.is_pending
                or row.is_provider_removed
                or row.is_superseded
                or row.is_pending_initial_import
            ):
                raise serializers.ValidationError(
                    {"refund_category": "Only posted transactions can be classified."}
                )
        refund = attrs.get("refund_category", getattr(row, "refund_category_id", None))
        if refund is None:
            return
        if (
            transaction_type != TransactionType.INCOME
            or attrs.get("is_transfer", getattr(row, "is_transfer", False))
            or attrs.get("is_planned", getattr(row, "is_planned", False))
        ):
            raise serializers.ValidationError(
                {"refund_category": "Choose a posted inflow that is not a transfer."}
            )
        if (row is None or row.source == TransactionSource.MANUAL) and (
            "refund_category" in attrs or "account" in attrs
        ):
            account = attrs.get("account") or row.account
            if account.sync_pending:
                raise serializers.ValidationError(
                    {"refund_category": "Wait for the bank import to finish."}
                )

    def _validate_plan(self, attrs):
        # Unrelated edits leave posting state alone, even after the due date.
        if "date" not in attrs and attrs.get("is_planned") is not False:
            return
        entry_date = attrs.get("date", getattr(self.instance, "date", None))
        if entry_date > reporting_date(self.context["request"]):
            if attrs.get("is_planned") is False:
                raise serializers.ValidationError(
                    {
                        "date": [
                            "To post this transaction, choose today or an earlier date."
                        ]
                    }
                )
            attrs["is_planned"] = True

    def validate(self, attrs):
        account = attrs.get("account")
        category = attrs.get("category")
        transaction_type = attrs.get(
            "transaction_type",
            getattr(self.instance, "transaction_type", None),
        )
        if account is not None and account.is_archived:
            raise serializers.ValidationError({"account": [ARCHIVED_ACCOUNT_MESSAGE]})
        if category is not None and category.is_archived:
            raise serializers.ValidationError({"category": [ARCHIVED_CATEGORY_MESSAGE]})
        effective_category = category or getattr(self.instance, "category", None)
        if (
            effective_category is not None
            and transaction_type is not None
            and effective_category.category_type != transaction_type
        ):
            raise serializers.ValidationError(
                {"category": [CATEGORY_TYPE_MISMATCH_MESSAGE]}
            )
        if (
            isinstance(self.initial_data, Mapping)
            and "is_transfer" in self.initial_data
            and self.instance is not None
            and (
                self.instance.is_pending
                or self.instance.is_provider_removed
                or self.instance.is_superseded
                or self.instance.is_pending_initial_import
            )
        ):
            raise serializers.ValidationError(
                {"is_transfer": [AUDIT_TRANSFER_EDIT_MESSAGE]}
            )
        if getattr(
            self.instance, "source", None
        ) == TransactionSource.PLAID and isinstance(self.initial_data, Mapping):
            blocked = set(self.initial_data) - {
                "category",
                "note",
                "is_transfer",
                "refund_category",
            }
            if blocked:
                raise serializers.ValidationError(
                    {"non_field_errors": [SYNCED_PATCH_MESSAGE]}
                )
        else:
            self._validate_plan(attrs)
        self._validate_refund(attrs, transaction_type)
        return attrs

    def update(self, instance, validated_data):
        if instance.source == TransactionSource.PLAID:
            category = validated_data.pop("category", None)
            note = validated_data.pop("note", None)
            is_transfer = validated_data.pop("is_transfer", None)
            if category is not None:
                instance.category = category
                instance.category_customized = True
            if note is not None:
                instance.note = note
                instance.note_customized = True
            if is_transfer is not None:
                instance.is_transfer = is_transfer
            if "refund_category" in validated_data:
                instance.refund_category = validated_data["refund_category"]
            instance.save()
            return instance
        if not instance.is_planned and validated_data == {"is_planned": False}:
            return instance
        planned = validated_data.get("is_planned", instance.is_planned)
        if planned != instance.is_planned:
            instance.posted_at = None if planned else timezone.now()
        return super().update(instance, validated_data)
