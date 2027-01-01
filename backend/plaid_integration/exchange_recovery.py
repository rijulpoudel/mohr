"""Durable, owner-bound recovery of a single Production token exchange."""

import json
import unicodedata

from django.conf import settings
from django.db import DatabaseError, transaction

from config.pilot import is_pilot_owner, pilot_configured
from plaid_integration.gateway import PlaidExchangeInvalidError, PlaidGateway
from plaid_integration.models import (
    PlaidConnection,
    PlaidConnectionStatus,
    PlaidExchangeRecovery,
)
from plaid_integration.services import (
    ENV_PRODUCTION,
    EXCHANGE_ITEM_ID_MAX_LENGTH,
    UNKNOWN_INSTITUTION,
    PlaidExchangeDuplicateItem,
    PlaidPilotRefused,
    active_environment,
    claim_exchange_handle,
    decrypt_connection_access_token,
    environment_data_consistent,
    lock_production_owner_or_refuse,
    persist_exchange_connection,
)
from plaid_integration.token_encryption import TokenCryptoError


class DuplicateBank(Exception):
    """Link selected a known institution. No token exchange took place."""


def _name_key(name):
    return " ".join(unicodedata.normalize("NFKC", name or "").casefold().split())


def _already_linked(banks, institution_id, name):
    key = _name_key(name)
    return any(
        (institution_id and row.institution_id == institution_id)
        or (key and key == _name_key(row.institution_name))
        for row in banks
    )


def _duplicate_selection(owner, gateway, selected_id, selected_name):
    # Neither a tab's last configuration response nor the browser's metadata
    # authorizes a new Item. Recheck capacity under the owner lock and keep
    # disconnected rows in the count. Repairs use the separate update route.
    rows = PlaidConnection.objects.filter(environment=ENV_PRODUCTION)
    if rows.count() >= settings.PLAID_PILOT_ITEM_LIMIT:
        raise PlaidPilotRefused()
    banks = list(rows.filter(user=owner).select_for_update())
    if not banks:
        return False
    if not selected_id or not selected_name:
        raise PlaidExchangeInvalidError()
    if _already_linked(banks, selected_id, selected_name):
        return True

    # The original pilot stored only a name. Resolve its ID once, only when
    # the owner actually tries another bank. Never contact a removed Item.
    for bank in banks:
        if bank.institution_id:
            continue
        if bank.status in (
            PlaidConnectionStatus.DISCONNECTED,
            PlaidConnectionStatus.REVOKED,
        ):
            if bank.institution_name == UNKNOWN_INSTITUTION:
                raise PlaidPilotRefused()
            continue
        token = decrypt_connection_access_token(bank)
        if not token:
            raise PlaidPilotRefused()
        item = gateway.get_item(token)
        if not item.institution_id:
            raise PlaidPilotRefused()
        bank.institution_id = item.institution_id
        bank.save(update_fields=["institution_id"])
        if bank.institution_id == selected_id:
            return True
    return False


@transaction.atomic
def _reserve(user, raw_handle, gateway, selected_id, selected_name):
    # The same owner lock serializes initial Link. There is no gap between
    # claiming the short-lived handle and reserving the durable pilot slot.
    owner = lock_production_owner_or_refuse(user)
    if PlaidExchangeRecovery.objects.exists():
        raise PlaidPilotRefused()
    if not claim_exchange_handle(owner, raw_handle, ENV_PRODUCTION):
        raise PlaidExchangeInvalidError()
    if (
        settings.MOHR_PRIVATE_PILOT or settings.PLAID_PILOT_ITEM_LIMIT > 1
    ) and _duplicate_selection(owner, gateway, selected_id, selected_name):
        # Commit consumption of this handle so a second attempt can begin.
        return None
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
def _receive(pending, gateway, public_token, selected_id):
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
            "selected_institution": selected_id,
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


