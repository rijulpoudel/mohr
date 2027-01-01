"""Authenticated Plaid Link endpoints (issue #37) and connections slice F.

The two connections endpoints for issue #38 slice F follow the frozen
``docs/plaid.md`` section 3 boundaries: ``GET /api/plaid/connections/`` is a
read-only owner-scoped list that never calls Plaid, never writes, and never
renders a stored secret, cursor, key id, or provider payload; ``POST
/api/plaid/connections/<id>/sync/`` is an owner-scoped manual sync trigger
that maps a ``SyncRunResult`` to ``200`` only once the opening-balance anchor
is set, ``202`` while the history window is still incomplete, and a fixed
``503`` when the run was blocked without mutating anything. Per the Render
Free single-process constraint, the GET route only reports persisted state;
it never performs Plaid calls, cursor writes, or any mutation.

The public ``POST /api/plaid/webhooks/transactions/`` receiver (issue #39
slices B and C) is a server-to-server Plaid callback per ``docs/plaid.md``
section 8: it reads the exact raw body and the ``Plaid-Verification`` JWT
first, verifies the ES256 signature through the gateway before any JSON
parsing or database access, and only then parses, validates, matches, and
persists a supported ``TRANSACTIONS`` webhook inside the bounded inbox.
Verified but malformed deliveries are quarantined as minimized rows and
answered with the fixed ``200`` so Plaid never retries poison forever; a
recognized event that cannot fit the bounded cap is answered with a fixed
``503`` so Plaid can retry. It requires no session authentication and is CSRF
exempt only here because signature verification replaces browser CSRF
protection; the exemption never weakens the authenticated Plaid routes.
"""

import hashlib
import json
import logging
from dataclasses import dataclass, replace

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.shortcuts import get_object_or_404
from django.urls import reverse
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import csrf_exempt
from rest_framework import status
from rest_framework.decorators import (
    api_view,
    authentication_classes,
    permission_classes,
    throttle_classes,
)
from rest_framework.exceptions import NotFound
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle

from plaid_integration.exchange_recovery import DuplicateBank, exchange_for_pilot
from plaid_integration.gateway import (
    PLAID_UNAVAILABLE_DETAIL,
    PlaidExchangeInvalidError,
    PlaidGateway,
    PlaidGatewayError,
)
from plaid_integration.link_flow import (
    finish_flow,
    flow_digest,
    record_initial_link,
    record_update_link,
)
from plaid_integration.models import PlaidConnection
from plaid_integration.redirect import request_matches_redirect
from plaid_integration.serializers import (
    EXCHANGE_INVALID_DETAIL,
    ConnectionSerializer,
    ExchangeRequestSerializer,
)
from plaid_integration.services import (
    ENV_PRODUCTION,
    ENV_SANDBOX,
    QUARANTINE_UNKNOWN_ITEM_ID,
    QUARANTINE_UNKNOWN_WEBHOOK_CODE,
    QUARANTINE_UNKNOWN_WEBHOOK_TYPE,
    PlaidEnvironmentMismatch,
    PlaidExchangeDuplicateItem,
    PlaidExchangeProviderDataError,
    PlaidPilotRefused,
    WebhookDuplicateEvent,
    WebhookInboxFull,
    active_environment,
    claim_exchange_handle,
    complete_connection_update,
    connection_for_webhook_item,
    decrypt_connection_access_token,
    disconnect_connection,
    environment_data_consistent,
    has_open_exchange_handle,
    perform_sync,
    persist_exchange_connection,
    persist_verified_item_webhook,
    persist_verified_webhook,
    plaid_client_user_id,
    production_exchange_allowed,
    production_pilot_link_allowed,
    quarantine_verified_webhook,
)
from plaid_integration.webhook_verification import (
    WEBHOOK_VERIFICATION_FAILED_DETAIL,
    PlaidWebhookVerificationError,
    verify_plaid_webhook,
)

logger = logging.getLogger(__name__)

WEBHOOK_RECEIVED_RESPONSE = {"status": "ok"}
WEBHOOK_INBOX_FULL_DETAIL = "Webhook inbox is full."

_QUARANTINE_MARKER = "Quarantined unprocessable verified Plaid webhook."

