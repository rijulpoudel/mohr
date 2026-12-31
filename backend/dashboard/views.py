from django.utils.cache import patch_vary_headers
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from config.reporting import reporting_date
from dashboard.selectors import cash_flow_summary, dashboard_summary
from dashboard.serializers import (
    CashFlowMonthQuerySerializer,
    CashFlowSummarySerializer,
    DashboardSummarySerializer,
)


class DashboardSummaryView(APIView):
    permission_classes = [IsAuthenticated]
    http_method_names = ["get", "head", "options"]

    def get(self, request):
        today = reporting_date(request)
        serializer = DashboardSummarySerializer(
            dashboard_summary(request.user, today=today),
            context={"request": request},
        )
        response = Response(serializer.data)
        response["X-Mohr-Reporting-Month"] = today.isoformat()[:7]
        patch_vary_headers(response, ["X-Mohr-Time-Zone"])
        return response


class CashFlowSummaryView(APIView):
    permission_classes = [IsAuthenticated]
    http_method_names = ["get", "head", "options"]

    def get(self, request):
        query_serializer = CashFlowMonthQuerySerializer(
            data=request.query_params,
            context={"request": request},
        )
        query_serializer.is_valid(raise_exception=True)
        summary = cash_flow_summary(
            request.user,
            query_serializer.validated_data["month"],
        )
        serializer = CashFlowSummarySerializer(summary)
        return Response(serializer.data)
