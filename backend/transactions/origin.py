"""Import posted Origin history without writing to bank or spendable accounts."""

import hashlib
import json
import re
from datetime import timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core import signing
from django.db import IntegrityError, transaction
from django.db.models import Min
from rest_framework import serializers
from rest_framework.decorators import api_view, parser_classes, permission_classes
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.parsers import JSONParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from accounts.models import Account, AccountType
from categories.models import Category
from config.pilot import is_pilot_owner, pilot_configured
from config.reporting import reporting_date
from plaid_integration.models import (
    PlaidAccountLink,
    PlaidConnection,
    PlaidConnectionStatus,
    TransactionsUpdateStatus,
)
from transactions.models import Transaction, TransactionSource, TransactionType
from transactions.rules import ReviewConflict
from transactions.serializers import PlanFlagField

MAX_ROWS = 3000
MAX_BYTES = 2 * 1024 * 1024
PREVIEW_SECONDS = 15 * 60
INVALID = "Choose a valid Origin export with up to 3,000 rows per preview."
STALE = "This preview changed or expired. Review the file again before importing."
WAIT = "Wait for the first bank import to finish, then preview again."


class OriginRowSerializer(serializers.Serializer):
    date = serializers.DateField()
    amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, min_value=Decimal("0.01")
    )
    transaction_type = serializers.ChoiceField(choices=TransactionType.values)
    note = serializers.CharField(max_length=1000, allow_blank=True)
    account = serializers.CharField(max_length=100, allow_blank=True)
    category = serializers.CharField(max_length=100, allow_blank=True)
    is_transfer = PlanFlagField()

    def to_internal_value(self, data):
        # The client strips unsupported, pending and planned rows. Never silently
        # drop extra fields that could change how a record should be counted.
        if (
            not isinstance(data, dict)
            or data.keys() != self.fields.keys()
            or any(
                not isinstance(v, str) for k, v in data.items() if k != "is_transfer"
            )
            or not re.fullmatch(r"[0-9]{1,10}\.[0-9]{2}", data["amount"])
            or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", data["date"])
        ):
            raise ValidationError(INVALID)
        return super().to_internal_value(data)


def _payload(request, commit):
    if not pilot_configured() or not is_pilot_owner(request.user):
        raise NotFound()
    if int(request.META.get("CONTENT_LENGTH") or 0) > MAX_BYTES:
        raise ValidationError(INVALID)
    data = request.data
    fields = {"rows", "preview_token"} if commit else {"rows"}
    if not isinstance(data, dict) or data.keys() != fields:
        raise ValidationError(INVALID)
    rows = data["rows"]
    token = data.get("preview_token", "")
    if (
        not isinstance(rows, list)
        or not 1 <= len(rows) <= MAX_ROWS
        or not isinstance(token, str)
        or not token.isascii()
        or len(token) > 200
    ):
        raise ValidationError(INVALID)
    serializer = OriginRowSerializer(data=rows, many=True)
    if not serializer.is_valid():
        raise ValidationError(INVALID)
    return serializer.validated_data, token


