import re

from rest_framework import serializers, status
from rest_framework.exceptions import APIException

from categories.models import Category
from transactions.models import MerchantRule, TransactionSource

# Keep the original bank text for display. Only case and whitespace vary
# across matches. Even a store number can distinguish two spending patterns.
_GENERIC_WORDS = frozenset(
    """
    account ach app atm autopay bank bill card cash check checking credit
    debit deposit direct electronic expense fee food gas groceries grocery income
    interest merchant mobile online pay payment payroll paypal pending pmt pos
    purchase recurring refund savings shopping transaction transfer uncategorized
    unknown venmo wire withdrawal zelle
    """.split()
)


def merchant_key(provider_name: str) -> str:
    key = " ".join(provider_name.lower().split())
    if any(word not in _GENERIC_WORDS for word in re.findall(r"[^\W\d_]{3,}", key)):
        return key
    return ""


class ReviewConflict(APIException):
    status_code = status.HTTP_409_CONFLICT
    default_detail = "This record changed. Refresh and try again."
    default_code = "conflict"


def active_target(user_id, direction, category_id):
    category = (
        Category.objects.select_for_update(no_key=True)
        .filter(
            user_id=user_id, pk=category_id, category_type=direction, is_archived=False
        )
        .first()
    )
    if category is None or category.name.strip().lower() == "uncategorized":
        raise serializers.ValidationError(
            {"category": "Choose an active category for this rule."}
        )
    return category


def remember_category(row):
    key = merchant_key(row.provider_name)
    if (
        not key
        or row.source != TransactionSource.PLAID
        or row.is_pending
        or row.is_planned
        or row.is_transfer
        or row.refund_category_id is not None
    ):
        raise serializers.ValidationError(
            {"remember": "Choose a posted bank transaction with a specific merchant."}
        )
    category = active_target(row.user_id, row.transaction_type, row.category_id)
    # Two reviews may refer to different postings with the same description.
    # The unique constraint resolves the race without replacing a saved choice.
    _, created = MerchantRule.objects.get_or_create(
        user_id=row.user_id,
        merchant_key=key,
        transaction_type=row.transaction_type,
        defaults={"merchant": row.provider_name, "category": category},
    )
    if not created:
        raise ReviewConflict("A rule already exists for this merchant and direction.")