_WEBHOOK_TYPE_TRANSACTIONS = "TRANSACTIONS"
_WEBHOOK_TRANSACTIONS_SUPPORTED_CODES = frozenset(
    {"SYNC_UPDATES_AVAILABLE", "DEFAULT_UPDATE"}
)
_WEBHOOK_TYPE_ITEM = "ITEM"
_WEBHOOK_ITEM_SUPPORTED_CODES = frozenset(
    {"ERROR", "LOGIN_REPAIRED", "USER_PERMISSION_REVOKED"}
)
_WEBHOOK_TYPE_MAX_LENGTH = 50
_WEBHOOK_CODE_MAX_LENGTH = 50
_WEBHOOK_ITEM_ID_MAX_LENGTH = 100
_WEBHOOK_ERROR_CODE_MAX_LENGTH = 50
_WEBHOOK_ENVIRONMENT_MAX_LENGTH = 20


class PlaidWebhookRateThrottle(SimpleRateThrottle):
    """Rate limit the public webhook receiver per source IP (60/min).

    The rate is configured under the dedicated ``plaid_webhook`` scope in
    ``REST_FRAMEWORK.DEFAULT_THROTTLE_RATES`` and is applied only to this
    view via ``throttle_classes``, so unrelated APIs are never throttled.
    """

    scope = "plaid_webhook"

    def get_cache_key(self, request, view):
        return self.cache_format % {
            "scope": self.scope,
            "ident": self.get_ident(request),
        }


class _LazyPlaidWebhookGateway:
    """Build the configured gateway only after the JWT header is trusted.

    ``verify_plaid_webhook`` rejects a missing or malformed header before it
    asks for a key. Keeping gateway construction behind that key lookup makes
    malformed deliveries fail as verification errors even when Plaid is
    disabled or misconfigured, without touching settings secrets or the ORM.
    """

    def __init__(self):
        self._gateway = None

    def get_webhook_verification_key(self, key_id):
        if self._gateway is None:
            self._gateway = PlaidGateway.from_settings()
        return self._gateway.get_webhook_verification_key(key_id)


@dataclass(frozen=True)
class _WebhookPayload:
    webhook_type: str
    webhook_code: str
    item_id: str
    environment: str | None
    initial_update_complete: bool
    historical_update_complete: bool


def _is_bounded_nonempty_string(value, max_length):
    return isinstance(value, str) and bool(value) and len(value) <= max_length


def _parse_webhook_payload(raw_body):
    """Parse the exact verified bytes into a validated payload, or None.

    Runs only after verification. The raw bytes are decoded as UTF-8 and
    parsed with ``json.loads``; the result must be a JSON object whose
    ``webhook_type``, ``webhook_code``, and ``item_id`` are bounded nonempty
    strings (model max lengths) and whose ``initial_update_complete`` and
    ``historical_update_complete`` flags, when present, are actual booleans.
    Any deviation (including a deeply nested body that exhausts the parser
    stack) returns None and the endpoint quarantines the delivery.
    """
    try:
        data = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        return None
    if not isinstance(data, dict):
        return None
    webhook_type = data.get("webhook_type")
    webhook_code = data.get("webhook_code")
    item_id = data.get("item_id")
    if not _is_bounded_nonempty_string(webhook_type, _WEBHOOK_TYPE_MAX_LENGTH):
        return None
    if not _is_bounded_nonempty_string(webhook_code, _WEBHOOK_CODE_MAX_LENGTH):
        return None
    if not _is_bounded_nonempty_string(item_id, _WEBHOOK_ITEM_ID_MAX_LENGTH):
        return None
    # Plaid's official webhook body carries ``environment``; older Sandbox
    # fixture bodies legitimately omit it, so an absent value stays None and
    # is only required on a live Production deployment.
    environment = data.get("environment")
    if environment is not None and not _is_bounded_nonempty_string(
        environment, _WEBHOOK_ENVIRONMENT_MAX_LENGTH
    ):
        return None
    initial_update_complete = data.get("initial_update_complete", False)
    historical_update_complete = data.get("historical_update_complete", False)
    if not isinstance(initial_update_complete, bool):
        return None
    if not isinstance(historical_update_complete, bool):
        return None
    return _WebhookPayload(
        webhook_type=webhook_type,
        webhook_code=webhook_code,
        item_id=item_id,
        environment=environment,
        initial_update_complete=initial_update_complete,
        historical_update_complete=historical_update_complete,
    )


