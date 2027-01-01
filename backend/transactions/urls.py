from rest_framework.routers import SimpleRouter

from transactions.views import MerchantRuleViewSet, TransactionViewSet

router = SimpleRouter()
router.register("transactions/rules", MerchantRuleViewSet, basename="merchant-rule")
router.register("transactions", TransactionViewSet, basename="transaction")

urlpatterns = router.urls
