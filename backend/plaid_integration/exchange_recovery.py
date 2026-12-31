"""Durable, owner-bound recovery of a single Production token exchange."""

import json

from django.conf import settings
from django.db import DatabaseError, transaction

from plaid_integration.gateway import PlaidExchangeInvalidError, PlaidGateway
from plaid_integration.models import (
    PlaidConnection,
    PlaidConnectionStatus,
    PlaidExchangeRecovery,
)
from plaid_integration.services import (
    ENV_PRODUCTION,
    PlaidExchangeDuplicateItem,
    PlaidPilotRefused,
    active_environment,
    claim_exchange_handle,
    environment_data_consistent,
    lock_production_owner_or_refuse,
    persist_exchange_connection,
)
from plaid_integration.token_encryption import TokenCryptoError


@transaction.atomic
def _reserve(user, raw_handle):
    # The same owner lock serializes initial Link. There is no gap between
    # claiming the short-lived handle and reserving the durable pilot slot.
    owner = lock_production_owner_or_refuse(user)
    if PlaidExchangeRecovery.objects.exists():
        raise PlaidPilotRefused()
    if not claim_exchange_handle(owner, raw_handle, ENV_PRODUCTION):
        raise PlaidExchangeInvalidError()
    return PlaidExchangeRecovery.objects.create(user=owner)


def _locked_reservation(pending):
    row = (
        PlaidExchangeRecovery.objects.select_for_update()
        .filter(pk=pending.pk, user_id=pending.user_id, environment=ENV_PRODUCTION)
        .first()
    )
    if row is None:
        raise PlaidPilotRefused()
    return row


@transaction.atomic
def _receive(pending, gateway, public_token):
    # Prevent manual reconciliation from clearing this reservation while
    # the bounded exchange is in flight. Commit before the next provider call.
    row = _locked_reservation(pending)
    exchanged = gateway.exchange_public_token(public_token)
    payload = json.dumps(
        {
            "reservation": row.pk,
            "owner": row.user_id,
            "environment": row.environment,
            "item_id": exchanged.item_id,
            "access_token": exchanged.access_token,
        }
    ).encode()
    row.payload_encrypted, row.encryption_key_id = settings.PLAID_TOKEN_RING.encrypt(
        payload
    )
    row.save(update_fields=["payload_encrypted", "encryption_key_id"])
    return exchanged


def _check_target(pending, item_id, *, lock=False):
    matches = PlaidConnection.objects.filter(item_id=item_id)
    if lock:
        matches = matches.select_for_update()
    connection = matches.only("user_id", "environment", "status").first()
    if not connection:
        return
    if (
        connection.user_id != pending.user_id
        or connection.environment != ENV_PRODUCTION
    ):
        raise PlaidExchangeDuplicateItem()
    if connection.status == PlaidConnectionStatus.DISCONNECTED:
        raise PlaidPilotRefused()


def _finish(pending, gateway, item_id, access_token):
    _check_target(pending, item_id)
    item = gateway.get_item(access_token)
    if item.has_error:
        raise PlaidPilotRefused()
    package, key_id = settings.PLAID_TOKEN_RING.encrypt(access_token.encode())
    with transaction.atomic():
        owner = lock_production_owner_or_refuse(pending.user)
        row = _locked_reservation(pending)
        # A disconnect that raced the provider lookup takes precedence.
        _check_target(pending, item_id, lock=True)
        result = persist_exchange_connection(
            owner, item_id, item.institution_name, package, key_id, ENV_PRODUCTION
        )
        row.delete()
        return result


def exchange_for_pilot(user, raw_handle, public_token, gateway):
    """An uncertain outcome stays reserved even if no token was returned."""
    try:
        pending = _reserve(user, raw_handle)
        try:
            exchanged = _receive(pending, gateway, public_token)
        except PlaidExchangeInvalidError:
            # A definitive provider rejection is safe to release.
            pending.delete()
            raise
        return _finish(pending, gateway, exchanged.item_id, exchanged.access_token)
    except (DatabaseError, TokenCryptoError):
        raise PlaidPilotRefused() from None


def recover_exchange(*, confirm_reconciled=False):
    """Only the operator may retry the lookup or acknowledge external resolution."""
    if active_environment() != ENV_PRODUCTION or not environment_data_consistent(
        ENV_PRODUCTION
    ):
        raise PlaidPilotRefused()
    pending = (
        PlaidExchangeRecovery.objects.select_related("user")
        .filter(
            user_id=settings.PLAID_PILOT_USER_ID,
            user__is_active=True,
            environment=ENV_PRODUCTION,
        )
        .first()
    )
    if not pending:
        raise PlaidPilotRefused()
    if confirm_reconciled:
        with transaction.atomic():
            row = _locked_reservation(pending)
            if row.payload_encrypted != pending.payload_encrypted:
                raise PlaidPilotRefused()
            row.delete()
        return
    if not pending.payload_encrypted:
        raise PlaidPilotRefused()
    try:
        payload = json.loads(
            settings.PLAID_TOKEN_RING.decrypt(
                pending.payload_encrypted, pending.encryption_key_id
            ).plaintext
        )
        if (
            payload["reservation"] != pending.pk
            or payload["owner"] != pending.user_id
            or payload["environment"] != pending.environment
        ):
            raise PlaidPilotRefused()
        item_id, access_token = payload["item_id"], payload["access_token"]
    except (ValueError, TypeError, KeyError, TokenCryptoError):
        raise PlaidPilotRefused() from None
    return _finish(pending, PlaidGateway.from_settings(), item_id, access_token)