@dataclass(frozen=True)
class _QuarantineFields:
    webhook_type: str
    webhook_code: str
    item_id: str


def _quarantine_fields(raw_body):
    """Best-effort bounded field extraction for a verified unprocessable body.

    Runs only after verification and only when ``_parse_webhook_payload``
    returned None. Each of ``webhook_type``, ``webhook_code``, and
    ``item_id`` is kept only when it is a bounded nonempty string in the
    parsed JSON object; every missing or invalid value is replaced by the
    fixed bounded sentinel. Never returns the raw body, parsed extras, or
    the digest.
    """
    webhook_type = QUARANTINE_UNKNOWN_WEBHOOK_TYPE
    webhook_code = QUARANTINE_UNKNOWN_WEBHOOK_CODE
    item_id = QUARANTINE_UNKNOWN_ITEM_ID
    try:
        data = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        data = None
    if isinstance(data, dict):
        candidate = data.get("webhook_type")
        if _is_bounded_nonempty_string(candidate, _WEBHOOK_TYPE_MAX_LENGTH):
            webhook_type = candidate
        candidate = data.get("webhook_code")
        if _is_bounded_nonempty_string(candidate, _WEBHOOK_CODE_MAX_LENGTH):
            webhook_code = candidate
        candidate = data.get("item_id")
        if _is_bounded_nonempty_string(candidate, _WEBHOOK_ITEM_ID_MAX_LENGTH):
            item_id = candidate
    return _QuarantineFields(
        webhook_type=webhook_type,
        webhook_code=webhook_code,
        item_id=item_id,
    )


def _parse_item_error_code(raw_body):
    """Return the bounded ``error.error_code`` for ITEM+ERROR, or None.

    Runs only after verification and only for ``webhook_type`` ITEM plus
    ``webhook_code`` ERROR. The verified bytes are decoded and parsed; the
    ``error`` value must be a JSON object (never a bool, list, string, null,
    or other nesting) whose ``error_code`` is a bounded nonempty string.
    Any deviation returns None and the caller quarantines the delivery.
    Never returns provider messages, request ids, bodies, or digests.
    """
    try:
        data = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, RecursionError):
        return None
    if not isinstance(data, dict):
        return None
    error = data.get("error")
    if not isinstance(error, dict):
        return None
    error_code = error.get("error_code")
    if not _is_bounded_nonempty_string(error_code, _WEBHOOK_ERROR_CODE_MAX_LENGTH):
        return None
    return error_code


