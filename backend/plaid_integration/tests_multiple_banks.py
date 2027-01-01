"""A new Production Link consumes Trial capacity. All provider calls here are fakes."""

import io
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connections
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase, APITransactionTestCase

from config.pilot import OWNER_EMAIL, OWNER_GROUP
from plaid_integration.exchange_recovery import exchange_for_pilot
from plaid_integration.gateway import PlaidExchangeInvalidError
from plaid_integration.models import (
    PlaidConnection,
    PlaidConnectionStatus,
    PlaidExchangeHandle,
    PlaidExchangeRecovery,
)
from plaid_integration.services import (
    ENV_PRODUCTION,
    PlaidPilotRefused,
    issue_exchange_handle,
)
from plaid_integration.tests_exchange import (
    SYNTHETIC_PUBLIC_TOKEN,
    FakePlaidApi,
    gateway_for,
)
from plaid_integration.tests_production_pilot import (
    make_connection,
    production_pilot_settings,
)


class AdditionalBankTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user(email=OWNER_EMAIL)
        cls.owner.groups.create(name=OWNER_GROUP)
        cls.other = get_user_model().objects.create_user(email="other@example.com")

    def setUp(self):
        self.enterContext(
            override_settings(
                **production_pilot_settings(
                    self.owner.pk, MOHR_PRIVATE_PILOT=True, PLAID_PILOT_ITEM_LIMIT=2
                )
            )
        )
        self.client.force_login(self.owner)
        self.bank = make_connection(
            self.owner,
            item_id="first-item",
            environment=ENV_PRODUCTION,
            institution_name="First Bank",
        )
        self.api = FakePlaidApi()
        self.api.item_response.item.institution_id = "ins_2"
        self.gateway = gateway_for(self.api)
        self.enterContext(
            patch(
                "plaid_integration.gateway.PlaidGateway.from_settings",
                return_value=self.gateway,
            )
        )
        self.mint = self.enterContext(
            patch.object(
                self.gateway,
                "create_link_token",
                return_value=SimpleNamespace(
                    link_token="synthetic-link",
                    expiration=timezone.now() + timedelta(hours=1),
                ),
            )
        )

    def post(self, path, body):
        return self.client.post(
            f"/api/plaid/{path}/",
            body,
            format="json",
            secure=True,
            HTTP_HOST="pilot.mohr.example",
        )

    def handle(self):
        return issue_exchange_handle(
            self.owner, timezone.now() + timedelta(minutes=30), ENV_PRODUCTION
        )

    def exchange(self, handle, **metadata):
        return self.post(
            "exchange",
            {
                "public_token": SYNTHETIC_PUBLIC_TOKEN,
                "exchange_handle": handle,
                **metadata,
            },
        )

    def add(self, handle):
        return self.exchange(
            handle, institution_id="ins_2", institution_name="Second Bank"
        )

    def assert_startup_only(self):
        with self.assertRaisesRegex(CommandError, "exchange_resolved"):
            call_command("plaid_preflight", stdout=io.StringIO())
        output = io.StringIO()
        before = PlaidExchangeRecovery.objects.values().get()
        with patch("plaid_integration.gateway.PlaidGateway.from_settings") as gateway:
            call_command("plaid_preflight", "--allow-pending-exchange", stdout=output)
            gateway.assert_not_called()
        self.assertFalse(json.loads(output.getvalue())["checks"]["exchange_resolved"])
        self.assertEqual(before, PlaidExchangeRecovery.objects.values().get())
        self.assertEqual(
            self.post("link-token", {"confirm_new_bank": True}).status_code, 503
        )
        self.mint.assert_not_called()

    def test_unknown_exchange_outcome_blocks_links_but_not_private_startup(self):
        PlaidExchangeRecovery.objects.create(user=self.owner)
        self.assert_startup_only()

    def test_startup_rejects_foreign_or_invalid_pending_records_and_unsafe_settings(
        self,
    ):
        pending = PlaidExchangeRecovery.objects.create(user=self.owner)

        def assert_refused():
            with self.assertRaises(CommandError):
                call_command(
                    "plaid_preflight", "--allow-pending-exchange", stdout=io.StringIO()
                )

        for settings in (
            {"MOHR_PRIVATE_PILOT": False},
            {"PLAID_PILOT_ITEM_LIMIT": 11},
            {"PLAID_PRODUCTION_ENABLED": False},
            {"PLAID_TOKEN_RING": None},
            {"PLAID_ENV": "sandbox"},
        ):
            with self.subTest(settings=list(settings)), override_settings(**settings):
                assert_refused()
        pending.user = self.other
        pending.save()
        assert_refused()
        pending.user = self.owner
        pending.encryption_key_id = "invalid"
        pending.save()
        assert_refused()
        pending.payload_encrypted = "damaged"
        pending.save()
        assert_refused()

    def test_another_link_needs_an_explicit_confirmation_before_contacting_plaid(self):
        for body in (
            {},
            {"confirm_new_bank": False},
            {"confirm_new_bank": 1},
            {"confirm_new_bank": "true"},
            {"confirm_new_bank": True, "extra": "unsafe"},
        ):
            with self.subTest(body=body):
                self.assertEqual(self.post("link-token", body).status_code, 400)
        self.mint.assert_not_called()
        self.assertFalse(PlaidExchangeHandle.objects.exists())
        response = self.post("link-token", {"confirm_new_bank": True})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            self.post("link-token", {"confirm_new_bank": True}).status_code, 409
        )
        self.mint.assert_called_once()

    def test_duplicate_name_is_rejected_before_exchange_and_does_not_block_retry(self):
        handle = self.handle()
        response = self.exchange(
            handle, institution_id="ins_1", institution_name="  ＦIRST   bank  "
        )
        self.assertEqual(response.status_code, 409)
        self.assertFalse(self.api.exchange_calls)
        self.assertFalse(self.api.item_calls)
        self.assertFalse(PlaidExchangeRecovery.objects.exists())
        self.assertEqual(self.add(handle).status_code, 400)
        self.assertEqual(
            self.post("link-token", {"confirm_new_bank": True}).status_code, 200
        )

    def test_missing_or_ambiguous_selection_never_reaches_plaid(self):
        handle = self.handle()
        for extra in (
            {},
            {"institution_id": "ins_2"},
            {"institution_name": "New"},
            {"institution_id": "   ", "institution_name": "Other"},
            {"institution_id": 2, "institution_name": "Other"},
            {"institution_id": "id", "institution_name": "x" * 201},
        ):
            with self.subTest(attributes=list(extra)):
                self.assertEqual(self.exchange(handle, **extra).status_code, 400)
        self.assertFalse(self.api.exchange_calls)
        self.assertFalse(self.api.item_calls)
        self.assertFalse(PlaidExchangeRecovery.objects.exists())

    def test_existing_bank_id_wins_over_a_different_name(self):
        self.bank.institution_id = "ins_2"
        self.bank.save(update_fields=["institution_id"])
        self.assertEqual(self.add(self.handle()).status_code, 409)
        self.assertFalse(self.api.exchange_calls)
        self.assertFalse(self.api.item_calls)

    def test_a_legacy_item_only_needs_one_lookup_to_guard_against_a_renamed_bank(self):
        self.assertEqual(self.add(self.handle()).status_code, 409)
        self.bank.refresh_from_db()
        self.assertEqual(self.bank.institution_id, "ins_2")
        self.assertEqual(self.add(self.handle()).status_code, 409)
        self.assertFalse(self.api.exchange_calls)
        self.assertEqual(len(self.api.item_calls), 1)

    def test_a_distinct_bank_saves_only_provider_identity_and_stops_at_capacity(self):
        self.bank.institution_id = "ins_1"
        self.bank.save(update_fields=["institution_id"])
        before = PlaidConnection.objects.values().get()
        token = self.post("link-token", {"confirm_new_bank": True}).json()
        response = self.add(token["exchange_handle"])
        self.assertEqual(response.status_code, 201)
        self.assertNotIn("ins_2", str(response.content))
        self.assertEqual(PlaidConnection.objects.values().get(pk=self.bank.pk), before)
        created = PlaidConnection.objects.exclude(pk=self.bank.pk).get()
        self.assertEqual(created.institution_id, "ins_2")
        self.assertEqual(created.institution_name, "Synthetic Test Bank")
        self.assertNotIn("institution_id", response.json()["connection"])
        self.assertFalse(PlaidExchangeRecovery.objects.exists())
        self.assertEqual(self.add(token["exchange_handle"]).status_code, 400)
        self.assertEqual(
            self.post("link-token", {"confirm_new_bank": True}).status_code, 503
        )
        self.assertEqual(len(self.api.exchange_calls), 1)
        self.mint.assert_called_once()
        self.assertFalse(
            self.client.get(
                "/api/plaid/configuration/", secure=True, HTTP_HOST="pilot.mohr.example"
            ).json()["can_connect"]
        )

    def test_provider_identity_mismatch_is_never_persisted_even_during_recovery(self):
        self.bank.institution_id = "ins_1"
        self.bank.save(update_fields=["institution_id"])
        self.api.item_response.item.institution_id = "ins_3"
        response = self.add(self.handle())
        self.assertEqual(response.status_code, 503)
        self.assertTrue(PlaidExchangeRecovery.objects.get().payload_encrypted)
        self.assert_startup_only()
        with self.assertRaises(CommandError):
            call_command("recover_plaid_exchange", "--resume")
        self.assertEqual(PlaidConnection.objects.count(), 1)
        self.assertEqual(len(self.api.exchange_calls), 1)

    def test_provider_name_duplicate_is_caught_even_if_selection_is_wrong(self):
        self.bank.institution_id = "ins_1"
        self.bank.save(update_fields=["institution_id"])
        self.api.item_response.item.institution_name = "FIRST BANK"
        self.assertEqual(self.add(self.handle()).status_code, 503)
        self.assertTrue(PlaidExchangeRecovery.objects.get().payload_encrypted)
        self.assertEqual(PlaidConnection.objects.count(), 1)

    def test_a_disconnected_bank_still_counts_and_old_handle_cannot_cross_a_new_cap(
        self,
    ):
        self.bank.status = PlaidConnectionStatus.DISCONNECTED
        self.bank.access_token_encrypted = self.bank.encryption_key_id = None
        self.bank.save()
        handle = self.handle()
        with override_settings(PLAID_PILOT_ITEM_LIMIT=1):
            self.assertEqual(self.add(handle).status_code, 503)
        self.assertFalse(self.api.item_calls)
        self.assertFalse(self.api.exchange_calls)

    def test_first_connection_still_works_without_metadata_and_retains_verified_id(
        self,
    ):
        self.bank.delete()
        token = self.post("link-token", {}).json()
        result = self.exchange(token["exchange_handle"])
        self.assertEqual(result.status_code, 201)
        self.assertEqual(PlaidConnection.objects.get().institution_id, "ins_2")

    def test_reconnect_at_capacity_never_opens_a_new_exchange(self):
        self.bank.status = PlaidConnectionStatus.UPDATING
        self.bank.save(update_fields=["status"])
        make_connection(
            self.owner,
            item_id="second",
            environment=ENV_PRODUCTION,
            institution_name="Second Bank",
        )
        before = list(PlaidConnection.objects.values())
        with patch.object(
            self.gateway,
            "create_update_link_token",
            return_value=self.mint.return_value,
        ) as repair:
            response = self.post(f"connections/{self.bank.pk}/link-token", {})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("exchange_handle", response.json())
        self.assertFalse(PlaidExchangeHandle.objects.exists())
        self.assertFalse(PlaidExchangeRecovery.objects.exists())
        self.assertEqual(before, list(PlaidConnection.objects.values()))
        repair.assert_called_once()
        self.mint.assert_not_called()
        self.assertFalse(self.api.exchange_calls)

    def test_lookup_failure_does_not_risk_another_item_or_lose_the_existing_token(self):
        for provider_id in (None, 5, "id" * 51):
            with self.subTest(provider_id=provider_id):
                before = PlaidConnection.objects.values().get()
                self.api.item_response.item.institution_id = provider_id
                self.assertEqual(self.add(self.handle()).status_code, 503)
                self.assertFalse(PlaidExchangeRecovery.objects.exists())
                self.assertEqual(before, PlaidConnection.objects.values().get())
                self.assertFalse(self.api.exchange_calls)

    def test_removed_bank_does_not_trigger_a_backfill_call(self):
        self.bank.status = PlaidConnectionStatus.DISCONNECTED
        self.bank.access_token_encrypted = self.bank.encryption_key_id = None
        self.bank.save()
        self.assertEqual(self.add(self.handle()).status_code, 201)
        self.assertEqual(len(self.api.exchange_calls), 1)
        self.assertEqual(len(self.api.item_calls), 1)
        self.bank.refresh_from_db()
        self.assertIsNone(self.bank.institution_id)
        self.assertIsNone(self.bank.access_token_encrypted)

    def test_anonymous_and_get_requests_cannot_start_a_new_link(self):
        for path in ("link-token", "exchange"):
            result = self.client.get(
                f"/api/plaid/{path}/", secure=True, HTTP_HOST="pilot.mohr.example"
            )
            self.assertEqual(result.status_code, 405)
        self.client.logout()
        self.assertEqual(
            self.post("link-token", {"confirm_new_bank": True}).status_code, 401
        )
        self.assertEqual(self.add(self.handle()).status_code, 401)
        self.assertFalse(self.api.exchange_calls)
        self.assertFalse(self.api.item_calls)
        self.mint.assert_not_called()

    def test_other_owner_cannot_confirm_or_exchange(self):
        handle = self.handle()
        self.client.force_login(self.other)
        self.assertEqual(
            self.post("link-token", {"confirm_new_bank": True}).status_code, 401
        )
        self.assertEqual(self.add(handle).status_code, 401)
        self.assertIsNone(PlaidExchangeHandle.objects.get().consumed_at)
        self.assertFalse(self.api.exchange_calls)
        self.assertFalse(self.api.item_calls)
        self.mint.assert_not_called()


