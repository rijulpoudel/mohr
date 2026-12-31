"""Read-only matching against posted expenses in the planning snapshot."""

from calendar import monthrange
from collections import Counter, defaultdict
from datetime import date

from django.db.models import F

from planning.history import charge_name, merchant_key, posted_charges
from planning.models import MAX_NEXT_INDEX, BillReview, Frequency, IgnoredPayment

WINDOW = 2
DAYS = {Frequency.WEEKLY: 7, Frequency.BIWEEKLY: 14}
MONTHS = {Frequency.MONTHLY: 1, Frequency.QUARTERLY: 3, Frequency.YEARLY: 12}


def _occurrence(bill, charge):
    # Only inspect the five calendar days near the posted date, even for an
    # old weekly schedule. Dates use the same anchor as planning/calendar.ts.
    start = bill.start_date
    posted = charge.date.toordinal()
    first = max(start.toordinal(), posted - WINDOW)
    last = min(date.max.toordinal(), posted + WINDOW)
    if (charge.posted_at or charge.created_at) <= bill.created_at:
        # A charge already posted when the schedule was created is not
        # evidence of an early payment toward a new, upcoming bill.
        last = min(last, posted)
    for ordinal in range(first, last + 1):
        day = date.fromordinal(ordinal)
        if bill.frequency in DAYS:
            index, remainder = divmod((day - start).days, DAYS[bill.frequency])
        else:
            months = (day.year - start.year) * 12 + day.month - start.month
            index, remainder = divmod(months, MONTHS[bill.frequency])
            if day.day != min(start.day, monthrange(day.year, day.month)[1]):
                continue
        if not remainder and 0 <= index <= MAX_NEXT_INDEX:
            return index, day
    return None


def payment_matches(request, bills):
    active = [bill for bill in bills if not bill.paused]
    if not active:
        return []

    # The owner can rename a detected bill. Its linked merchant is more
    # specific than the display name and applies only to that account.
    user = request.user
    linked = dict(
        BillReview.objects.filter(
            account__user=user, bill__user=user, bill__account_id=F("account_id")
        ).values_list("bill_id", "merchant_key")
    )
    schedules = defaultdict(list)
    for bill in active:
        key = linked.get(bill.pk) or merchant_key(
            bill.account_id, bill.name, require_specific=True
        )
        if key:
            schedules[bill.account_id, key, bill.amount].append(bill)

    earliest = min(bill.start_date.toordinal() for bill in active)
    rows = (
        posted_charges(request)
        .filter(
            account_id__in={bill.account_id for bill in active},
            date__gte=date.fromordinal(max(1, earliest - WINDOW)),
            amount__in={bill.amount for bill in active},
        )
        .only(
            "account_id",
            "amount",
            "date",
            "created_at",
            "posted_at",
            "provider_name",
            "note",
        )
        .order_by("-date", "-id")
    )

    # Count both sides before applying corrections. Two identical charges
    # or overlapping bills are ambiguous, even if one link was ignored.
    candidates = []
    per_charge = Counter()
    per_occurrence = Counter()
    for row in rows.iterator():
        key = merchant_key(row.account_id, charge_name(row), require_specific=True)
        for bill in schedules.get((row.account_id, key, row.amount), ()):
            occurrence = _occurrence(bill, row)
            if occurrence:
                index, due = occurrence
                # A manually handled occurrence may have used this debit.
                # Count it as a competitor without marking it paid again.
                per_charge[row.pk] += 1
                if index < bill.next_index:
                    continue
                candidates.append((bill.pk, index, due, row))
                per_occurrence[bill.pk, index] += 1

    ignored = set(
        IgnoredPayment.objects.filter(
            bill__user=user,
            bill__account__user=user,
            transaction__user=user,
            transaction__account__user=user,
        ).values_list("bill_id", "transaction_id", "due_date")
    )
    return [
        {
            "bill": bill_id,
            "transaction": row.pk,
            "index": index,
            "due_date": due.isoformat(),
            "date": row.date.isoformat(),
            "name": charge_name(row),
            "amount": format(row.amount, ".2f"),
            "ignored": (bill_id, row.pk, due) in ignored,
        }
        for bill_id, index, due, row in candidates
        if per_charge[row.pk] == 1 and per_occurrence[bill_id, index] == 1
    ]