@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
@csrf_exempt
@throttle_classes([PlaidWebhookRateThrottle])
def webhook_transactions(request):
    """Verify and durably persist a Plaid transactions webhook.

    Public server-to-server receiver per ``docs/plaid.md`` section 8. The
    exact raw ``request.body`` bytes and the ``Plaid-Verification`` JWT are
    read first; the ES256 signature is verified through the injected-or-built
    gateway before any JSON parsing or ORM query, and an unverifiable
    delivery returns the fixed 400 and mutates nothing. Only after
    verification is the body parsed and validated. A verified but malformed
    or unprocessable delivery is stored as a minimized quarantine row (never
    the raw body, parsed extras, provider error detail, JWT, JWK, or digest)
    and answered with the fixed 200, so Plaid never retries poison forever; a
    re-delivered exact body is idempotent through the idempotency-key
    constraint and also answers 200 without evicting or mutating anything.
    Verified unsupported type/code and unmatched ``item_id`` deliveries
    return the fixed 200 and persist nothing. A supported matched event is
    persisted inside one atomic block (inbox row + ``sync_due`` + monotonic
    status advance) under the bounded inbox cap, and a recognized event that
    cannot fit inside the cap returns the fixed 503 with nothing mutated so
    Plaid can retry. Responses never reflect provider or body data, the raw
    body is never stored, and requests are rate limited per source IP.
    """
    raw_body = request.body
    verification_header = request.META.get("HTTP_PLAID_VERIFICATION")
    try:
        claims = verify_plaid_webhook(
            raw_body,
            verification_header,
            gateway=_LazyPlaidWebhookGateway(),
        )
    except PlaidWebhookVerificationError:
        return Response(
            {"detail": WEBHOOK_VERIFICATION_FAILED_DETAIL},
            status=status.HTTP_400_BAD_REQUEST,
        )
    payload = _parse_webhook_payload(raw_body)
    if payload is None:
        return _quarantine_response(raw_body, claims)
    # A verified delivery is matched only inside the live environment; a
    # foreign marker or, on a live Production deployment, a missing marker
    # fails closed with zero DB mutation. All connections are looked up
    # environment- and pilot-scoped.
    current_environment = active_environment()
    if current_environment is None:
        return Response(WEBHOOK_RECEIVED_RESPONSE)
    if payload.environment is not None and payload.environment != current_environment:
        return Response(WEBHOOK_RECEIVED_RESPONSE)
    if current_environment == ENV_PRODUCTION and payload.environment != ENV_PRODUCTION:
        return Response(WEBHOOK_RECEIVED_RESPONSE)
    if (
        payload.webhook_type == _WEBHOOK_TYPE_TRANSACTIONS
        and payload.webhook_code in _WEBHOOK_TRANSACTIONS_SUPPORTED_CODES
    ):
        connection = connection_for_webhook_item(payload.item_id)
        if connection is None:
            return Response(WEBHOOK_RECEIVED_RESPONSE)
        # Plaid can send the same body for every update after history loads.
        # Scope deduplication to the verified issuance time and exact body.
        delivery = f"transactions:{claims.iat}:{claims.idempotency_key}"
        delivery_key = hashlib.sha256(delivery.encode("ascii")).hexdigest()
        try:
            persist_verified_webhook(
                connection,
                replace(claims, idempotency_key=delivery_key),
                webhook_type=payload.webhook_type,
                webhook_code=payload.webhook_code,
                initial_update_complete=payload.initial_update_complete,
                historical_update_complete=payload.historical_update_complete,
            )
        except WebhookDuplicateEvent:
            logger.info(
                "Duplicate Plaid webhook ignored (type=%r code=%r).",
                payload.webhook_type,
                payload.webhook_code,
            )
        except WebhookInboxFull:
            return Response(
                {"detail": WEBHOOK_INBOX_FULL_DETAIL},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except PlaidConnection.DoesNotExist:
            return Response(WEBHOOK_RECEIVED_RESPONSE)
        return Response(WEBHOOK_RECEIVED_RESPONSE)
    if (
        payload.webhook_type == _WEBHOOK_TYPE_ITEM
        and payload.webhook_code in _WEBHOOK_ITEM_SUPPORTED_CODES
    ):
        error_code = None
        if payload.webhook_code == "ERROR":
            error_code = _parse_item_error_code(raw_body)
            if error_code is None:
                return _quarantine_response(raw_body, claims)
        connection = connection_for_webhook_item(payload.item_id)
        if connection is None:
            return Response(WEBHOOK_RECEIVED_RESPONSE)
        try:
            persist_verified_item_webhook(
                connection,
                claims,
                webhook_type=payload.webhook_type,
                webhook_code=payload.webhook_code,
                error_code=error_code,
            )
        except WebhookDuplicateEvent:
            logger.info(
                "Duplicate Plaid webhook ignored (type=%r code=%r).",
                payload.webhook_type,
                payload.webhook_code,
            )
        except WebhookInboxFull:
            return Response(
                {"detail": WEBHOOK_INBOX_FULL_DETAIL},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except PlaidConnection.DoesNotExist:
            return Response(WEBHOOK_RECEIVED_RESPONSE)
        return Response(WEBHOOK_RECEIVED_RESPONSE)
    logger.warning(
        "Ignoring unsupported Plaid webhook (type=%r code=%r).",
        payload.webhook_type,
        payload.webhook_code,
    )
    return Response(WEBHOOK_RECEIVED_RESPONSE)


def _quarantine_response(raw_body, claims):
    """Quarantine a verified unprocessable delivery and answer the fixed 200.

    Extracts only bounded type/code/item sentinels from the verified body,
    persists the minimized null-pair quarantine row through the service
    (which applies the same bounded cap; a row that cannot fit is safely
    dropped and the delivery is still acknowledged), translates a duplicate
    exact body to the same 200, and logs only the fixed redacted marker. The
    response and logs never carry the raw body, a digest, provider error
    detail, JWT, or JWK.
    """
    fields = _quarantine_fields(raw_body)
    try:
        quarantine_verified_webhook(
            claims,
            webhook_type=fields.webhook_type,
            webhook_code=fields.webhook_code,
            item_id=fields.item_id,
        )
    except WebhookDuplicateEvent:
        pass
    logger.warning(_QUARANTINE_MARKER)
    return Response(WEBHOOK_RECEIVED_RESPONSE)


PLAID_LINK_IN_PROGRESS_DETAIL = "A Plaid Link session is already in progress."


def _configured_redirect_uri_or_none():
    uri = getattr(settings, "PLAID_REDIRECT_URI", None)
    if isinstance(uri, str) and uri:
        return uri
    return None


def _link_origin_allowed(request, environment):
    redirect_uri = _configured_redirect_uri_or_none()
    if redirect_uri is None:
        return environment == ENV_SANDBOX
    return request_matches_redirect(request, redirect_uri)


def _webhook_url_from_redirect(redirect_uri):
    from urllib.parse import urlsplit, urlunsplit

    parts = urlsplit(redirect_uri)
    origin = urlunsplit((parts.scheme, parts.netloc, "", "", ""))
    return origin + reverse("plaid-webhook-transactions")


def _production_link_token(request):
    """Issue ONE Production Link token under the single-pilot policy.

    The configured redirect is the only callback and the webhook URL is
    derived from its exact origin plus the existing webhook path, never the
    request Host. The live request origin must match the configured origin.
    The owner row is locked so two tabs cannot mint concurrently while an
    unconsumed unexpired handle exists; the bounded network timeout caps how
    long that per-user database lock can be held (a deliberate ceiling for
    the single-pilot deployment, never a general-purpose lock).
    """
    redirect_uri = _configured_redirect_uri_or_none()
    webhook_url = _webhook_url_from_redirect(redirect_uri)
    digest = flow_digest(request, ENV_PRODUCTION)
    user_model = get_user_model()
    try:
        with transaction.atomic():
            user = user_model.objects.select_for_update().get(pk=request.user.pk)
            if has_open_exchange_handle(user, ENV_PRODUCTION):
                return Response(
                    {"detail": PLAID_LINK_IN_PROGRESS_DETAIL},
                    status=status.HTTP_409_CONFLICT,
                )
            if not production_pilot_link_allowed(user):
                return Response(
                    {"detail": PLAID_UNAVAILABLE_DETAIL},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            if PlaidConnection.objects.filter(
                user=user, environment=ENV_PRODUCTION
            ).exists():
                body = request.data
                if (
                    not isinstance(body, dict)
                    or set(body) != {"confirm_new_bank"}
                    or body["confirm_new_bank"] is not True
                ):
                    return Response(
                        {"detail": "Confirm this is a new bank before continuing."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
            gateway = PlaidGateway.from_settings()
            response = gateway.create_link_token(
                plaid_client_user_id(user),
                webhook_url,
                redirect_uri=redirect_uri,
            )
            exchange_handle = record_initial_link(
                user, ENV_PRODUCTION, digest, response
            )
    except PlaidGatewayError:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    except PlaidEnvironmentMismatch:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    return Response(
        {
            "link_token": response.link_token,
            "expiration": response.expiration,
            "exchange_handle": exchange_handle,
        }
    )


@never_cache
@api_view(["POST"])
@permission_classes([IsAuthenticated])
def link_token(request):
    """Authenticated initial Link token with the verified webhook URL.

    In Sandbox the exact absolute URL of the public
    ``plaid-webhook-transactions`` receiver is built server-side from this
    authenticated request (``request.build_absolute_uri(reverse(...))``) so
    the Link flow registers it with Plaid via ``webhook``. In the Production
    pilot the webhook URL is derived from the configured redirect's exact
    origin and the same path, never the request Host. Neither URL is ever
    accepted from the browser, added to a response, or logged; the response
    stays exactly ``{link_token, expiration, exchange_handle}``.
    """
    if not settings.PLAID_ENABLED:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    environment = active_environment()
    if environment is None or not _link_origin_allowed(request, environment):
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    if environment == ENV_PRODUCTION:
        return _production_link_token(request)

    if not environment_data_consistent(environment):
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    webhook_url = request.build_absolute_uri(reverse("plaid-webhook-transactions"))
    digest = flow_digest(request, ENV_SANDBOX)
    try:
        gateway = PlaidGateway.from_settings()
        response = gateway.create_link_token(
            plaid_client_user_id(request.user),
            webhook_url,
            redirect_uri=_configured_redirect_uri_or_none(),
        )
    except PlaidGatewayError:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    exchange_handle = record_initial_link(request.user, ENV_SANDBOX, digest, response)
    return Response(
        {
            "link_token": response.link_token,
            "expiration": response.expiration,
            "exchange_handle": exchange_handle,
        }
    )


@never_cache
@api_view(["POST"])
@permission_classes([IsAuthenticated])
def link_resume(request):
    """Return a pending Link to its original browser session exactly once."""
    environment = active_environment()
    if not settings.PLAID_ENABLED or not environment:
        return Response({"detail": PLAID_UNAVAILABLE_DETAIL}, status=503)
    return Response(finish_flow(request, environment))


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def link_cancel(request):
    """Allow Link exit to release a matching initial lease even after resume."""
    environment = active_environment()
    if not settings.PLAID_ENABLED or not environment:
        return Response({"detail": PLAID_UNAVAILABLE_DETAIL}, status=503)
    try:
        finish_flow(request, environment, cancel=True)
    except NotFound:
        pass
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def exchange(request):
    if not settings.PLAID_ENABLED:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    serializer = ExchangeRequestSerializer(
        data=request.data, context={"production": settings.PLAID_ENV == ENV_PRODUCTION}
    )
    if not serializer.is_valid():
        return Response(
            {"detail": EXCHANGE_INVALID_DETAIL},
            status=status.HTTP_400_BAD_REQUEST,
        )

    # Build and validate the configured gateway before claiming the handle so
    # an unsafe runtime environment fails closed without consuming the handle
    # or calling Plaid.
    try:
        gateway = PlaidGateway.from_settings()
    except PlaidGatewayError:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    environment = active_environment()
    if environment is None:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    # A Production exchange minted before foreign-environment rows appeared
    # must refuse with the fixed 503 before claiming the handle or doing any
    # provider work, so an already-mixed deployment never calls Plaid.
    if (
        environment == ENV_PRODUCTION
        and not production_exchange_allowed(request.user.pk)
    ) or (environment == ENV_SANDBOX and not environment_data_consistent(environment)):
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    handle = serializer.validated_data["exchange_handle"]
    public_token = serializer.validated_data["public_token"]
    try:
        if environment == ENV_PRODUCTION:
            result = exchange_for_pilot(
                request.user,
                handle,
                public_token,
                gateway,
                selected_id=serializer.validated_data.get("institution_id"),
                selected_name=serializer.validated_data.get("institution_name"),
            )
        else:
            if not claim_exchange_handle(request.user, handle, environment):
                raise PlaidExchangeInvalidError()
            exchanged = gateway.exchange_public_token(public_token)
            item = gateway.get_item(exchanged.access_token)
            token_package, key_id = settings.PLAID_TOKEN_RING.encrypt(
                exchanged.access_token.encode("utf-8")
            )
            result = persist_exchange_connection(
                request.user,
                exchanged.item_id,
                item.institution_name,
                token_package,
                key_id,
                environment,
            )
    except DuplicateBank:
        return Response(
            {"detail": "This bank already has a connection. Use Reconnect instead."},
            status=status.HTTP_409_CONFLICT,
        )
    except (PlaidExchangeInvalidError, PlaidExchangeDuplicateItem):
        return Response(
            {"detail": EXCHANGE_INVALID_DETAIL},
            status=status.HTTP_400_BAD_REQUEST,
        )
    except (
        PlaidGatewayError,
        PlaidPilotRefused,
        PlaidEnvironmentMismatch,
        PlaidExchangeProviderDataError,
    ):
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    connection = result.connection
    return Response(
        {
            "connection": {
                "id": connection.pk,
                "institution_name": connection.institution_name,
                "status": connection.status,
                "linked_accounts": [],
            }
        },
        status=(status.HTTP_201_CREATED if result.created else status.HTTP_200_OK),
    )


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def plaid_configuration(request):
    """Read-only safe Plaid configuration for the authenticated browser.

    Returns the environment, Link eligibility, Item cap and optional
    automatic sync indicator with no
    credentials, provider identifiers, user identifiers, or remaining-billing
    claims. ``environment`` is the configured sandbox/production name hint,
    ``can_connect`` is False for a non-pilot or otherwise ineligible user, and
    ``item_limit`` is the configured Production pilot cap only while the live
    validated Production gate is open (``null`` otherwise). The server
    enforces every rule on the actual Link and exchange routes even if a
    browser ignores this read-only hint, and the route performs no writes.
    """
    environment = getattr(settings, "PLAID_ENV", None)
    if environment not in (ENV_SANDBOX, ENV_PRODUCTION):
        environment = ENV_SANDBOX
    live_environment = active_environment()
    can_link_here = (
        settings.PLAID_ENABLED
        and live_environment == environment
        and _link_origin_allowed(request, environment)
    )
    can_connect = False
    if can_link_here:
        try:
            if environment == ENV_PRODUCTION:
                can_connect = production_pilot_link_allowed(
                    request.user
                ) and not has_open_exchange_handle(request.user, ENV_PRODUCTION)
            else:
                can_connect = environment_data_consistent(ENV_SANDBOX)
        except PlaidEnvironmentMismatch:
            can_connect = False
    item_limit = (
        settings.PLAID_PILOT_ITEM_LIMIT
        if environment == ENV_PRODUCTION and can_link_here
        else None
    )
    payload = {
        "environment": environment,
        "can_connect": can_connect,
        "item_limit": item_limit,
    }
    if (
        settings.PLAID_AUTO_SYNC_ENABLED
        and can_link_here
        and (
            environment == ENV_SANDBOX
            or request.user.pk == settings.PLAID_PILOT_USER_ID
        )
        and environment_data_consistent(environment)
    ):
        payload["auto_sync_enabled"] = True
    return Response(payload)


def _owned_connections(user):
    """Filter all list and detail routes before returning data or mutating a row."""
    environment = active_environment()
    if environment is None or (
        environment == ENV_PRODUCTION and user.pk != settings.PLAID_PILOT_USER_ID
    ):
        return PlaidConnection.objects.none()
    return PlaidConnection.objects.filter(user=user, environment=environment)


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def connection_list(request):
    """Owner-scoped read-only connection list.

    Returns only ``request.user``'s connections with their linked accounts in
    a bounded number of queries (one for connections, one for links, one for
    the linked accounts via ``prefetch_related``). This route never calls
    Plaid and never writes anything, per the Render Free single-process
    constraint: it only reports persisted state.
    """
    connections = _owned_connections(request.user).prefetch_related(
        "account_links__account"
    )
    serializer = ConnectionSerializer(connections, many=True)
    return Response(serializer.data)


@never_cache
@api_view(["POST"])
@permission_classes([IsAuthenticated])
def connection_link_token(request, pk):
    """Owner-scoped update-mode Link token for ONE connection.

    The lookup is scoped to ``request.user`` before anything is decrypted
    or called, so a missing id and a foreign id are the same
    indistinguishable 404 with zero decrypt and provider work. The
    disabled-integration 503 check mirrors the link-token, exchange, and
    sync routes and returns before any lookup, decrypt, or provider call.
    The stored access token is decrypted with the configured key ring; a
    missing, cleared, wrong-key, malformed, or undecryptable token fails
    closed with the fixed 503 and no provider call. Any owned connection
    that still has decryptable token material is allowed, including
    active/updating/error/revoked; a disconnected/cleared connection
    naturally fails fixed-safe because no token exists. The update-mode
    request reuses the stored token with the same Mohr client settings and
    no ``products`` or Transactions-days window. The response is exactly
    ``200 {link_token, expiration}`` with no exchange handle, and issuing
    the token preserves status, cursor, links, history, and user overrides.
    A tab nonce enables a separate encrypted, short-lived OAuth return.
    """
    if not settings.PLAID_ENABLED or active_environment() is None:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    connection = get_object_or_404(
        _owned_connections(request.user),
        pk=pk,
    )
    if not _link_origin_allowed(request, connection.environment):
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    digest = flow_digest(request, connection.environment)
    access_token = decrypt_connection_access_token(connection)
    if access_token is None:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    try:
        gateway = PlaidGateway.from_settings()
        response = gateway.create_update_link_token(
            plaid_client_user_id(request.user),
            access_token,
            redirect_uri=_configured_redirect_uri_or_none(),
        )
    except PlaidGatewayError:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    record_update_link(connection, digest, response)
    return Response(
        {
            "link_token": response.link_token,
            "expiration": response.expiration,
        }
    )


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def connection_update_complete(request, pk):
    """Owner-scoped authenticated completion of an update-mode repair.

    The authenticated owner finishes an update-mode Link repair for ONE
    connection after Plaid Link reported ``onSuccess``. The disabled-
    integration 503 check mirrors the link-token, exchange, sync, and
    update-link-token routes and returns before any lookup, decrypt, or
    provider work. The lookup is scoped to ``request.user`` before anything
    is decrypted or called, so a missing id and a foreign id are the same
    indistinguishable 404 with zero decrypt and provider work. The service
    decrypts the stored access token server-side (a missing, cleared,
    wrong-key, malformed, or undecryptable token fails closed with the fixed
    503 and zero mutation), verifies Item health through ``/item/get``
    (provider, transport, or malformed failures and a provider-reported Item
    error all fail closed with the fixed 503 and zero mutation, never
    exposing the provider error), and only after a healthy provider response
    re-reads the connection under a row lock and transitions the allowed
    repair states ``updating``/``error``/``revoked`` to ``active`` with
    ``sync_due=True`` and the owned error cleared. ``disconnected`` is
    terminal and fails fixed-safe even if a disconnect raced the provider
    call; an already-``active`` row is an idempotent race-safe success with
    ``sync_due=True``. Returns exactly ``200 {connection_id, status:
    "active", sync_pending: true}`` with no Item id, cursor, token, provider
    body, or institution metadata.
    """
    if not settings.PLAID_ENABLED:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    connection = get_object_or_404(
        _owned_connections(request.user),
        pk=pk,
    )
    result = complete_connection_update(connection)
    if result.blocked:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    return Response(
        {
            "connection_id": result.connection_id,
            "status": "active",
            "sync_pending": True,
        }
    )


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def connection_disconnect(request, pk):
    """Owner-scoped local-first disconnect for ONE connection.

    The lookup is scoped to ``request.user`` so a missing id and a foreign
    id are the same indistinguishable 404 with no mutation. The service
    moves the ciphertext verbatim into the removal outbox, nulls the token
    columns, marks the connection ``disconnected``, and archives the linked
    Mohr accounts while preserving cursors, status history inputs,
    transactions, and link rows; the best-effort remote ``/item/remove``
    never changes the response. Returns exactly
    ``200 {connection_id, status: "disconnected"}`` with no token, key id,
    item id, cursor, or provider detail. A remote Plaid failure still
    returns 200 because the user is locally disconnected.
    """
    connection = get_object_or_404(
        _owned_connections(request.user),
        pk=pk,
    )
    result = disconnect_connection(connection)
    return Response({"connection_id": result.connection_id, "status": result.status})


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def connection_sync(request, pk):
    """Owner-scoped manual sync trigger for ONE connection.

    The lookup is scoped to ``request.user`` so a missing id and a foreign
    id are the same indistinguishable 404 and nothing is ever fetched,
    written, or called first. The disabled-integration 503 check mirrors the
    link-token and exchange routes and returns before any provider call or
    write. The run result maps to the frozen boundary: ``200`` with the
    frozen field set only once the opening-balance anchor is set (the
    provider reported ``HISTORICAL_UPDATE_COMPLETE`` on the drained final
    page), ``202 {connection_id, status: "processing"}`` while the requested
    history window is still incomplete, and a fixed ``503`` with the
    established detail for every blocked run. A blocked run is never
    reported as a successful sync: ``SyncRunResult`` carries only booleans
    and counts (never the blocking reason), so the smallest consistent
    mapping is one fixed 503 for all blocked conditions rather than
    inspecting ``last_sync_error`` text or status in the view; the redacted
    reason stays on the connection row for the repair path. No provider
    payload, token, cursor, or provider identifier is ever returned.
    """
    if not settings.PLAID_ENABLED:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    connection = get_object_or_404(
        _owned_connections(request.user),
        pk=pk,
    )
    result = perform_sync(connection)
    if result.blocked and not result.busy:
        return Response(
            {"detail": PLAID_UNAVAILABLE_DETAIL},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    if result.history_complete:
        connection.refresh_from_db()
        return Response(
            {
                "connection_id": connection.pk,
                "status": connection.status,
                "added": result.added,
                "modified": result.modified,
                "removed": result.removed,
            }
        )
    return Response(
        {"connection_id": connection.pk, "status": "processing"},
        status=status.HTTP_202_ACCEPTED,
    )
