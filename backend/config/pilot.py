"""Restrict a dedicated deployment to its provisioned owner."""

from django.conf import settings
from django.contrib.auth import get_user_model, logout
from django.contrib.auth.backends import BaseBackend
from django.core.exceptions import PermissionDenied
from django.http import HttpResponse, HttpResponseRedirect, JsonResponse
from whitenoise.middleware import WhiteNoiseMiddleware

OWNER_EMAIL = "owner@mohr.invalid"
# A permissionless group marks an account created by bootstrap_pilot. An
# existing user's email and primary key alone never authorize a password reset.
OWNER_GROUP = "Mohr private pilot owner"
_LOGIN_PATHS = {
    "/login",
    "/login/",
    "/api/auth/csrf/",
    "/api/auth/me/",
    "/api/auth/google/config/",
}


def pilot_configured():
    owner_id = settings.PLAID_PILOT_USER_ID
    return (
        settings.MOHR_PRIVATE_PILOT
        and settings.PRODUCTION
        and not settings.DEBUG
        and not settings.GOOGLE_AUTH_ENABLED
        and isinstance(owner_id, int)
        and 0 < owner_id < 2**63
    )


def is_pilot_owner(user):
    return (
        user is not None
        and user.pk == settings.PLAID_PILOT_USER_ID
        and user.email == OWNER_EMAIL
        and user.is_active
        and not user.is_staff
        and not user.is_superuser
        and user.google_sub is None
        and user.groups.filter(name=OWNER_GROUP, permissions__isnull=True).exists()
    )


class PilotAuthenticationGuard(BaseBackend):
    """Run after Axes, before Django checks the password or creates a session."""

    def authenticate(self, request, username=None, **credentials):
        if settings.MOHR_PRIVATE_PILOT:
            if not pilot_configured() or username != OWNER_EMAIL:
                raise PermissionDenied
            user = (
                get_user_model().objects.filter(pk=settings.PLAID_PILOT_USER_ID).first()
            )
            if not is_pilot_owner(user):
                raise PermissionDenied
        # Defer credential verification to ModelBackend.
        return None


class PrivatePilotStaticMiddleware(WhiteNoiseMiddleware):
    """Let only the Django SPA view serve HTML with the private site marker."""

    def __call__(self, request):
        path = request.path_info
        if path.startswith(self.static_prefix) and path.casefold().endswith(
            ("/", ".html", ".html.gz", ".html.br")
        ):
            return HttpResponse(status=404)
        return super().__call__(request)


class PrivatePilotMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if not settings.MOHR_PRIVATE_PILOT:
            return self.get_response(request)
        if not pilot_configured():
            return HttpResponse(status=503)

        path = request.path_info
        read = request.method in ("GET", "HEAD")
        # Do not load a user/session before the receiver verifies Plaid's signature.
        if (
            read and (path == "/api/health/" or path.startswith(settings.STATIC_URL))
        ) or (request.method == "POST" and path == "/api/plaid/webhooks/transactions/"):
            return self.get_response(request)

        route = path.strip("/").casefold()
        if route.split("/", 1)[0] in {"admin", "register", "demo"}:
            return HttpResponse(status=404)
        if route == "api/auth/register" or (
            route.startswith("api/auth/google/") and route != "api/auth/google/config"
        ):
            return JsonResponse({"detail": "Not found."}, status=404)

        if request.user.is_authenticated:
            if is_pilot_owner(request.user):
                return self.get_response(request)
            logout(request)

        if (read and path in _LOGIN_PATHS) or (
            request.method == "POST" and path == "/api/auth/login/"
        ):
            return self.get_response(request)
        if path.startswith("/api/") or path == "/api":
            return JsonResponse(
                {"detail": "Authentication credentials were not provided."},
                status=401,
                headers={"WWW-Authenticate": "Session"},
            )
        # Never forward Plaid callback parameters to a login URL or its referrer.
        return HttpResponseRedirect(
            "/login",
            headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
        )
