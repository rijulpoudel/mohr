"""The private pilot must keep a successful exchange until it is reconciled."""

import io
import json
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import IntegrityError
from django.test import override_settings
from django.utils import timezone
from plaid import ApiException
from rest_framework.test import APITestCase

from plaid_integration.models import (
    PlaidConnection,
    PlaidConnectionStatus,
    PlaidExchangeHandle,
    PlaidExchangeRecovery,
)
from plaid_integration.services import (
    ENV_PRODUCTION,
    cleanup_plaid_state,
    issue_exchange_handle,
)
from plaid_integration.tests_exchange import (
    SYNTHETIC_ACCESS_TOKEN,
    SYNTHETIC_ITEM_ID,
    SYNTHETIC_PUBLIC_TOKEN,
    FakePlaidApi,
    gateway_for,
)
from plaid_integration.tests_production_pilot import (
    make_connection,
    production_pilot_settings,
)


class ProductionExchangeRecoveryTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user(email="owner@example.com")
        cls.other = get_user_model().objects.create_user(email="other@example.com")

    def setUp(self):
        self.enterContext(override_settings(**production_pilot_settings(self.owner.pk)))
        self.client.force_login(self.owner)
        self.api = FakePlaidApi()
        self.gateway = gateway_for(self.api)
        self.enterContext(
            patch(
                "plaid_integration.gateway.PlaidGateway.from_settings",
                return_value=self.gateway,
            )
        )
        self.remove = self.enterContext(patch.object(self.gateway, "remove_item"))
        self.mint = self.enterContext(patch.object(self.gateway, "create_link_token"))

    def exchange(self):
        handle = issue_exchange_handle(
            self.owner, timezone.now() + timedelta(minutes=30), ENV_PRODUCTION
        )
        return self.client.post(
            "/api/plaid/exchange/",
            {
                "public_token": SYNTHETIC_PUBLIC_TOKEN,
                "exchange_handle": handle,
            },
            format="json",
            secure=True,
            HTTP_HOST="pilot.mohr.example",
        )

    def start_allowed(self):
        return self.client.get(
            "/api/plaid/configuration/", secure=True, HTTP_HOST="pilot.mohr.example"
        ).json()["can_connect"]

    def assert_blocked(self):
        self.assertFalse(self.start_allowed())
        response = self.client.post(
            "/api/plaid/link-token/", secure=True, HTTP_HOST="pilot.mohr.example"
        )
        self.assertEqual(response.status_code, 503)
        self.mint.assert_not_called()
        self.remove.assert_not_called()

    def recover(self, action="--resume"):
        out = io.StringIO()
        call_command("recover_plaid_exchange", action, stdout=out)
        for private in (SYNTHETIC_ITEM_ID, SYNTHETIC_ACCESS_TOKEN, self.owner.email):
            self.assertNotIn(private, out.getvalue())

    def test_exchange_reserves_before_provider_call_and_finishes_atomically(self):
        self.api.before_exchange = self.assert_blocked
        response = self.exchange()
        self.assertEqual(response.status_code, 201)
        self.assertEqual(PlaidConnection.objects.count(), 1)
        with override_settings(PLAID_PILOT_ITEM_LIMIT=2):
            self.assertTrue(self.start_allowed())
        with self.assertRaises(CommandError):
            self.recover()

    def test_item_lookup_failure_keeps_only_encrypted_evidence_until_retried(self):
        self.api.item_error = TimeoutError()
        response = self.exchange()
        self.assertEqual(response.status_code, 503)
        self.assert_blocked()
        self.assertEqual(self.exchange().status_code, 503)
        cleanup_plaid_state(500, now=timezone.now() + timedelta(days=2))
        self.assertFalse(PlaidExchangeHandle.objects.exists())
        self.assert_blocked()
        self.assertFalse(PlaidConnection.objects.exists())
        out = io.StringIO()
        with self.assertRaises(CommandError):
            call_command("plaid_preflight", stdout=out)
        self.assertEqual(
            json.loads(out.getvalue())["counts"]["unresolved_production_exchanges"], 1
        )
        row = PlaidExchangeRecovery.objects.get()
        self.assertTrue(row.payload_encrypted)
        persisted = (
            repr(PlaidExchangeRecovery.objects.values().get())
            + repr(row)
            + out.getvalue()
            + str(response.content)
        )
        for private in (
            SYNTHETIC_ITEM_ID,
            SYNTHETIC_ACCESS_TOKEN,
            SYNTHETIC_PUBLIC_TOKEN,
            self.owner.email,
        ):
            self.assertNotIn(private, persisted)
        self.api.item_error = None
        self.recover()
        self.assertFalse(PlaidExchangeRecovery.objects.exists())
        self.assertEqual(PlaidConnection.objects.get().item_id, SYNTHETIC_ITEM_ID)
        self.assertEqual(len(self.api.exchange_calls), 1)
        self.assertEqual(len(self.api.item_calls), 2)
        self.remove.assert_not_called()

    def test_database_failure_after_lookup_is_recoverable_without_another_exchange(
        self,
    ):
        with patch.object(
            PlaidConnection, "save", side_effect=IntegrityError("synthetic")
        ):
            response = self.exchange()
        self.assertEqual(response.status_code, 503)
        self.assert_blocked()
        self.recover()
        self.assertEqual(PlaidConnection.objects.count(), 1)
        self.assertEqual(len(self.api.exchange_calls), 1)

    def test_repair_failure_preserves_the_existing_connection_and_never_removes_the_item(
        self,
    ):
        make_connection(
            self.owner, item_id=SYNTHETIC_ITEM_ID, environment=ENV_PRODUCTION
        )
        before = PlaidConnection.objects.values().get()
        self.api.item_error = TimeoutError()
        self.assertEqual(self.exchange().status_code, 503)
        with self.assertRaises(CommandError):
            self.recover()
        self.assertEqual(PlaidConnection.objects.values().get(), before)
        self.remove.assert_not_called()
        self.api.item_error = None
        self.recover()
        self.assertEqual(PlaidConnection.objects.count(), 1)
        self.assertEqual(PlaidConnection.objects.get().pk, before["id"])
        self.remove.assert_not_called()

    def test_wrong_owner_or_environment_refuses_recovery(self):
        self.api.item_error = TimeoutError()
        self.assertEqual(self.exchange().status_code, 503)
        with override_settings(PLAID_PILOT_USER_ID=self.other.pk):
            self.assert_blocked()
            with self.assertRaises(CommandError):
                self.recover()
        with override_settings(PLAID_ENV="sandbox"):
            self.assert_blocked()
            with self.assertRaises(CommandError):
                self.recover()
        self.assertEqual(len(self.api.item_calls), 1)

    def test_owner_disconnect_during_lookup_is_terminal_for_this_exchange_and_retry(
        self,
    ):
        conn = make_connection(
            self.owner, item_id=SYNTHETIC_ITEM_ID, environment=ENV_PRODUCTION
        )
        original = self.gateway.get_item

        def disconnect_during_lookup(access_token):
            PlaidConnection.objects.filter(pk=conn.pk).update(
                status=PlaidConnectionStatus.DISCONNECTED,
                access_token_encrypted=None,
                encryption_key_id=None,
            )
            return original(access_token)

        with patch.object(
            self.gateway, "get_item", side_effect=disconnect_during_lookup
        ):
            self.assertEqual(self.exchange().status_code, 503)
        with self.assertRaises(CommandError):
            self.recover()
        conn.refresh_from_db()
        self.assertEqual(conn.status, PlaidConnectionStatus.DISCONNECTED)
        self.assertIsNone(conn.access_token_encrypted)
        self.assertEqual(len(self.api.item_calls), 1)
        self.assert_blocked()

    def test_wrong_owner_item_never_reaches_lookup_or_remote_removal(self):
        make_connection(
            self.other, item_id=SYNTHETIC_ITEM_ID, environment=ENV_PRODUCTION
        )
        self.assertEqual(self.exchange().status_code, 400)
        with self.assertRaises(CommandError):
            self.recover()
        self.assertFalse(self.api.item_calls)
        self.assert_blocked()

    def test_unknown_exchange_outcome_blocks_until_explicit_reconciliation(self):
        self.api.exchange_error = TimeoutError()
        self.assertEqual(self.exchange().status_code, 503)
        self.assert_blocked()
        with self.assertRaises(CommandError):
            self.recover()
        self.assert_blocked()
        self.recover("--confirm-reconciled")
        self.assertTrue(self.start_allowed())
        self.remove.assert_not_called()
        self.assertFalse(self.api.item_calls)

    def test_definitive_invalid_token_releases_the_reservation(self):
        self.api.exchange_error = ApiException(status=400)
        self.assertEqual(self.exchange().status_code, 400)
        self.assertTrue(self.start_allowed())
