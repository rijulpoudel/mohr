from decimal import Decimal

from django.db.models import (
    DecimalField,
    ExpressionWrapper,
    F,
    OuterRef,
    Subquery,
    Sum,
    Value,
)
from django.db.models.functions import Coalesce, ExtractMonth, ExtractYear

from budgets.models import MonthlyBudget
from transactions.models import TransactionType
from transactions.selectors import reporting_transactions


def budget_spent_subquery():
    """Per-budget expense sum following the shared monthly budget formula.

    Applies the shared reporting predicate so provider lifecycle rows, rows
    on not-yet-anchored linked accounts, and user-confirmed transfer legs
    never count as spending.
    """
    return Coalesce(
        Subquery(
            reporting_transactions(OuterRef("user"))
            .filter(
                report_category_id=OuterRef("category_id"),
                report_type=TransactionType.EXPENSE,
                date__year=ExtractYear(OuterRef("month")),
                date__month=ExtractMonth(OuterRef("month")),
            )
            .values("user")
            .annotate(total=Sum("report_amount"))
            .values("total"),
            output_field=DecimalField(max_digits=30, decimal_places=2),
        ),
        Value(Decimal("0.00")),
        output_field=DecimalField(max_digits=30, decimal_places=2),
    )


def budgets_with_spending(user):
    """Budgets owned by `user` annotated with live spent and remaining."""
    return MonthlyBudget.objects.filter(user=user).annotate(
        spent=budget_spent_subquery(),
        remaining=ExpressionWrapper(
            F("amount") - F("spent"),
            output_field=DecimalField(max_digits=30, decimal_places=2),
        ),
    )
