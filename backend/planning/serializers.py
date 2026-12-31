import re
from decimal import Decimal

from rest_framework import serializers

from accounts.models import Account, AccountType
from planning.history import lock_review
from planning.models import MAX_NEXT_INDEX, Bill, SpendPlan


class CalendarDate(serializers.DateField):
    def to_internal_value(self, value):
        date = super().to_internal_value(value)
        if value != date.isoformat():
            raise serializers.ValidationError("Use YYYY-MM-DD.")
        return date


class PaymentCorrectionSerializer(serializers.Serializer):
    due_date = CalendarDate()
    ignored = serializers.BooleanField()

    def validate_ignored(self, value):
        if type(self.initial_data["ignored"]) is not bool:
            raise serializers.ValidationError("Choose true or false.")
        return value


class Money(serializers.DecimalField):
    def __init__(self, *, positive=False):
        super().__init__(
            max_digits=12,
            decimal_places=2,
            coerce_to_string=True,
            min_value=Decimal("0.01") if positive else Decimal("0.00"),
        )

    def to_internal_value(self, value):
        if not isinstance(value, str) or not re.fullmatch(
            r"[0-9]{1,10}(?:\.[0-9]{1,2})?", value
        ):
            raise serializers.ValidationError(
                "Enter an amount with up to two decimal places."
            )
        return super().to_internal_value(value)


class PlanningSerializer(serializers.ModelSerializer):
    account = serializers.PrimaryKeyRelatedField(
        queryset=Account.objects.none(),
        pk_field=serializers.IntegerField(min_value=1, max_value=2**63 - 1),
        error_messages={"does_not_exist": "Choose an active account."},
    )

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Lock a selected account until the write completes so an archive
        # cannot race validation. Unchanged historical links stay readable.
        self.fields["account"].queryset = Account.objects.select_for_update().filter(
            user=self.context["request"].user, is_archived=False
        )


class BillSerializer(PlanningSerializer):
    amount = Money(positive=True)
    start_date = CalendarDate()
    next_index = serializers.IntegerField(min_value=0, max_value=MAX_NEXT_INDEX)
    paused = serializers.BooleanField()
    source_transaction = serializers.IntegerField(
        min_value=1, max_value=2**63 - 1, required=False, write_only=True
    )

    class Meta:
        model = Bill
        fields = (
            "id",
            "account",
            "name",
            "kind",
            "amount",
            "frequency",
            "start_date",
            "next_index",
            "paused",
            "source_transaction",
        )

    def validate_source_transaction(self, value):
        if self.instance is not None:
            raise serializers.ValidationError("A saved bill cannot change its source.")
        if type(self.initial_data["source_transaction"]) is not int:
            raise serializers.ValidationError("Provide a transaction ID.")
        return value

    def validate(self, attrs):
        # Keep JSON types aligned with the demo. DRF otherwise converts a
        # number to a name and treats strings such as "yes" as a pause.
        errors = {}
        if "name" in attrs and not isinstance(self.initial_data["name"], str):
            errors["name"] = "Enter a name."
        if "paused" in attrs and not isinstance(self.initial_data.get("paused"), bool):
            errors["paused"] = "Choose true or false."
        if "next_index" in attrs and type(self.initial_data["next_index"]) is not int:
            errors["next_index"] = "Choose a whole occurrence number."
        if errors:
            raise serializers.ValidationError(errors)
        return attrs

    def create(self, validated_data):
        source = validated_data.pop("source_transaction", None)
        if source is None:
            return super().create(validated_data)
        review = lock_review(self.context["request"], source, validated_data["account"])
        if review.pk:
            raise serializers.ValidationError(
                {"source_transaction": ["You already reviewed this merchant."]}
            )
        bill = super().create(validated_data)
        review.bill = bill
        review.save()
        return bill


class SpendPlanSerializer(PlanningSerializer):
    payday = CalendarDate()
    essentials = Money()
    other = Money()
    cushion = Money()

    class Meta:
        model = SpendPlan
        fields = ("account", "payday", "essentials", "other", "cushion")

    def validate_account(self, account):
        if account.account_type != AccountType.CHECKING:
            raise serializers.ValidationError("Choose a checking account.")
        return account
