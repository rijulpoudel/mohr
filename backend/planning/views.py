from django.db import connection, transaction
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from planning.history import charge_history, lock_review, owned_charges
from planning.models import Bill, IgnoredPayment, SpendPlan
from planning.payments import payment_matches
from planning.serializers import (
    BillSerializer,
    PaymentCorrectionSerializer,
    SpendPlanSerializer,
)
from planning.snapshot import account_snapshot


def owned_bills(user):
    return Bill.objects.filter(user=user, account__user=user)


def owned_plan(user):
    return SpendPlan.objects.filter(user=user, account__user=user)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def planning(request):
    # Pending debits can post during a sync. Read them and the posted balance
    # from one snapshot to avoid counting the same debit twice or missing it.
    new_snapshot = connection.vendor == "postgresql" and connection.get_autocommit()
    with transaction.atomic():
        if new_snapshot:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"
                )
        context = {"request": request}
        plan = owned_plan(request.user).first()
        bills = owned_bills(request.user)
        data = {
            "bills": BillSerializer(bills, many=True, context=context).data,
            "plan": SpendPlanSerializer(plan, context=context).data if plan else None,
            **account_snapshot(request.user),
        }
        if request.headers.get("X-Mohr-Payments") == "1":
            data["payments"] = payment_matches(request, bills)
    return Response(data, headers={"Cache-Control": "private, no-store"})


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def history(request):
    return Response(
        charge_history(request), headers={"Cache-Control": "private, no-store"}
    )


@api_view(["POST", "DELETE"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def dismissal(request, pk):
    review = lock_review(request, pk)
    if review.bill_id:
        raise ValidationError(
            {"source_transaction": ["You already track this charge."]}
        )
    if request.method == "POST" and not review.pk:
        review.save()
    elif request.method == "DELETE" and review.pk:
        review.delete()
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def create_bill(request):
    serializer = BillSerializer(data=request.data, context={"request": request})
    serializer.is_valid(raise_exception=True)
    serializer.save(user=request.user)
    return Response(serializer.data, status=status.HTTP_201_CREATED)


@api_view(["PATCH", "DELETE"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def bill_detail(request, pk):
    bill = get_object_or_404(
        owned_bills(request.user).select_for_update(of=("self",)), pk=pk
    )
    if request.method == "DELETE":
        bill.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
    serializer = BillSerializer(
        bill, data=request.data, partial=True, context={"request": request}
    )
    serializer.is_valid(raise_exception=True)
    serializer.save()
    return Response(serializer.data)


@api_view(["PUT"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def correct_payment(request, pk, transaction_id):
    user = request.user
    bill = get_object_or_404(owned_bills(user).select_for_update(of=("self",)), pk=pk)
    charge = get_object_or_404(
        owned_charges(user).select_for_update(of=("self",)), pk=transaction_id
    )
    data = PaymentCorrectionSerializer(data=request.data)
    data.is_valid(raise_exception=True)
    due = data.validated_data["due_date"]
    related = owned_bills(user).filter(account_id=bill.account_id, amount=bill.amount)
    if not any(
        row["bill"] == pk
        and row["transaction"] == charge.pk
        and row["due_date"] == due.isoformat()
        for row in payment_matches(request, related)
    ):
        raise ValidationError({"detail": "This match changed. Refresh your bills."})
    if data.validated_data["ignored"]:
        IgnoredPayment.objects.get_or_create(
            bill=bill, transaction=charge, due_date=due
        )
    else:
        IgnoredPayment.objects.filter(
            bill=bill, transaction=charge, due_date=due
        ).delete()
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(["PUT", "DELETE"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def spend_plan(request):
    if request.method == "DELETE":
        # A tab can outlive its login or the chosen account. Lock the exact
        # plan the user saw, even if its checking account has since been archived.
        account_id = (
            request.data.get("account") if isinstance(request.data, dict) else None
        )
        if type(account_id) is not int or not 0 < account_id < 2**63:
            raise ValidationError(
                {"account": ["Provide the plan's checking account ID."]}
            )
        plan = get_object_or_404(
            owned_plan(request.user).select_for_update(of=("self",)),
            account_id=account_id,
        )
        plan.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    context = {"request": request}
    serializer = SpendPlanSerializer(data=request.data, context=context)
    serializer.is_valid(raise_exception=True)
    plan, _ = SpendPlan.objects.update_or_create(
        user=request.user, defaults=serializer.validated_data
    )
    return Response(SpendPlanSerializer(plan, context=context).data)
