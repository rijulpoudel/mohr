from django.urls import path
from rest_framework.routers import SimpleRouter

from transactions.origin import origin_import, origin_preview
from transactions.views import MerchantRuleViewSet, TransactionViewSet

router = SimpleRouter()
router.register("transactions/rules", MerchantRuleViewSet, basename="merchant-rule")
router.register("transactions", TransactionViewSet, basename="transaction")

urlpatterns = [
    path("transactions/origin/preview/", origin_preview, name="origin-preview"),
    path("transactions/origin/import/", origin_import, name="origin-import"),
    *router.urls,
]
