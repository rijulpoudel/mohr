from django.urls import path

from dashboard.views import (
    CashFlowSummaryView,
    DashboardSummaryView,
    DashboardTrendView,
)

urlpatterns = [
    path(
        "dashboard/summary/",
        DashboardSummaryView.as_view(),
        name="dashboard-summary",
    ),
    path(
        "dashboard/trend/",
        DashboardTrendView.as_view(),
        name="dashboard-trend",
    ),
    path(
        "cash-flow/summary/",
        CashFlowSummaryView.as_view(),
        name="cash-flow-summary",
    ),
]
