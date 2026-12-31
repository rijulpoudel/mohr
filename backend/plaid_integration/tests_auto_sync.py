"""Exercise the scheduler with PostgreSQL, synthetic credentials and no network."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from io import StringIO
from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connection, connections, transaction
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone

from config.pilot import OWNER_EMAIL, OWNER_GROUP
from plaid_integration.models import (
    PlaidConnection,
    PlaidConnectionStatus,
    PlaidExchangeHandle,
    TransactionsUpdateStatus,
)
from plaid_integration.serializers import ConnectionSerializer
from plaid_integration.services import SyncRunResult, persist_verified_webhook
from plaid_integration.tests_production_pilot import (
    make_connection,
    production_pilot_settings,
)
from plaid_integration.tests_sync_page import added_tx
from plaid_integration.tests_sync_run import (
    CHECKING_ACCOUNT_ID,
    PLAID_API_SETTINGS,
    FakeSyncGateway,
    checking_outcome,
    make_page,
)
from plaid_integration.webhook_verification import VerifiedWebhookClaims
from planning.snapshot import account_snapshot

COMPLETE = TransactionsUpdateStatus.HISTORICAL_UPDATE_COMPLETE
SYNC = "plaid_integration.auto_sync.perform_sync"


def run_command(*args):
    output = StringIO()
    call_command("sync_plaid_due", *args, stdout=output, stderr=output)
    return output.getvalue().strip()


@override_settings(**PLAID_API_SETTINGS, PLAID_AUTO_SYNC_ENABLED=True)
class AutoSyncTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = get_user_model().objects.create_user(email="owner@example.com")

    def test_alert_pauses_forecast_until_automatic_sync_posts_the_charge_once(self):
        bank = make_connection(self.user, item_id="checking")
        charge = added_tx(account_id=CHECKING_ACCOUNT_ID, amount="12.34")
        gateway = FakeSyncGateway(
            [
                make_page(
                    account_outcomes=(checking_outcome("100.00"),),
                    status="HISTORICAL_UPDATE_COMPLETE",
                ),
                make_page(
                    added=(charge,),
                    next_cursor="after-charge",
                    status="HISTORICAL_UPDATE_COMPLETE",
                ),
            ]
        )
        with (
            patch(
                "plaid_integration.services.PlaidGateway.from_settings",
                return_value=gateway,
            ),
            patch("django.utils.timezone.now", return_value=timezone.now()) as clock,
        ):
            self.assertIn("synced=1", run_command())
            before = account_snapshot(self.user)["accounts"][0]
            self.assertEqual(before["sync_status"], "current")
            self.assertEqual(before["current_balance"], "100.00")
            persist_verified_webhook(
                bank,
                VerifiedWebhookClaims(kid="test", iat=1, idempotency_key="a" * 64),
                webhook_type="TRANSACTIONS",
                webhook_code="SYNC_UPDATES_AVAILABLE",
                initial_update_complete=True,
                historical_update_complete=True,
            )
            pending = account_snapshot(self.user)["accounts"][0]
            self.assertEqual(pending["sync_status"], "importing")
            clock.return_value += timedelta(minutes=5)
            self.assertIn("synced=1", run_command())
            clock.return_value += timedelta(minutes=5)
            self.assertIn("attempted=0", run_command())
            after = account_snapshot(self.user)["accounts"][0]
            self.assertEqual(after["sync_status"], "current")
            self.assertEqual(after["current_balance"], "87.66")
            bank.refresh_from_db()
            self.assertFalse(ConnectionSerializer(bank).data["sync_pending"])

    def test_active_connection_reports_automatic_retry_without_error_details(self):
        bank = make_connection(
            self.user,
            item_id="retrying",
            transactions_update_status=COMPLETE,
            last_synced_at=timezone.now(),
        )
        for error, failures in (("private sync detail", 0), ("", 1)):
            with self.subTest(failures=failures):
                bank.last_sync_error = error
                bank.auto_sync_failures = failures
                data = ConnectionSerializer(bank).data
                self.assertTrue(data["sync_pending"])
                self.assertEqual(data["status"], "active")
                self.assertNotIn("private sync detail", str(data))
                self.assertNotIn("auto_sync_failures", data)
                with override_settings(PLAID_AUTO_SYNC_ENABLED=False):
                    self.assertFalse(ConnectionSerializer(bank).data["sync_pending"])

    def test_first_sync_drains_history_and_stops_polling_until_due(self):
        bank = make_connection(self.user, item_id="new")
        gateway = FakeSyncGateway(
            [
                make_page(next_cursor="first"),
                make_page(next_cursor="last", status="HISTORICAL_UPDATE_COMPLETE"),
            ]
        )
        now = timezone.now()
        with (
            patch(
                "plaid_integration.services.PlaidGateway.from_settings",
                return_value=gateway,
            ),
            patch("django.utils.timezone.now", return_value=now) as clock,
        ):
            self.assertIn("synced=1", run_command())
            self.assertIn("attempted=0", run_command())
            clock.return_value += timedelta(minutes=5)
            self.assertIn("synced=1", run_command())
            clock.return_value += timedelta(minutes=5)
            self.assertIn("attempted=0", run_command())
        bank.refresh_from_db()
        self.assertEqual(bank.sync_cursor, "last")
        self.assertEqual(bank.transactions_update_status, COMPLETE)
        self.assertEqual([cursor for _, cursor in gateway.calls], [None, "first"])

    @patch(SYNC, return_value=SyncRunResult())
    def test_due_rows_include_missed_notifications_but_skip_unsafe_states(self, sync):
        now = timezone.now()
        common = {"last_synced_at": now, "transactions_update_status": COMPLETE}
        for name, extra in {
            "new": {"last_synced_at": None},
            "not-ready": {"transactions_update_status": None},
            "flagged": {"sync_due": True},
            "error": {"status": PlaidConnectionStatus.ERROR},
            "retry": {"auto_sync_failures": 1},
            "fallback": {"last_synced_at": now - timedelta(hours=6)},
            "recent": {
                "last_synced_at": now - timedelta(hours=6) + timedelta(seconds=1)
            },
        }.items():
            make_connection(self.user, item_id=name, **(common | extra))
        for status in ("updating", "revoked", "disconnected"):
            make_connection(self.user, item_id=status, status=status, sync_due=True)
        inactive = get_user_model().objects.create_user(
            email="off@example.com", is_active=False
        )
        make_connection(inactive, item_id="inactive")
        with patch("django.utils.timezone.now", return_value=now):
            run_command("--batch-size", "25")
        self.assertCountEqual(
            [call.args[0].item_id for call in sync.call_args_list],
            ["new", "not-ready", "flagged", "error", "retry", "fallback"],
        )

    @patch(SYNC)
    def test_disabled_or_unsafe_config_never_claims(self, sync):
        bank = make_connection(self.user, item_id="unclaimed")
        for config in (
            {"PLAID_ENABLED": False},
            {"PLAID_AUTO_SYNC_ENABLED": False},
            {"PLAID_CLIENT_ID": ""},
            {"PLAID_SECRET": " "},
            {"PLAID_TOKEN_RING": None},
            {"PLAID_ENV": "other"},
            {"MOHR_PRIVATE_PILOT": True},
            production_pilot_settings(self.user.pk, DEBUG=True),
        ):
            with override_settings(**config), self.assertRaises(CommandError):
                run_command()
        for invalid in ("0", "-1", "26"):
            with self.assertRaises(CommandError):
                run_command("--batch-size", invalid)
        sync.assert_not_called()
        bank.refresh_from_db()
        self.assertIsNone(bank.auto_sync_after)

    @patch(SYNC)
    def test_foreign_connection_or_handle_blocks_entire_batch(self, sync):
        make_connection(self.user, item_id="local")
        foreign = make_connection(
            self.user, item_id="foreign", environment="production"
        )
        with self.assertRaises(CommandError):
            run_command()
        foreign.delete()
        PlaidExchangeHandle.objects.create(
            user=self.user,
            environment="production",
            digest="synthetic",
            expires_at=timezone.now(),
        )
        with self.assertRaises(CommandError):
            run_command()
        sync.assert_not_called()

    @patch(SYNC, return_value=SyncRunResult())
    def test_production_runs_only_for_the_pilot(self, sync):
        owner = get_user_model().objects.create_user(email=OWNER_EMAIL)
        make_connection(self.user, item_id="other", environment="production")
        pilot = make_connection(owner, item_id="pilot", environment="production")
        with override_settings(
            **production_pilot_settings(owner.pk, GOOGLE_AUTH_ENABLED=False)
        ):
            with (
                override_settings(MOHR_PRIVATE_PILOT=False),
                self.assertRaises(CommandError),
            ):
                run_command()
            with (
                override_settings(MOHR_PRIVATE_PILOT=True),
                self.assertRaises(CommandError),
            ):
                run_command()
            sync.assert_not_called()
            owner.groups.create(name=OWNER_GROUP)
            with override_settings(MOHR_PRIVATE_PILOT=True):
                run_command()
        sync.assert_called_once_with(pilot)

    @patch(SYNC, return_value=SyncRunResult())
    def test_dry_run_is_read_only_and_bounded_batches_rotate(self, sync):
        for name in ("first", "second", "third"):
            make_connection(self.user, item_id=name)
        args = ("--batch-size", "2")
        self.assertEqual(run_command("--dry-run", *args), "eligible=2")
        sync.assert_not_called()
        self.assertFalse(
            PlaidConnection.objects.filter(auto_sync_after__isnull=False).exists()
        )
        run_command(*args)
        with patch(
            "django.utils.timezone.now",
            return_value=timezone.now() + timedelta(hours=1),
        ):
            run_command("--batch-size", "1")
        self.assertEqual(
            [call.args[0].item_id for call in sync.call_args_list],
            ["first", "second", "third"],
        )

    @patch(SYNC)
    def test_provider_failure_is_redacted_and_does_not_stop_other_items(self, sync):
        first = make_connection(self.user, item_id="private-item")
        make_connection(self.user, item_id="second")
        sync.side_effect = [
            RuntimeError("sensitive provider exception"),
            SyncRunResult(),
        ]
        self.assertEqual(run_command(), "attempted=2 synced=1 busy=0 failed=1")
        first.refresh_from_db()
        self.assertEqual(first.auto_sync_failures, 1)
        self.assertFalse(first.last_sync_error)

    @patch(SYNC, return_value=SyncRunResult(blocked=True))
    def test_failure_backoff_is_durable_capped_and_resets_on_success(self, sync):
        bank = make_connection(self.user, item_id="retry")
        with patch("django.utils.timezone.now", return_value=timezone.now()) as clock:
            for minutes in (5, 10, 20, 40, 80, 160, 320, 360, 360):
                self.assertIn("failed=1", run_command())
                bank.refresh_from_db()
                self.assertEqual(
                    bank.auto_sync_after,
                    clock.return_value + timedelta(minutes=minutes),
                )
                self.assertIn("attempted=0", run_command())
                clock.return_value = bank.auto_sync_after
            sync.return_value = SyncRunResult()
            self.assertIn("synced=1", run_command())
        bank.refresh_from_db()
        self.assertEqual(bank.auto_sync_failures, 0)

    @patch(SYNC, return_value=SimpleNamespace(blocked=True, busy=True))
    def test_busy_manual_sync_is_not_a_failed_provider_attempt(self, sync):
        bank = make_connection(self.user, item_id="busy", auto_sync_failures=2)
        self.assertEqual(run_command(), "attempted=1 synced=0 busy=1 failed=0")
        bank.refresh_from_db()
        self.assertEqual(bank.auto_sync_failures, 2)


@override_settings(**PLAID_API_SETTINGS, PLAID_AUTO_SYNC_ENABLED=True)
class ClaimTests(TransactionTestCase):
    @patch(SYNC, return_value=SyncRunResult())
    def test_other_worker_skips_a_locked_row_and_syncs_the_next_one(self, sync):
        user = get_user_model().objects.create_user(email="owner@example.com")
        first = make_connection(user, item_id="locked")
        second = make_connection(user, item_id="available")

        def run_elsewhere():
            try:
                return run_command("--batch-size", "1")
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=1) as pool, transaction.atomic():
            PlaidConnection.objects.select_for_update().get(pk=first.pk)
            output = pool.submit(run_elsewhere).result(timeout=10)
        self.assertIn("synced=1", output)
        sync.assert_called_once_with(second)
        first.refresh_from_db()
        self.assertIsNone(first.auto_sync_after)

    @patch(SYNC)
    def test_claim_commits_before_network_and_stale_finisher_cannot_overwrite_it(
        self, sync
    ):
        user = get_user_model().objects.create_user(email="owner@example.com")
        bank = make_connection(user, item_id="leased")
        now = timezone.now()
        observations = []

        def competing_worker(_bank):
            observations.append(connection.in_atomic_block)
            sync.side_effect = None
            sync.return_value = SyncRunResult(blocked=True)
            observations.append(run_command())
            # Simulate a crashed worker and another deployment taking over.
            with patch(
                "django.utils.timezone.now", return_value=now + timedelta(minutes=15)
            ):
                observations.append(run_command())
            return SyncRunResult()

        sync.side_effect = competing_worker
        with patch("django.utils.timezone.now", return_value=now):
            run_command()
        self.assertFalse(observations[0])
        self.assertIn("attempted=0", observations[1])
        self.assertIn("failed=1", observations[2])
        bank.refresh_from_db()
        self.assertEqual(bank.auto_sync_failures, 1)
        self.assertEqual(bank.auto_sync_after, now + timedelta(minutes=20))
