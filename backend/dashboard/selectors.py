from datetime import date, timedelta
from decimal import Decimal

from django.db.models import Count, DecimalField, Q, Sum
from django.db.models.functions import Coalesce, TruncMonth

from accounts.selectors import owned_accounts_with_balances
from budgets.selectors import budgets_with_spending
from transactions.models import TransactionType
from transactions.selectors import (
    counting_transactions,
    reporting_transactions,
)


def month_bounds(today):
    """First day of `today`'s month and the exclusive start of the next."""
    month_start = today.replace(day=1)
    if month_start.month == 12:
        next_month_start = month_start.replace(year=month_start.year + 1, month=1)
    else:
        next_month_start = month_start.replace(month=month_start.month + 1)
    return month_start, next_month_start


def month_bounds_for_key(month_key):
    """(month start, exclusive next-month start) for a validated ``YYYY-MM``.

    December rolls into January. ``9999-12`` has no representable next
    month in ``datetime.date``, so ``None`` signals that the caller must
    bound the month by year and month instead.
    """
    year, month = (int(part) for part in month_key.split("-"))
    month_start = date(year, month, 1)
    if month_start.month == 12:
        if month_start.year == 9999:
            return month_start, None
        next_month_start = month_start.replace(year=month_start.year + 1, month=1)
    else:
        next_month_start = month_start.replace(month=month_start.month + 1)
    return month_start, next_month_start


def total_balance(user):
    """Sum current balances of the user's active accounts."""
    accounts = owned_accounts_with_balances(user).filter(is_archived=False)
    return sum(
        (account.current_balance for account in accounts),
        Decimal("0.00"),
    )


def _report_aggregates():
    return {
        "income": Sum(
            "report_amount",
            filter=Q(report_type=TransactionType.INCOME),
            default=Decimal("0.00"),
        ),
        "expenses": Sum(
            "report_amount",
            filter=Q(report_type=TransactionType.EXPENSE),
            default=Decimal("0.00"),
        ),
        "transaction_count": Count("id"),
    }


def current_month_totals(user, month_start, next_month_start):
    """Income and expense sums for the user's transactions in the month.

    Applies the shared reporting predicate so provider lifecycle rows, rows
    on not-yet-anchored linked accounts, and user-confirmed transfer legs
    never move month totals.
    """
    rows = reporting_transactions(user).filter(
        date__gte=month_start, date__lt=next_month_start
    )
    totals = rows.aggregate(**_report_aggregates())
    return totals["income"], totals["expenses"]


def dashboard_trend(user, month_key):
    """Six cash-flow months through month_key, clipped at January 0001."""
    last_month, next_month = month_bounds_for_key(month_key)
    end = next_month - timedelta(days=1) if next_month else date.max
    months = [last_month]
    while len(months) < 6 and months[-1] > date.min:
        months.append((months[-1] - timedelta(days=1)).replace(day=1))

    grouped = (
        reporting_transactions(user)
        .filter(
            account__user=user,
            category__user=user,
            date__range=(months[-1], end),
        )
        .values(month=TruncMonth("date"))
        .annotate(**_report_aggregates())
        .order_by()
    )
    totals = {row["month"]: row for row in grouped}
    empty = {
        "income": Decimal("0.00"),
        "expenses": Decimal("0.00"),
        "transaction_count": 0,
    }
    return [
        {**totals.get(month, empty), "month": month.isoformat()[:7]}
        for month in reversed(months)
    ]


def budget_totals(user, month_start):
    """Budgeted and remaining sums for the user's budgets in the month."""
    budgets = budgets_with_spending(user).filter(month=month_start)
    budgeted = sum((budget.amount for budget in budgets), Decimal("0.00"))
    remaining = sum((budget.remaining for budget in budgets), Decimal("0.00"))
    return budgeted, remaining


def recent_transactions(user):
    """Newest five counting rows owned by `user` in model order."""
    return list(counting_transactions(user)[:5])


def dashboard_summary(user, *, today: date):
    """Aggregate dashboard values for the authenticated user."""
    month_start, next_month_start = month_bounds(today)
    income_total, expense_total = current_month_totals(
        user,
        month_start,
        next_month_start,
    )
    budgeted_total, remaining_total = budget_totals(user, month_start)
    return {
        "total_balance": total_balance(user),
        "current_month_income": income_total,
        "current_month_expenses": expense_total,
        "total_budgeted": budgeted_total,
        "remaining_budget": remaining_total,
        "recent_transactions": recent_transactions(user),
    }


def cash_flow_summary(user, month_key):
    """Cash-flow totals and category breakdowns for one month.

    `month_key` is a validated ``YYYY-MM`` string. Applies the shared
    reporting predicate so provider lifecycle rows, rows on not-yet-anchored
    linked accounts, and user-confirmed transfer legs never count. The
    category join is restricted to the
    owner's own categories so a defensively malformed cross-user row can
    neither move a total nor leak a foreign category name.
    """
    month_start, next_month_start = month_bounds_for_key(month_key)
    rows = reporting_transactions(user).filter(
        category__user=user,
        date__gte=month_start,
    )
    if next_month_start is None:
        rows = rows.filter(
            date__year=month_start.year,
            date__month=month_start.month,
        )
    else:
        rows = rows.filter(date__lt=next_month_start)
    totals = rows.aggregate(**_report_aggregates())
    income_total = totals["income"]
    expense_total = totals["expenses"]

    grouped = (
        rows.values(
            "report_category_id",
            "report_type",
            report_category_name=Coalesce("refund_category__name", "category__name"),
        )
        .annotate(
            amount_total=Sum(
                "report_amount",
                output_field=DecimalField(max_digits=30, decimal_places=2),
            ),
            category_count=Count("id"),
        )
        .order_by("-amount_total", "report_category_name", "report_category_id")
    )
    income_categories = []
    expense_categories = []
    for row in grouped:
        item = {
            "category_id": row["report_category_id"],
            "category_name": row["report_category_name"],
            "amount": row["amount_total"],
            "transaction_count": row["category_count"],
        }
        if row["report_type"] == TransactionType.INCOME:
            income_categories.append(item)
        else:
            expense_categories.append(item)

    return {
        "month": month_key,
        "income": income_total,
        "expenses": expense_total,
        "net": income_total - expense_total,
        "transaction_count": totals["transaction_count"],
        "income_categories": income_categories,
        "expense_categories": expense_categories,
    }
