"""Claim and synchronize a bounded batch of eligible bank connections."""

from dataclasses import dataclass
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone

from config.pilot import is_pilot_owner, pilot_configured
from plaid_integration.models import (
    PlaidConnection,
    PlaidConnectionStatus,
    PlaidEnvironment,
    TransactionsUpdateStatus,
)
from plaid_integration.services import (
    active_environment,
    environment_data_consistent,
    perform_sync,
)
from plaid_integration.token_encryption import TokenKeyRing

CHECK_INTERVAL = timedelta(minutes=5)
CLAIM_TIMEOUT = timedelta(minutes=15)
FALLBACK_INTERVAL = timedelta(hours=6)
MAX_FAILURES = 8  # At this point exponential backoff reaches the fallback interval.
DEFAULT_BATCH_SIZE = 5
MAX_BATCH_SIZE = 25


class AutoSyncUnavailable(Exception):
    """Automatic sync is off or unsafe in this deployment."""


@dataclass
class SyncCounts:
    synced: int = 0
    busy: int = 0
    failed: int = 0


def _eligible(cutoff):
    if (
        not settings.PLAID_AUTO_SYNC_ENABLED
        or not settings.PLAID_ENABLED
        or not all(
            isinstance(value, str) and value.strip()
            for value in (settings.PLAID_CLIENT_ID, settings.PLAID_SECRET)
        )
        or not isinstance(settings.PLAID_TOKEN_RING, TokenKeyRing)
    ):
        raise AutoSyncUnavailable
    environment = active_environment()
    if not environment or not environment_data_consistent(environment):
        raise AutoSyncUnavailable

    rows = PlaidConnection.objects.filter(
        Q(auto_sync_after__isnull=True) | Q(auto_sync_after__lte=cutoff),
        Q(sync_due=True)
        | Q(last_synced_at__isnull=True)
        | Q(last_synced_at__lte=cutoff - FALLBACK_INTERVAL)
        | Q(status=PlaidConnectionStatus.ERROR)
        | Q(auto_sync_failures__gt=0)
        | ~Q(
            transactions_update_status=TransactionsUpdateStatus.HISTORICAL_UPDATE_COMPLETE
        ),
        environment=environment,
        user__is_active=True,
        status__in=(PlaidConnectionStatus.ACTIVE, PlaidConnectionStatus.ERROR),
    )
    if environment == PlaidEnvironment.PRODUCTION:
        if not pilot_configured():
            raise AutoSyncUnavailable
        owner = get_user_model().objects.filter(pk=settings.PLAID_PILOT_USER_ID).first()
        if not is_pilot_owner(owner):
            raise AutoSyncUnavailable
        rows = rows.filter(user_id=owner.pk)
    elif settings.MOHR_PRIVATE_PILOT:
        raise AutoSyncUnavailable
    # A small batch must eventually get past a perpetually incomplete first Item.
    return rows.order_by(F("auto_sync_after").asc(nulls_first=True), "pk")


def count_due(batch_size):
    return _eligible(timezone.now())[:batch_size].count()


@transaction.atomic
def _claim(cutoff):
    # Commit the lease before calling Plaid. perform_sync also guards against
    # manual refreshes and a worker still running after its lease expires.
    bank = (
        _eligible(cutoff)
        .select_for_update(skip_locked=True, of=("self",))
        .only("pk", "auto_sync_after", "auto_sync_failures")
        .first()
    )
    if bank is not None:
        bank.auto_sync_after = timezone.now() + CLAIM_TIMEOUT
        bank.save(update_fields=["auto_sync_after"])
    return bank


def sync_due(batch_size):
    # A fixed cutoff prevents a long batch from retrying an Item twice.
    cutoff = timezone.now()
    counts = SyncCounts()
    for _ in range(batch_size):
        bank = _claim(cutoff)
        if bank is None:
            break
        try:
            result = perform_sync(bank)
        except Exception:
            # Never print provider exceptions or let one Item stop the batch.
            result = None

        failures = bank.auto_sync_failures or 0
        delay = CHECK_INTERVAL
        if result and not result.blocked:
            counts.synced += 1
            failures = 0
        elif result and getattr(result, "busy", False):
            counts.busy += 1
        else:
            counts.failed += 1
            failures = min(failures + 1, MAX_FAILURES)
            delay = min(CHECK_INTERVAL * 2 ** (failures - 1), FALLBACK_INTERVAL)

        # A stale finisher must not release a newer worker's claim or touch
        # the cursor or a notification that arrived during the provider call.
        PlaidConnection.objects.filter(
            pk=bank.pk, auto_sync_after=bank.auto_sync_after
        ).update(auto_sync_after=timezone.now() + delay, auto_sync_failures=failures)
    return counts
