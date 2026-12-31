"""Owner-scoped posted charges used to identify recurring expenses."""

import hashlib
import re
import unicodedata

from django.db.models import Case, Q, Value, When
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import NotFound, ValidationError

from accounts.models import Account
from config.reporting import reporting_date
from planning.models import BillReview
from transactions.models import Transaction, TransactionType
from transactions.selectors import reporting_transactions_q


def _merchant_key(account_id, name):
    # Match merchant() in frontend/src/planning/detection.ts. A review must
    # stay with its original merchant even after a charge is edited or removed.
    name = " ".join(unicodedata.normalize("NFKC", name).replace("\ufeff", " ").split())
    name = re.sub(
        r"^(?:pos |ach |debit card )?(?:purchase|debit|payment)(?: |$)",
        "",
        name,
        flags=re.IGNORECASE | re.ASCII,
    )
    name = re.sub(r"[#*][0-9]{4,}$", "", name).lower()
    words = "".join(c if unicodedata.category(c)[0] in "LMN" else " " for c in name)
    merchant = " ".join(words.split())
    if not merchant:
        return None
    # Save a scoped lookup key without copying a bank description or note.
    return hashlib.sha256(f"{account_id}:{merchant}".encode()).hexdigest()


def _charges(request):
    user = request.user
    return Transaction.objects.filter(
        reporting_transactions_q(),
        Q(connection__isnull=True) | Q(connection__user=user),
        user=user,
        account__user=user,
        account__is_archived=False,
        category__user=user,
        transaction_type=TransactionType.EXPENSE,
        refund_category__isnull=True,
        date__lte=reporting_date(request),
    )


def _name(charge):
    return charge.provider_name.strip() or charge.note.strip()


def _reviews(user):
    return BillReview.objects.filter(account__user=user).annotate(
        state=Case(
            When(bill__isnull=True, then=Value("dismissed")),
            When(bill__user=user, bill__account__user=user, then=Value("tracked")),
            default=Value("invalid"),
        )
    )


def charge_history(request):
    reviews = {
        (account, key): state
        for account, key, state in _reviews(request.user).values_list(
            "account_id", "merchant_key", "state"
        )
    }
    rows = (
        _charges(request)
        .only("account_id", "date", "amount", "provider_name", "note")
        .order_by("-date", "-id")
    )
    charges = []
    for row in rows.iterator():
        name = _name(row)
        if not name:
            continue
        review = reviews.get((row.account_id, _merchant_key(row.account_id, name)))
        if review == "invalid":
            continue
        charges.append(
            {
                "id": row.pk,
                "account": row.account_id,
                "date": row.date.isoformat(),
                "amount": format(row.amount, ".2f"),
                "name": name,
                "review": review,
            }
        )
    return charges


def lock_review(request, pk, account=None):
    # Creation already locks the selected account in PlanningSerializer.
    # Dismissals must take the same lock even when two tabs use different
    # transactions as evidence for the same merchant.
    if account is None:
        account = get_object_or_404(
            Account.objects.select_for_update(of=("self",)),
            user=request.user,
            is_archived=False,
            transactions__user=request.user,
            transactions__pk=pk,
        )
    charge = get_object_or_404(_charges(request).select_for_update(of=("self",)), pk=pk)
    if account.pk != charge.account_id:
        raise ValidationError(
            {"account": ["Choose the account that paid this charge."]}
        )
    key = _merchant_key(account.pk, _name(charge))
    if not key:
        raise NotFound()
    review = _reviews(request.user).filter(account=account, merchant_key=key).first()
    if review and review.state == "invalid":
        raise NotFound()
    return review or BillReview(account=account, merchant_key=key)
