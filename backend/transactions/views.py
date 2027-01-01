from django.db import transaction
from django.db.models import Q
from django.db.models.functions import Coalesce
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from transactions.models import MerchantRule, TransactionSource
from transactions.selectors import owned_transactions, visible_transactions
from transactions.serializers import (
    SYNCED_DELETE_MESSAGE,
    MerchantRuleSerializer,
    RevisionSerializer,
    RuleChangeSerializer,
    TransactionFilterSerializer,
    TransactionReviewSerializer,
    TransactionSerializer,
)


class TransactionViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.RetrieveModelMixin,
    mixins.UpdateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    permission_classes = [IsAuthenticated]
    serializer_class = TransactionSerializer
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        if self.action == "review":
            user = self.request.user
            return (
                visible_transactions(user)
                .filter(
                    Q(connection__isnull=True) | Q(connection__user=user),
                    account__user=user,
                    category__user=user,
                )
                .select_related("account")
                .select_for_update(of=("self",))
            )
        # Owner-scoped rows, annotated for serialization. Provider-removed
        # and superseded audit rows stay reachable by exact ID so detail,
        # PATCH, and DELETE keep their contract; only list() hides them.
        rows = owned_transactions(self.request.user)
        if self.action == "partial_update":
            return rows.select_for_update(of=("self",))
        return rows

    @transaction.atomic
    def partial_update(self, request, *args, **kwargs):
        # Hold the row lock through validation and save. Concurrent edits
        # must see any posting, classification or provider state change.
        return super().partial_update(request, *args, **kwargs)

    @action(detail=True, methods=["patch"])
    @transaction.atomic
    def review(self, request, pk=None):
        review = TransactionReviewSerializer(
            self.get_object(), data=request.data, context=self.get_serializer_context()
        )
        review.is_valid(raise_exception=True)
        return Response(self.get_serializer(review.save()).data)

    def list(self, request, *args, **kwargs):
        queryset = visible_transactions(request.user)
        filter_serializer = TransactionFilterSerializer(
            data=request.query_params,
            context={"request": request},
        )
        filter_serializer.is_valid(raise_exception=True)
        filters = filter_serializer.validated_data
        if "account" in filters:
            queryset = queryset.filter(account=filters["account"])
        if "category" in filters:
            queryset = queryset.alias(
                effective_category=Coalesce("refund_category_id", "category_id")
            ).filter(effective_category=filters["category"].pk)
        if "transaction_type" in filters:
            queryset = queryset.filter(transaction_type=filters["transaction_type"])
        if "start_date" in filters:
            queryset = queryset.filter(date__gte=filters["start_date"])
        if "end_date" in filters:
            queryset = queryset.filter(date__lte=filters["end_date"])
        if filters.get("search"):
            queryset = queryset.filter(
                Q(note__icontains=filters["search"])
                | Q(provider_name__icontains=filters["search"])
            )
        serializer = self.get_serializer(queryset, many=True)
        return Response(serializer.data)

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        if instance.source == TransactionSource.PLAID:
            # A synced row is a provider-owned audit record retained for
            # history; v0.1 deletes are hard deletes, so this is rejected.
            return Response(
                {"detail": SYNCED_DELETE_MESSAGE},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return super().destroy(request, *args, **kwargs)


class MerchantRuleViewSet(mixins.ListModelMixin, viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = MerchantRuleSerializer
    http_method_names = ["get", "patch", "delete", "head", "options"]

    def get_queryset(self):
        rows = MerchantRule.objects.filter(
            user=self.request.user, category__user=self.request.user
        )
        if self.action in ("partial_update", "destroy"):
            return rows.select_for_update(of=("self",))
        return rows

    @transaction.atomic
    def partial_update(self, request, pk=None):
        change = RuleChangeSerializer(self.get_object(), data=request.data)
        change.is_valid(raise_exception=True)
        return Response(self.get_serializer(change.save()).data)

    @transaction.atomic
    def destroy(self, request, pk=None):
        rule = self.get_object()
        RevisionSerializer(rule, data=request.data).is_valid(raise_exception=True)
        rule.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