def _digest(value):
    data = json.dumps(value, default=str, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


def _identity(row):
    # Preserve separate merchants and accounts across file and batch boundaries.
    # Changing a category or transfer classification must not reimport a charge.
    note = " ".join(row["note"].casefold().split())
    account = " ".join(row["account"].casefold().split())
    return _digest([row["date"], row["transaction_type"], row["amount"], note, account])


def _bank_cutoff(user, today, existing, *, lock):
    banks = (
        PlaidConnection.objects.filter(user=user)
        .exclude(
            status__in=(
                PlaidConnectionStatus.DISCONNECTED,
                PlaidConnectionStatus.REVOKED,
            )
        )
        .order_by("pk")
        .values_list("pk", "transactions_update_status")
    )
    if lock:
        # Bank sync locks its own connection before changing the ledger.
        banks = banks.select_for_update()
    linked = []
    for pk, progress in banks:
        if progress != TransactionsUpdateStatus.HISTORICAL_UPDATE_COMPLETE:
            raise ReviewConflict(WAIT)
        linked.append(pk)
    if PlaidAccountLink.objects.filter(
        user=user, connection_id__in=linked, anchor_applied_at__isnull=True
    ).exists():
        raise ReviewConflict(WAIT)
    # The export has names, not a reliable mapping to Plaid account IDs.
    # Protect the first 90 days of bank activity even before linking a bank.
    # If a linked bank supplied more history, keep those older dates out too.
    cutoff = today - timedelta(days=90)
    first = existing.filter(source=TransactionSource.PLAID).aggregate(day=Min("date"))[
        "day"
    ]
    return min(cutoff, first) if first else cutoff


def _match(user, rows, today, *, commit):
    existing = Transaction.objects.filter(
        user=user,
        account__user=user,
        category__user=user,
        is_provider_removed=False,
        is_superseded=False,
    )
    cutoff = _bank_cutoff(user, today, existing, lock=commit)
    dates = {row["date"] for row in rows}
    # Manual or bank records pre-dating this import have no Origin identity.
    # Treat a possible same-day amount match as a duplicate across accounts.
    overlaps = set(
        existing.filter(date__in=dates, origin_fingerprint__isnull=True)
        .order_by()
        .values_list("date", "transaction_type", "amount")
    )
    fingerprints = [_identity(row) for row in rows]
    seen = set(
        existing.filter(origin_fingerprint__in=fingerprints)
        .order_by()
        .values_list("origin_fingerprint", flat=True)
    )
    accepted = []
    duplicates = skipped = 0
    for index, (row, key) in enumerate(zip(rows, fingerprints, strict=True)):
        if row["date"] >= cutoff:
            skipped += 1
        elif (
            key in seen
            or (row["date"], row["transaction_type"], row["amount"]) in overlaps
        ):
            duplicates += 1
        else:
            accepted.append(index)
            seen.add(key)
    return accepted, duplicates, skipped


def _archive_name(name):
    label = f"Origin · {name or 'History'}"
    if len(label) <= 100:
        return label
    return f"{label[:91]}·{_digest(label.casefold())[:8]}"


def _write(user, rows):
    # Never attach historical spending to an ordinary account with a similar
    # display name. Only an earlier Origin import can establish an archive.
    accounts = {
        account.name.casefold(): account
        for account in Account.objects.filter(
            user=user,
            is_archived=True,
            plaid_account_links__isnull=True,
            transactions__user=user,
            transactions__origin_fingerprint__isnull=False,
        ).distinct()
    }
    categories = {
        (category.category_type, category.name.strip().casefold()): category
        for category in Category.objects.filter(user=user)
    }
    new_accounts = []
    new_categories = []
    entries = []
    for row in rows:
        name = _archive_name(" ".join(row["account"].split()))
        if name.casefold() not in accounts:
            account = Account(
                user=user,
                is_archived=True,
                name=name,
                account_type=AccountType.CASH,
                opening_balance=Decimal("0.00"),
            )
            accounts[name.casefold()] = account
            new_accounts.append(account)
        direction = row["transaction_type"]
        category = categories.get((direction, row["category"].casefold()))
        if category is None:
            # Reserve the ordinary names, especially Plaid's Uncategorized,
            # for future active categories.
            label = _archive_name(row["category"])
            key = (direction, label.casefold())
            if key not in categories:
                categories[key] = Category(
                    user=user, category_type=direction, name=label, is_archived=True
                )
                new_categories.append(categories[key])
            category = categories[key]
        entries.append(
            Transaction(
                user=user,
                account=accounts[name.casefold()],
                category=category,
                transaction_type=direction,
                amount=row["amount"],
                date=row["date"],
                note=row["note"],
                is_transfer=row["is_transfer"],
                origin_fingerprint=_identity(row),
            )
        )
    Account.objects.bulk_create(new_accounts)
    Category.objects.bulk_create(new_categories)
    Transaction.objects.bulk_create(entries, batch_size=250)


def _review(user, rows, token, today, *, commit):
    accepted, duplicates, skipped = _match(user, rows, today, commit=commit)
    # The phone sends the same rows twice. The server stores no unconfirmed
    # file, and the token contains only a signed digest, never statement data.
    digest = _digest([user.pk, rows, accepted, duplicates, skipped])
    signer = signing.TimestampSigner(salt="transactions.origin.preview")
    if commit:
        try:
            if signer.unsign(token, max_age=PREVIEW_SECONDS) != digest:
                raise ReviewConflict(STALE)
        except signing.BadSignature:
            raise ReviewConflict(STALE) from None
        if accepted:
            _write(user, [rows[i] for i in accepted])
    else:
        token = signer.sign(digest)
    return Response(
        {
            "preview_token": token,
            "accepted": accepted,
            "duplicates": duplicates,
            "skipped": skipped,
            "imported": len(accepted) if commit else 0,
            "balance_unchanged": True,
        },
        headers={"Cache-Control": "no-store"},
    )


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@parser_classes([JSONParser])
def origin_preview(request):
    rows, token = _payload(request, False)
    return _review(request.user, rows, token, reporting_date(request), commit=False)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@parser_classes([JSONParser])
def origin_import(request):
    rows, token = _payload(request, True)
    try:
        with transaction.atomic():
            # Serialize confirmations for this owner, including a retry while a
            # response is still in flight. Recheck eligibility under the lock.
            user = (
                get_user_model()
                .objects.select_for_update(no_key=True)
                .filter(pk=request.user.pk)
                .first()
            )
            if not is_pilot_owner(user):
                raise NotFound()
            return _review(user, rows, token, reporting_date(request), commit=True)
    except IntegrityError:
        raise ReviewConflict(STALE) from None