class SimultaneousBankTests(APITransactionTestCase):
    def test_two_exchanges_with_one_slot_left_contact_the_provider_once(self):
        owner = get_user_model().objects.create_user(email=OWNER_EMAIL)
        owner.groups.create(name=OWNER_GROUP)
        make_connection(
            owner,
            item_id="original",
            institution_id="ins_1",
            environment=ENV_PRODUCTION,
        )
        api = FakePlaidApi()
        api.item_response.item.institution_id = "ins_2"
        gateway = gateway_for(api)
        start = Barrier(2, timeout=10)

        def attempt(handle):
            try:
                start.wait()
                result = exchange_for_pilot(
                    owner,
                    handle,
                    SYNTHETIC_PUBLIC_TOKEN,
                    gateway,
                    selected_id="ins_2",
                    selected_name="New Bank",
                )
                return result.created
            except (PlaidPilotRefused, PlaidExchangeInvalidError):
                return False
            finally:
                connections.close_all()

        with (
            override_settings(
                **production_pilot_settings(
                    owner.pk, MOHR_PRIVATE_PILOT=True, PLAID_PILOT_ITEM_LIMIT=2
                )
            ),
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            handles = [
                issue_exchange_handle(
                    owner, timezone.now() + timedelta(minutes=10), ENV_PRODUCTION
                )
                for _ in range(2)
            ]
            self.assertEqual(sorted(pool.map(attempt, handles)), [False, True])
        self.assertEqual(len(api.exchange_calls), 1)
        self.assertEqual(PlaidConnection.objects.count(), 2)
        self.assertFalse(PlaidExchangeRecovery.objects.exists())
