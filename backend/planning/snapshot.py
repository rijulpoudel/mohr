"""Posted balances and outstanding debits for one owner's payday review."""

from datetime import timedelta

from django.db.models import Q
from django.utils import timezone

from accounts.selectors import owned_accounts_with_balances
from plaid_integration.models import (
    PlaidAccountLink,
    PlaidConnectionStatus,
    TransactionsUpdateStatus,
)
from transactions.models import TransactionType
from transactions.selectors import visible_transactions

# Keep the same boundary as the bank status shown in Connections.
MAX_SYNC_AGE = timedelta(hours=24)


def _sync_state(account, link, now):
    if link is None:
        return "manual", None
    connection = link.connection
    if connection.user_id != account.user_id:
        return "stale", None
    synced = connection.last_synced_at
    timestamp = synced.isoformat().replace("+00:00", "Z") if synced else None
    if account.sync_pending:
        return "importing", timestamp
    if (
        connection.status != PlaidConnectionStatus.ACTIVE
        or connection.last_sync_error
        or synced is None
        or not timedelta(0) <= now - synced <= MAX_SYNC_AGE
    ):
        return "stale", timestamp
    if (
        connection.sync_due
        or connection.transactions_update_status
        != TransactionsUpdateStatus.HISTORICAL_UPDATE_COMPLETE
    ):
        return "importing", timestamp
    return "current", timestamp


def account_snapshot(user):
    links = (
        PlaidAccountLink.objects.filter(user=user, account__user=user)
        .select_related("connection")
        .only(
            "account_id",
            "connection__user_id",
            "connection__status",
            "connection__last_synced_at",
            "connection__last_sync_error",
            "connection__sync_due",
            "connection__transactions_update_status",
        )
    )
    by_account = {link.account_id: link for link in links}
    now = timezone.now()
    accounts = []
    for account in owned_accounts_with_balances(user):
        status, timestamp = _sync_state(account, by_account.get(account.pk), now)
        accounts.append(
            {
                "id": account.pk,
                "name": account.name,
                "account_type": account.account_type,
                "current_balance": format(account.current_balance, ".2f"),
                "is_archived": account.is_archived,
                "sync_status": status,
                "last_synced_at": timestamp,
            }
        )

    # A pending card payment still uses cash, even if marked as a transfer.
    # Posted rows already moved the balance. Do not reserve them again.
    debits = (
        visible_transactions(user)
        .filter(
            Q(is_pending=True) | Q(is_planned=True),
            Q(connection__isnull=True) | Q(connection__user=user),
            account__user=user,
            category__user=user,
            transaction_type=TransactionType.EXPENSE,
        )
        .only("account_id", "amount", "date", "note", "provider_name", "is_pending")
        .order_by("date", "id")
    )
    expenses = [
        {
            "id": row.pk,
            "account": row.account_id,
            "amount": format(row.amount, ".2f"),
            "date": row.date.isoformat(),
            "note": row.note or row.provider_name,
            "status": "pending" if row.is_pending else "planned",
        }
        for row in debits
    ]
    return {"accounts": accounts, "expenses": expenses}
