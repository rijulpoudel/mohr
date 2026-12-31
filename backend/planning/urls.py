from django.urls import path

from planning import views

urlpatterns = [
    path("", views.planning, name="planning"),
    path("bills/", views.create_bill, name="bill-create"),
    path("bills/<int:pk>/", views.bill_detail, name="bill-detail"),
    path("plan/", views.spend_plan, name="spend-plan"),
]
