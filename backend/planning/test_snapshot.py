from datetime import date, timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone

from accounts.models import Account
from categories.models import Category
from plaid_integration.models import (
    PlaidAccountLink,
    PlaidConnection,
    TransactionsUpdateStatus,
)
from planning.snapshot import account_snapshot
from transactions.models import Transaction


class AccountSnapshotTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user("owner@example.com")
        cls.other = get_user_model().objects.create_user("other@example.com")
        cls.checking = Account.objects.create(
            user=cls.owner,
            name="Checking",
            account_type="checking",
            opening_balance="200.00",
        )
        cls.category = Category.objects.create(
            user=cls.owner, name="Food", category_type="expense"
        )
        cls.now = timezone.now().replace(microsecond=0)

    def entry(self, **changes):
        values = dict(
            user=self.owner,
            account=self.checking,
            category=self.category,
            amount="5.05",
            transaction_type="expense",
            date=date(2026, 12, 4),
        )
        if "connection" in changes:
            values.update(
                source="plaid", plaid_transaction_id=changes["note"] or "hold"
            )
        return Transaction.objects.create(**{**values, **changes})

    def link(self, **changes):
        connection = PlaidConnection.objects.create(
            user=self.owner,
            item_id="item",
            institution_name="Example",
            transactions_update_status=TransactionsUpdateStatus.HISTORICAL_UPDATE_COMPLETE,
            last_synced_at=self.now,
        )
        values = dict(
            user=self.owner,
            account=self.checking,
            connection=connection,
            plaid_account_id="linked",
            anchor_applied_at=self.now,
        )
        return PlaidAccountLink.objects.create(**{**values, **changes})

    def test_only_unposted_debits_reserved_and_posted_transfers_move_balance(self):
        income = Category.objects.create(
            user=self.owner, name="Pay", category_type="income"
        )
        self.entry(transaction_type="income", category=income, amount="100.00")
        self.entry(is_transfer=True)
        self.entry(is_planned=True, transaction_type="income", category=income)
        plan = self.entry(is_planned=True, is_transfer=True, note="Card payment")

        self.assertEqual(
            account_snapshot(self.owner),
            {
                "accounts": [
                    {
                        "id": self.checking.id,
                        "name": "Checking",
                        "account_type": "checking",
                        "current_balance": "294.95",
                        "is_archived": False,
                        "sync_status": "manual",
                        "last_synced_at": None,
                    }
                ],
                "expenses": [
                    {
                        "id": plan.id,
                        "account": self.checking.id,
                        "date": "2026-12-04",
                        "amount": "5.05",
                        "note": "Card payment",
                        "status": "planned",
                    }
                ],
            },
        )
        plan.is_planned = False
        plan.save()
        data = account_snapshot(self.owner)
        self.assertEqual(data["expenses"], [])
        self.assertEqual(data["accounts"][0]["current_balance"], "289.90")

    def test_pending_debit_but_no_removed_or_replaced_payment(self):
        bank = self.link().connection
        self.entry(
            connection=bank,
            note="Unconfirmed credit",
            transaction_type="income",
            category=Category.objects.create(
                user=self.owner, name="Interest", category_type="income"
            ),
            is_pending=True,
        )
        posted = self.entry(connection=bank, note="posted")
        self.entry(
            connection=bank, note="removed", is_pending=True, is_provider_removed=True
        )
        self.entry(
            connection=bank,
            note="old hold",
            is_pending=True,
            is_superseded=True,
            superseded_by=posted,
        )
        hold = self.entry(
            connection=bank, note="", is_pending=True, provider_name="Corner store"
        )
        data = account_snapshot(self.owner)
        self.assertEqual(data["accounts"][0]["current_balance"], "194.95")
        self.assertEqual(
            data["expenses"],
            [
                {
                    "id": hold.id,
                    "account": self.checking.id,
                    "date": "2026-12-04",
                    "amount": "5.05",
                    "note": "Corner store",
                    "status": "pending",
                }
            ],
        )

    def test_missing_anchor_blocks_balance_until_import(self):
        link = self.link(anchor_applied_at=None)
        self.entry(connection=link.connection, note="import")
        row = account_snapshot(self.owner)["accounts"][0]
        self.assertEqual(row["sync_status"], "importing")
        self.assertEqual(row["current_balance"], "0.00")

    def test_bank_health_requires_a_recent_completed_sync(self):
        connection = self.link().connection
        day_ago = self.now - timedelta(days=1)
        for changes, expected in [
            ({"last_synced_at": day_ago}, "current"),
            ({"last_synced_at": day_ago - timedelta(seconds=1)}, "stale"),
            ({"last_synced_at": self.now + timedelta(hours=1)}, "stale"),
            ({"last_synced_at": None}, "stale"),
            ({"status": "disconnected"}, "stale"),
            ({"status": "error"}, "stale"),
            ({"last_sync_error": "provider failure"}, "stale"),
            ({"sync_due": True}, "importing"),
            ({"transactions_update_status": None}, "importing"),
            ({"transactions_update_status": "initial_update_complete"}, "importing"),
        ]:
            with (
                self.subTest(changes=changes),
                patch("planning.snapshot.timezone.now", return_value=self.now),
            ):
                rows = PlaidConnection.objects.filter(pk=connection.pk)
                rows.update(**changes)
                data = account_snapshot(self.owner)["accounts"][0]
                self.assertEqual(data["sync_status"], expected)
                synced = changes.get("last_synced_at", self.now)
                self.assertEqual(
                    data["last_synced_at"],
                    synced.strftime("%Y-%m-%dT%H:%M:%SZ") if synced else None,
                )
                connection.save()

    def test_archived_accounts_remain_visible_without_extra_queries_per_row(self):
        self.link()
        for i in range(5):
            self.entry(is_planned=True)
            Account.objects.create(
                user=self.owner,
                name=f"Past account {i}",
                account_type="cash",
                opening_balance="-2.50",
                is_archived=True,
            )
        with self.assertNumQueries(3):
            data = account_snapshot(self.owner)
        self.assertEqual(len(data["accounts"]), 6)
        self.assertEqual(len(data["expenses"]), 5)
        self.assertTrue(all(row["is_archived"] for row in data["accounts"][1:]))

    def test_malformed_ownership_cannot_expose_another_persons_records(self):
        foreign = Account.objects.create(
            user=self.other,
            name="Other account",
            account_type="checking",
            opening_balance="500.00",
        )
        self.entry(account=foreign, is_planned=True)
        self.entry(
            category=Category.objects.create(
                user=self.other, name="Private", category_type="expense"
            ),
            is_planned=True,
        )
        self.entry(user=self.other, is_planned=True)
        self.entry(user=self.other)
        connection = PlaidConnection.objects.create(
            user=self.other,
            item_id="foreign",
            institution_name="Other bank",
            last_synced_at=self.now,
        )
        self.link(connection=connection)
        self.entry(connection=connection, note="foreign bank", is_pending=True)
        data = account_snapshot(self.owner)
        self.assertEqual(data["expenses"], [])
        self.assertEqual(len(data["accounts"]), 1)
        row = data["accounts"][0]
        self.assertEqual(row["current_balance"], "200.00")
        self.assertEqual(row["sync_status"], "stale")
        self.assertIsNone(row["last_synced_at"])