def _finish(pending, gateway, item_id, access_token, selected_id):
    _check_target(pending, item_id)
    item = gateway.get_item(access_token)
    if item.has_error or (selected_id and selected_id != item.institution_id):
        raise PlaidPilotRefused()
    package, key_id = settings.PLAID_TOKEN_RING.encrypt(access_token.encode())
    with transaction.atomic():
        owner = lock_production_owner_or_refuse(pending.user)
        row = _locked_reservation(pending)
        # A disconnect that raced the provider lookup takes precedence.
        _check_target(pending, item_id, lock=True)
        # Only the provider establishes identity. A conflicting response
        # cannot replace a live connection, even during operator recovery.
        others = PlaidConnection.objects.filter(
            user=owner, environment=ENV_PRODUCTION
        ).exclude(item_id=item_id)
        if _already_linked(others, item.institution_id, item.institution_name):
            raise PlaidPilotRefused()
        result = persist_exchange_connection(
            owner,
            item_id,
            item.institution_name,
            package,
            key_id,
            ENV_PRODUCTION,
            institution_id=item.institution_id,
        )
        row.delete()
        return result


def exchange_for_pilot(
    user, raw_handle, public_token, gateway, *, selected_id=None, selected_name=None
):
    """An uncertain outcome stays reserved even if no token was returned."""
    try:
        pending = _reserve(user, raw_handle, gateway, selected_id, selected_name)
        if pending is None:
            raise DuplicateBank()
        try:
            exchanged = _receive(pending, gateway, public_token, selected_id)
        except PlaidExchangeInvalidError:
            # A definitive provider rejection is safe to release.
            pending.delete()
            raise
        return _finish(
            pending, gateway, exchanged.item_id, exchanged.access_token, selected_id
        )
    except (DatabaseError, TokenCryptoError):
        raise PlaidPilotRefused() from None


def _decode_exchange(pending):
    if not pending.payload_encrypted or not pending.encryption_key_id:
        raise PlaidPilotRefused()
    try:
        payload = json.loads(
            settings.PLAID_TOKEN_RING.decrypt(
                pending.payload_encrypted, pending.encryption_key_id
            ).plaintext
        )
        if (
            type(payload["reservation"]) is not int
            or payload["reservation"] != pending.pk
            or type(payload["owner"]) is not int
            or payload["owner"] != pending.user_id
            or payload["environment"] != pending.environment
        ):
            raise PlaidPilotRefused()
        item_id, access_token = payload["item_id"], payload["access_token"]
        selected_id = payload.get("selected_institution")
        if (
            not isinstance(item_id, str)
            or not item_id.strip()
            or len(item_id) > EXCHANGE_ITEM_ID_MAX_LENGTH
            or not isinstance(access_token, str)
            or not access_token.strip()
            or (
                selected_id is not None
                and (
                    not isinstance(selected_id, str)
                    or not selected_id.strip()
                    or not selected_id.isprintable()
                    or len(selected_id) > 100
                )
            )
        ):
            raise PlaidPilotRefused()
        return item_id, access_token, selected_id
    except (ValueError, TypeError, KeyError, TokenCryptoError):
        raise PlaidPilotRefused() from None


def pending_exchange_safe_for_startup():
    """Validate a private reservation locally. Never resume or clear it on boot."""
    if not pilot_configured() or active_environment() != ENV_PRODUCTION:
        return False
    pending = (
        PlaidExchangeRecovery.objects.select_related("user")
        .filter(environment=ENV_PRODUCTION)
        .first()
    )
    if not pending or not is_pilot_owner(pending.user):
        return False
    # A timeout before token receipt leaves only the owner-bound reservation.
    if pending.payload_encrypted is None and pending.encryption_key_id is None:
        return True
    try:
        item_id, _, _ = _decode_exchange(pending)
        _check_target(pending, item_id)
    except (PlaidPilotRefused, PlaidExchangeDuplicateItem):
        return False
    return True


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
    item_id, access_token, selected_id = _decode_exchange(pending)
    return _finish(
        pending, PlaidGateway.from_settings(), item_id, access_token, selected_id
    )
