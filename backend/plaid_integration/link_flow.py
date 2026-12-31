"""Keep Link tokens encrypted on the server across a same-tab OAuth redirect."""

from uuid import UUID

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from django.utils.crypto import salted_hmac
from rest_framework.exceptions import NotFound, ValidationError

from plaid_integration.models import (
    PlaidConnection,
    PlaidConnectionStatus,
    PlaidExchangeHandle,
    PlaidLinkContinuation,
)
from plaid_integration.redirect import request_matches_redirect
from plaid_integration.services import (
    ENV_PRODUCTION,
    EXCHANGE_HANDLE_LIFETIME,
    environment_data_consistent,
    exchange_handle_digest,
    issue_exchange_handle,
    new_exchange_handle,
)
from plaid_integration.token_encryption import TokenCryptoError

_INVALID_FLOW = {"detail": "Invalid Link session."}


def flow_digest(request, environment, *, required=False):
    """The browser stores only a random tab nonce, useless outside this session."""
    raw = request.headers.get("X-Mohr-Plaid-Flow")
    if raw is None and not required:
        return None
    try:
        nonce = UUID(raw or "")
    except ValueError:
        raise ValidationError(_INVALID_FLOW) from None
    if raw != str(nonce) or nonce.version != 4:
        raise ValidationError(_INVALID_FLOW)
    redirect_uri = settings.PLAID_REDIRECT_URI
    session_key = request.session.session_key
    if (
        not redirect_uri
        or not session_key
        or not request_matches_redirect(request, redirect_uri)
    ):
        return None
    digest = salted_hmac(
        "mohr.plaid.link-flow",
        f"{session_key}:{request.user.pk}:{environment}:{redirect_uri}:{nonce}",
        algorithm="sha256",
    ).hexdigest()
    if not required and PlaidLinkContinuation.objects.filter(digest=digest).exists():
        raise ValidationError(_INVALID_FLOW)
    return digest


def _remember(digest, response, *, handle=None, connection=None):
    package, key_id = settings.PLAID_TOKEN_RING.encrypt(response.link_token.encode())
    expires_at = (
        handle.expires_at
        if handle
        else min(timezone.now() + EXCHANGE_HANDLE_LIFETIME, response.expiration)
    )
    _, created = PlaidLinkContinuation.objects.get_or_create(
        digest=digest,
        defaults={
            "link_token_encrypted": package,
            "encryption_key_id": key_id,
            "handle": handle,
            "connection": connection,
            "provider_expiration": response.expiration,
            "expires_at": expires_at,
        },
    )
    if not created:
        raise ValidationError(_INVALID_FLOW)


@transaction.atomic
def record_initial_link(user, environment, digest, response):
    raw_handle = issue_exchange_handle(user, response.expiration, environment)
    if digest:
        handle = PlaidExchangeHandle.objects.get(
            user=user,
            environment=environment,
            digest=exchange_handle_digest(raw_handle),
        )
        _remember(digest, response, handle=handle)
    return raw_handle


def record_update_link(connection, digest, response):
    if digest:
        _remember(digest, response, connection=connection)


@transaction.atomic
def finish_flow(request, environment, *, cancel=False):
    """Lock the same target first as exchange, update completion and disconnect."""
    digest = flow_digest(request, environment, required=True)
    if not digest or (
        environment == ENV_PRODUCTION
        and request.user.pk != settings.PLAID_PILOT_USER_ID
    ):
        raise NotFound()
    now = timezone.now()
    pending = PlaidLinkContinuation.objects.filter(digest=digest, expires_at__gt=now)
    target = pending.values("handle_id", "connection_id").first()
    if not target:
        raise NotFound()
    handle = None
    if target["handle_id"]:
        handle = (
            PlaidExchangeHandle.objects.select_for_update()
            .filter(
                pk=target["handle_id"],
                user=request.user,
                environment=environment,
                consumed_at__isnull=True,
                expires_at__gt=now,
            )
            .first()
        )
        if not handle:
            raise NotFound()
    elif (
        not PlaidConnection.objects.select_for_update()
        .filter(
            pk=target["connection_id"],
            user=request.user,
            environment=environment,
            access_token_encrypted__isnull=False,
        )
        .exclude(status=PlaidConnectionStatus.DISCONNECTED)
        .exists()
    ):
        raise NotFound()
    row = pending.select_for_update().filter(**target).first()
    if not row or row.expires_at <= timezone.now():
        raise NotFound()
    if cancel:
        if handle:
            handle.consumed_at = timezone.now()
            handle.save(update_fields=["consumed_at"])
        row.delete()
        return

    if not row.link_token_encrypted or not environment_data_consistent(environment):
        raise NotFound()
    try:
        link_token = settings.PLAID_TOKEN_RING.decrypt(
            row.link_token_encrypted, row.encryption_key_id
        ).plaintext.decode()
    except (TokenCryptoError, UnicodeDecodeError):
        raise NotFound() from None

    raw_handle = None
    if handle:
        # The pre-redirect handle is gone. Replace its digest under lock,
        # preserving the original expiry and the ability to cancel on exit.
        raw_handle, handle.digest = new_exchange_handle()
        handle.save(update_fields=["digest"])
        row.link_token_encrypted = row.encryption_key_id = None
        row.save(update_fields=["link_token_encrypted", "encryption_key_id"])
    else:
        row.delete()
    return {
        "environment": environment,
        "connection_id": target["connection_id"],
        "link_token": link_token,
        "expiration": row.provider_expiration,
        "exchange_handle": raw_handle,
    }
