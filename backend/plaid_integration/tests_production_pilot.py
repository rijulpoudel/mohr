"""Focused tests for the issue #117 phase 1 private Production pilot.

Every identity, institution, token, and key here is synthetic. No provider
request is ever made: gateways are injected or patched at the existing seam.
Covers the default-off live gate, the authorized pilot resolution, the
cross-environment stored-token and outbox guards, the single-owner/cap/lease
policy, the read-only configuration endpoint, and the preflight command.
"""

import hashlib
import io
import json
import threading
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import connections
from django.test import TestCase, TransactionTestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from plaid_integration.gateway import (
    PLAID_UNAVAILABLE_DETAIL,
    PlaidGateway,
    PlaidGatewayError,
    active_environment_name,
)
from plaid_integration.models import (
    PlaidConnection,
    PlaidConnectionStatus,
    PlaidExchangeHandle,
    PlaidItemRemovalRequest,
    PlaidWebhookEvent,
    TransactionsUpdateStatus,
)
from plaid_integration.services import (
    ENV_PRODUCTION,
    ENV_SANDBOX,
    PlaidEnvironmentMismatch,
    PlaidPilotRefused,
    active_environment,
    claim_exchange_handle,
    complete_connection_update,
    decrypt_connection_access_token,
    environment_data_consistent,
    has_open_exchange_handle,
    issue_exchange_handle,
    perform_sync,
    persist_exchange_connection,
    process_plaid_item_removals,
    production_pilot_link_allowed,
)
from plaid_integration.tests_sync_run import SYNTHETIC_RING, _encrypt
from plaid_integration.webhook_verification import VerifiedWebhookClaims

SYNTHETIC_ACCESS_TOKEN = "access-sandbox-pilot-0000000000000000"
REDIRECT_URI = "https://pilot.mohr.example/connections"


def production_pilot_settings(pilot_user_id, **extra):
    return {
        "PLAID_ENABLED": True,
        "PLAID_ENV": "production",
        "PLAID_PRODUCTION_ENABLED": True,
        "PRODUCTION": True,
        "DEBUG": False,
        "PLAID_CLIENT_ID": "client-id-test",
        "PLAID_SECRET": "secret-test",
        "PLAID_TOKEN_RING": SYNTHETIC_RING,
        "PLAID_PILOT_USER_ID": pilot_user_id,
        "PLAID_PILOT_ITEM_LIMIT": 1,
        "PLAID_REDIRECT_URI": REDIRECT_URI,
        "ALLOWED_HOSTS": ["pilot.mohr.example", "testserver"],
        **extra,
    }


def make_connection(user, *, item_id, environment=ENV_SANDBOX, status=None, **kwargs):
    fields = {
        "user": user,
        "item_id": item_id,
        "environment": environment,
        "institution_name": "Synthetic Pilot Bank",
        "access_token_encrypted": _encrypt(SYNTHETIC_ACCESS_TOKEN),
        "encryption_key_id": SYNTHETIC_RING.primary_key_id,
        "transactions_update_status": TransactionsUpdateStatus.NOT_READY,
    }
    if status is not None:
        fields["status"] = status
    fields.update(kwargs)
    return PlaidConnection.objects.create(**fields)


class _ExplodingGateway:
    """A gateway seam that must never be reached by a guarded path."""

    def __getattr__(self, name):
        raise AssertionError(f"gateway.{name} must not be called")


class ProductionEnvironmentGateTests(TestCase):
    def test_production_stays_off_without_the_default_off_flag(self):
        with override_settings(
            PLAID_ENABLED=True,
            PLAID_ENV="production",
            PLAID_PRODUCTION_ENABLED=False,
            PRODUCTION=True,
            DEBUG=False,
            PLAID_PILOT_USER_ID=1,
            PLAID_REDIRECT_URI=REDIRECT_URI,
            ALLOWED_HOSTS=["pilot.mohr.example"],
        ):
            self.assertIsNone(active_environment())
            self.assertIsNone(active_environment_name())
            with self.assertRaises(PlaidGatewayError):
                PlaidGateway.from_settings()

    def test_invalid_runtime_callback_closes_gateway_and_token_guards(self):
        with override_settings(
            **production_pilot_settings(1, PLAID_REDIRECT_URI=REDIRECT_URI + "?")
        ):
            self.assertIsNone(active_environment())
            self.assertIsNone(active_environment_name())

    def test_unknown_environment_fails_closed(self):
        with override_settings(PLAID_ENV="development"):
            self.assertIsNone(active_environment())
            with self.assertRaises(PlaidGatewayError):
                PlaidGateway.from_settings()

    def test_authorized_pilot_resolves_production(self):
        user = get_user_model().objects.create_user(
            email="pilot-gate@example.com", password="TestOnlyPassword123!"
        )
        with override_settings(**production_pilot_settings(user.pk)):
            self.assertEqual(active_environment(), ENV_PRODUCTION)
            self.assertEqual(active_environment_name(), ENV_PRODUCTION)
            self.assertIsNotNone(PlaidGateway.from_settings())


class StoredTokenEnvironmentGuardTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.pilot = get_user_model().objects.create_user(
            email="pilot-token@example.com", password="TestOnlyPassword123!"
        )

    def test_foreign_environment_token_never_decrypts(self):
        sandbox = make_connection(
            self.pilot, item_id="item-sandbox-token-000001", environment=ENV_SANDBOX
        )
        production = make_connection(
            self.pilot,
            item_id="item-production-token-000001",
            environment=ENV_PRODUCTION,
        )
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            self.assertIsNotNone(decrypt_connection_access_token(production))
            self.assertIsNone(decrypt_connection_access_token(sandbox))
        with override_settings(
            PLAID_ENABLED=True,
            PLAID_ENV="sandbox",
            PLAID_TOKEN_RING=SYNTHETIC_RING,
        ):
            self.assertIsNotNone(decrypt_connection_access_token(sandbox))
            self.assertIsNone(decrypt_connection_access_token(production))

    def test_nonpilot_production_token_never_decrypts(self):
        intruder = get_user_model().objects.create_user(
            email="pilot-intruder@example.com", password="TestOnlyPassword123!"
        )
        production = make_connection(
            intruder,
            item_id="item-production-intruder-0001",
            environment=ENV_PRODUCTION,
        )
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            self.assertIsNone(decrypt_connection_access_token(production))

    def test_wrong_environment_sync_is_blocked_with_zero_writes(self):
        sandbox = make_connection(
            self.pilot, item_id="item-sandbox-sync-000001", environment=ENV_SANDBOX
        )
        original_cursor = sandbox.sync_cursor
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            result = perform_sync(sandbox, gateway=_ExplodingGateway())

        self.assertTrue(result.blocked)
        sandbox.refresh_from_db()
        self.assertEqual(sandbox.sync_cursor, original_cursor)
        self.assertEqual(sandbox.last_sync_error, "")
        self.assertEqual(sandbox.status, PlaidConnectionStatus.ACTIVE)

    def test_wrong_environment_update_complete_is_blocked_with_zero_writes(self):
        sandbox = make_connection(
            self.pilot,
            item_id="item-sandbox-update-000001",
            environment=ENV_SANDBOX,
            status=PlaidConnectionStatus.ERROR,
        )
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            result = complete_connection_update(sandbox, gateway=_ExplodingGateway())

        self.assertTrue(result.blocked)
        sandbox.refresh_from_db()
        self.assertEqual(sandbox.status, PlaidConnectionStatus.ERROR)
        self.assertFalse(sandbox.sync_due)

    def test_outbox_retry_skips_foreign_environment_before_claim(self):
        sandbox = make_connection(
            self.pilot, item_id="item-sandbox-outbox-000001", environment=ENV_SANDBOX
        )
        removal = PlaidItemRemovalRequest.objects.create(
            connection=sandbox,
            access_token_encrypted=_encrypt(SYNTHETIC_ACCESS_TOKEN),
            encryption_key_id=SYNTHETIC_RING.primary_key_id,
            status="pending",
            next_retry_at=timezone.now() - timedelta(minutes=1),
        )
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            result = process_plaid_item_removals(10, gateway=_ExplodingGateway())

        self.assertEqual(result.removed, 0)
        self.assertEqual(result.skipped, 1)
        removal.refresh_from_db()
        self.assertEqual(removal.status, "pending")
        self.assertEqual(removal.attempts, 0)
        self.assertIsNone(removal.last_attempt_at)


class PilotPolicyUnitTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.pilot = get_user_model().objects.create_user(
            email="pilot-policy@example.com", password="TestOnlyPassword123!"
        )
        cls.other = get_user_model().objects.create_user(
            email="pilot-policy-other@example.com", password="TestOnlyPassword123!"
        )

    def test_cap_counts_persisted_connections_including_disconnected(self):
        make_connection(
            self.pilot,
            item_id="item-production-cap-000001",
            environment=ENV_PRODUCTION,
            status=PlaidConnectionStatus.DISCONNECTED,
        )
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            self.assertFalse(production_pilot_link_allowed(self.pilot))

    def test_nonpilot_is_never_allowed(self):
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            self.assertFalse(production_pilot_link_allowed(self.other))

    def test_mixed_environment_data_disables_both_environments(self):
        make_connection(
            self.pilot, item_id="item-sandbox-mixed-000001", environment=ENV_SANDBOX
        )
        make_connection(
            self.pilot,
            item_id="item-production-mixed-000001",
            environment=ENV_PRODUCTION,
        )
        self.assertFalse(environment_data_consistent(ENV_SANDBOX))
        self.assertFalse(environment_data_consistent(ENV_PRODUCTION))

    def test_handle_claim_is_environment_scoped(self):
        raw = issue_exchange_handle(
            self.pilot, timezone.now() + timedelta(hours=1), ENV_PRODUCTION
        )
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            self.assertFalse(has_open_exchange_handle(self.pilot, ENV_SANDBOX))
            self.assertTrue(has_open_exchange_handle(self.pilot, ENV_PRODUCTION))
            self.assertFalse(claim_exchange_handle(self.pilot, raw, ENV_SANDBOX))
            self.assertTrue(claim_exchange_handle(self.pilot, raw, ENV_PRODUCTION))
            self.assertFalse(claim_exchange_handle(self.pilot, raw, ENV_PRODUCTION))


class ProductionExchangePolicyTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.pilot = get_user_model().objects.create_user(
            email="pilot-exchange-policy@example.com", password="TestOnlyPassword123!"
        )
        cls.other = get_user_model().objects.create_user(
            email="pilot-exchange-other@example.com", password="TestOnlyPassword123!"
        )

    def test_production_create_refuses_when_sandbox_data_is_present(self):
        make_connection(
            self.pilot,
            item_id="item-sandbox-mix-create-0001",
            environment=ENV_SANDBOX,
        )
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            with self.assertRaises(PlaidPilotRefused):
                persist_exchange_connection(
                    self.pilot,
                    "item-production-new-mix-0001",
                    "Synthetic Pilot Bank",
                    "key-a:package",
                    "key-a",
                    ENV_PRODUCTION,
                )
        self.assertFalse(
            PlaidConnection.objects.filter(
                item_id="item-production-new-mix-0001"
            ).exists()
        )

    def test_production_heal_refuses_when_sandbox_data_is_present(self):
        existing = make_connection(
            self.pilot,
            item_id="item-production-heal-mix-0001",
            environment=ENV_PRODUCTION,
            status=PlaidConnectionStatus.ERROR,
        )
        original_package = existing.access_token_encrypted
        make_connection(
            self.pilot,
            item_id="item-sandbox-mix-heal-0001",
            environment=ENV_SANDBOX,
        )
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            with self.assertRaises(PlaidPilotRefused):
                persist_exchange_connection(
                    self.pilot,
                    existing.item_id,
                    "Synthetic Pilot Bank",
                    "key-b:healed-package",
                    "key-b",
                    ENV_PRODUCTION,
                )
        existing.refresh_from_db()
        self.assertEqual(existing.access_token_encrypted, original_package)
        self.assertEqual(existing.status, PlaidConnectionStatus.ERROR)
        self.assertFalse(existing.sync_due)

    def test_production_heal_refuses_when_live_gate_is_closed(self):
        existing = make_connection(
            self.pilot,
            item_id="item-production-heal-closed-0001",
            environment=ENV_PRODUCTION,
            status=PlaidConnectionStatus.ERROR,
        )
        with override_settings(
            **production_pilot_settings(self.pilot.pk, PLAID_PRODUCTION_ENABLED=False)
        ):
            with self.assertRaises(PlaidEnvironmentMismatch):
                persist_exchange_connection(
                    self.pilot,
                    existing.item_id,
                    "Synthetic Pilot Bank",
                    "key-b:healed-package",
                    "key-b",
                    ENV_PRODUCTION,
                )
        existing.refresh_from_db()
        self.assertEqual(existing.status, PlaidConnectionStatus.ERROR)

    def test_production_nonpilot_owner_is_refused(self):
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            with self.assertRaises(PlaidPilotRefused):
                persist_exchange_connection(
                    self.other,
                    "item-production-intruder-0001",
                    "Synthetic Pilot Bank",
                    "key-a:package",
                    "key-a",
                    ENV_PRODUCTION,
                )
        self.assertFalse(
            PlaidConnection.objects.filter(
                item_id="item-production-intruder-0001"
            ).exists()
        )

    def test_production_heal_at_cap_is_allowed(self):
        existing = make_connection(
            self.pilot,
            item_id="item-production-heal-cap-0001",
            environment=ENV_PRODUCTION,
            status=PlaidConnectionStatus.ERROR,
        )
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            result = persist_exchange_connection(
                self.pilot,
                existing.item_id,
                "Synthetic Pilot Bank",
                "key-b:healed-package",
                "key-b",
                ENV_PRODUCTION,
            )
        self.assertFalse(result.created)
        self.assertEqual(PlaidConnection.objects.count(), 1)
        existing.refresh_from_db()
        self.assertEqual(existing.access_token_encrypted, "key-b:healed-package")
        self.assertEqual(existing.status, PlaidConnectionStatus.ACTIVE)


class _FakeLinkTokenResponse:
    def __init__(self):
        self.link_token = "link-production-synthetic-0001"
        self.expiration = timezone.now() + timedelta(hours=1)


class _FakePilotGateway:
    def __init__(self):
        self.calls = []

    def create_link_token(self, client_user_id, webhook_url, *, redirect_uri=None):
        self.calls.append(
            {
                "client_user_id": client_user_id,
                "webhook_url": webhook_url,
                "redirect_uri": redirect_uri,
            }
        )
        return _FakeLinkTokenResponse()


class ProductionPilotAPITests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.pilot = get_user_model().objects.create_user(
            email="pilot-api@example.com", password="TestOnlyPassword123!"
        )
        cls.other = get_user_model().objects.create_user(
            email="pilot-api-other@example.com", password="TestOnlyPassword123!"
        )

    def test_configuration_endpoint_shape_is_safe_and_read_only(self):
        self.client.force_login(self.pilot)
        response = self.client.get(reverse("plaid-configuration"))

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            response.json(),
            {"environment": "sandbox", "can_connect": False, "item_limit": None},
        )

    def test_configuration_reports_pilot_can_connect(self):
        self.client.force_login(self.pilot)
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            response = self.client.get(
                reverse("plaid-configuration"),
                HTTP_HOST="pilot.mohr.example",
                secure=True,
            )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            response.json(),
            {"environment": "production", "can_connect": True, "item_limit": 1},
        )

    def test_configuration_sync_indicator_requires_owner_but_not_spare_capacity(self):
        make_connection(self.pilot, item_id="pilot-item", environment=ENV_PRODUCTION)
        with override_settings(
            **production_pilot_settings(self.pilot.pk, PLAID_AUTO_SYNC_ENABLED=True)
        ):
            for user in (self.pilot, self.other):
                self.client.force_login(user)
                payload = self.client.get(
                    reverse("plaid-configuration"),
                    HTTP_HOST="pilot.mohr.example",
                    secure=True,
                ).json()
                self.assertFalse(payload["can_connect"])
                self.assertEqual(
                    payload.get("auto_sync_enabled"),
                    True if user == self.pilot else None,
                )

    def test_configuration_nonpilot_cannot_connect(self):
        self.client.force_login(self.other)
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            response = self.client.get(
                reverse("plaid-configuration"),
                HTTP_HOST="pilot.mohr.example",
                secure=True,
            )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertEqual(payload["environment"], "production")
        self.assertIs(payload["can_connect"], False)
        self.assertEqual(payload["item_limit"], 1)

    def test_configuration_reports_null_item_limit_when_the_gate_is_closed(self):
        self.client.force_login(self.pilot)
        with override_settings(
            **production_pilot_settings(self.pilot.pk, PLAID_PRODUCTION_ENABLED=False)
        ):
            response = self.client.get(
                reverse("plaid-configuration"),
                HTTP_HOST="pilot.mohr.example",
                secure=True,
            )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(
            response.json(),
            {"environment": "production", "can_connect": False, "item_limit": None},
        )

    def test_pilot_cap_refuses_new_link_without_minting_a_handle(self):
        make_connection(
            self.pilot,
            item_id="item-production-cap-000002",
            environment=ENV_PRODUCTION,
        )
        self.client.force_login(self.pilot)
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            response = self.client.post(
                reverse("plaid-link-token"), HTTP_HOST="pilot.mohr.example", secure=True
            )

        self.assertEqual(response.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertEqual(response.json(), {"detail": PLAID_UNAVAILABLE_DETAIL})
        self.assertEqual(
            PlaidExchangeHandle.objects.filter(environment=ENV_PRODUCTION).count(), 0
        )

    def test_open_handle_lease_blocks_a_concurrent_new_link(self):
        self.client.force_login(self.pilot)
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            issue_exchange_handle(
                self.pilot, timezone.now() + timedelta(hours=1), ENV_PRODUCTION
            )
            config = self.client.get(
                reverse("plaid-configuration"),
                HTTP_HOST="pilot.mohr.example",
                secure=True,
            )
            response = self.client.post(
                reverse("plaid-link-token"), HTTP_HOST="pilot.mohr.example", secure=True
            )

        self.assertIs(config.json()["can_connect"], False)
        self.assertEqual(response.status_code, status.HTTP_409_CONFLICT)

    def test_request_origin_must_match_the_configured_redirect(self):
        self.client.force_login(self.pilot)
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            response = self.client.post(
                reverse("plaid-link-token"), HTTP_HOST="testserver", secure=True
            )

        self.assertEqual(response.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)

    def test_authorized_pilot_uses_configured_redirect_and_origin_webhook(self):
        self.client.force_login(self.pilot)
        fake_gateway = _FakePilotGateway()
        with (
            override_settings(**production_pilot_settings(self.pilot.pk)),
            patch(
                "plaid_integration.views.PlaidGateway.from_settings",
                return_value=fake_gateway,
            ),
        ):
            response = self.client.post(
                reverse("plaid-link-token"), HTTP_HOST="pilot.mohr.example", secure=True
            )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn("exchange_handle", response.json())
        self.assertEqual(len(fake_gateway.calls), 1)
        call = fake_gateway.calls[0]
        self.assertEqual(call["redirect_uri"], REDIRECT_URI)
        self.assertEqual(
            call["webhook_url"],
            "https://pilot.mohr.example/api/plaid/webhooks/transactions/",
        )
        handle = PlaidExchangeHandle.objects.get(user=self.pilot)
        self.assertEqual(handle.environment, ENV_PRODUCTION)

    def test_initial_and_update_refuse_wrong_origin_before_gateway_or_decryption(self):
        self.client.force_login(self.pilot)
        conn = make_connection(
            self.pilot, item_id="pilot-update", environment=ENV_PRODUCTION
        )
        with (
            override_settings(
                **production_pilot_settings(self.pilot.pk, PLAID_PILOT_ITEM_LIMIT=2)
            ),
            patch(
                "plaid_integration.views.PlaidGateway.from_settings",
                return_value=_FakePilotGateway(),
            ) as gateway,
            patch(
                "plaid_integration.views.decrypt_connection_access_token",
                return_value=None,
            ) as decrypt,
        ):
            for route in (
                reverse("plaid-link-token"),
                reverse("plaid-connection-link-token", args=[conn.pk]),
            ):
                for host, secure in (
                    ("testserver", True),
                    ("pilot.mohr.example", False),
                ):
                    with self.subTest(route=route, host=host, secure=secure):
                        response = self.client.post(
                            route, HTTP_HOST=host, secure=secure
                        )
                        self.assertEqual(response.status_code, 503)
        gateway.assert_not_called()
        decrypt.assert_not_called()

    def test_wrong_environment_connection_is_hidden_and_cannot_be_disconnected(self):
        self.client.force_login(self.pilot)
        other = make_connection(self.pilot, item_id="sandbox")
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            listing = self.client.get(reverse("plaid-connections"))
            result = self.client.post(
                reverse("plaid-connection-disconnect", args=[other.pk])
            )
        self.assertEqual(listing.json(), [])
        self.assertEqual(result.status_code, 404)
        other.refresh_from_db()
        self.assertEqual(other.status, PlaidConnectionStatus.ACTIVE)
        self.assertFalse(PlaidItemRemovalRequest.objects.exists())

    def test_nonpilot_does_not_see_or_disconnect_an_old_production_connection(self):
        self.client.force_login(self.other)
        conn = make_connection(
            self.other, item_id="old-owner", environment=ENV_PRODUCTION
        )
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            response = self.client.post(
                reverse("plaid-connection-disconnect", args=[conn.pk])
            )
            self.assertEqual(response.status_code, 404)
            self.assertEqual(self.client.get(reverse("plaid-connections")).json(), [])
        self.assertFalse(PlaidItemRemovalRequest.objects.exists())

    def test_sandbox_link_refuses_production_history_before_provider_call(self):
        self.client.force_login(self.pilot)
        make_connection(self.pilot, item_id="old-pilot", environment=ENV_PRODUCTION)
        with (
            override_settings(PLAID_ENABLED=True, PLAID_ENV="sandbox"),
            patch(
                "plaid_integration.views.PlaidGateway.from_settings",
                return_value=_FakePilotGateway(),
            ) as gateway,
        ):
            response = self.client.post(reverse("plaid-link-token"))
        self.assertEqual(response.status_code, 503)
        gateway.assert_not_called()

    def test_exchange_refuses_mixed_data_before_claim_or_provider_work(self):
        self.client.force_login(self.pilot)
        with override_settings(**production_pilot_settings(self.pilot.pk)):
            raw_handle = issue_exchange_handle(
                self.pilot, timezone.now() + timedelta(hours=1), ENV_PRODUCTION
            )
            make_connection(
                self.pilot,
                item_id="item-sandbox-appeared-0001",
                environment=ENV_SANDBOX,
            )
            with patch(
                "plaid_integration.views.PlaidGateway.from_settings",
                return_value=_ExplodingGateway(),
            ):
                response = self.client.post(
                    reverse("plaid-exchange"),
                    {
                        "public_token": "public-production-synthetic-0001",
                        "exchange_handle": raw_handle,
                    },
                    format="json",
                )

        self.assertEqual(response.status_code, status.HTTP_503_SERVICE_UNAVAILABLE)
        self.assertEqual(response.json(), {"detail": PLAID_UNAVAILABLE_DETAIL})
        self.assertEqual(
            PlaidConnection.objects.filter(environment=ENV_PRODUCTION).count(), 0
        )
        handle = PlaidExchangeHandle.objects.get(
            digest=hashlib.sha256(raw_handle.encode("ascii")).hexdigest()
        )
        self.assertIsNone(handle.consumed_at)


class WebhookEnvironmentScopingTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.pilot = get_user_model().objects.create_user(
            email="pilot-webhook@example.com", password="TestOnlyPassword123!"
        )
        cls.connection = make_connection(
            cls.pilot,
            item_id="item-production-webhook-0001",
            environment=ENV_PRODUCTION,
        )

    def _post(self, body):
        raw = json.dumps(body).encode()
        claims = VerifiedWebhookClaims(
            kid="synthetic-kid", iat=0, idempotency_key=hashlib.sha256(raw).hexdigest()
        )
        with (
            override_settings(**production_pilot_settings(self.pilot.pk)),
            patch(
                "plaid_integration.views.verify_plaid_webhook",
                return_value=claims,
            ),
        ):
            return APIClient().post(
                reverse("plaid-webhook-transactions"),
                data=raw,
                content_type="application/json",
            )

    def test_missing_production_environment_marker_fails_closed(self):
        response = self._post(
            {
                "webhook_type": "TRANSACTIONS",
                "webhook_code": "SYNC_UPDATES_AVAILABLE",
                "item_id": self.connection.item_id,
            }
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(PlaidWebhookEvent.objects.count(), 0)
        self.connection.refresh_from_db()
        self.assertFalse(self.connection.sync_due)

    def test_wrong_environment_marker_targets_nothing(self):
        response = self._post(
            {
                "webhook_type": "TRANSACTIONS",
                "webhook_code": "SYNC_UPDATES_AVAILABLE",
                "item_id": self.connection.item_id,
                "environment": "sandbox",
            }
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(PlaidWebhookEvent.objects.count(), 0)

    def test_matching_production_marker_persists_inside_the_environment(self):
        response = self._post(
            {
                "webhook_type": "TRANSACTIONS",
                "webhook_code": "SYNC_UPDATES_AVAILABLE",
                "item_id": self.connection.item_id,
                "environment": "production",
            }
        )
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(PlaidWebhookEvent.objects.count(), 1)
        self.connection.refresh_from_db()
        self.assertTrue(self.connection.sync_due)


class PlaidPreflightCommandTests(TestCase):
    def _run(self):
        out = io.StringIO()
        call_command("plaid_preflight", stdout=out)
        return json.loads(out.getvalue())

    def test_disabled_integration_fails_nonzero_with_safe_output(self):
        with self.assertRaises(CommandError):
            self._run()

    def test_ready_production_pilot_passes_without_secrets(self):
        pilot = get_user_model().objects.create_user(
            email="pilot-preflight@example.com", password="TestOnlyPassword123!"
        )
        out = io.StringIO()
        with override_settings(**production_pilot_settings(pilot.pk)):
            call_command("plaid_preflight", stdout=out)
        report = json.loads(out.getvalue())
        self.assertTrue(report["checks"]["pilot_user_active"])
        self.assertTrue(report["checks"]["one_environment_data"])
        rendered = json.dumps(report)
        self.assertNotIn("client-id-test", rendered)
        self.assertNotIn("secret-test", rendered)
        self.assertNotIn("pilot-preflight@example.com", rendered)
        self.assertNotIn(str(pilot.pk), rendered)

    def test_mixed_environment_data_fails_nonzero(self):
        pilot = get_user_model().objects.create_user(
            email="pilot-preflight-mixed@example.com",
            password="TestOnlyPassword123!",
        )
        make_connection(
            pilot, item_id="item-sandbox-preflight-0001", environment=ENV_SANDBOX
        )
        out = io.StringIO()
        with override_settings(**production_pilot_settings(pilot.pk)):
            with self.assertRaises(CommandError):
                call_command("plaid_preflight", stdout=out)
        report = json.loads(out.getvalue())
        self.assertFalse(report["checks"]["one_environment_data"])


class ProductionPilotCapConcurrencyTests(TransactionTestCase):
    """Real-PostgreSQL proof that the Production item cap is atomic.

    Two threads race two different item ids against ``PLAID_PILOT_ITEM_LIMIT``
    of 1. The owner-row lock serializes them so exactly one create commits and
    the other observes the cap and refuses. Both threads close their own
    thread-local database connections in ``finally`` so no leaked connection
    outlives the test.
    """

    def test_two_new_items_at_cap_one_create_one_refusal(self):
        pilot = get_user_model().objects.create_user(
            email="pilot-cap-concurrency@example.com",
            password="TestOnlyPassword123!",
        )
        barrier = threading.Barrier(2, timeout=15)
        outcomes = []
        errors = []

        def attempt(item_id):
            try:
                barrier.wait()
                result = persist_exchange_connection(
                    pilot,
                    item_id,
                    "Synthetic Pilot Bank",
                    f"key-a:{item_id}",
                    "key-a",
                    ENV_PRODUCTION,
                )
                outcomes.append("created" if result.created else "healed")
            except PlaidPilotRefused:
                outcomes.append("refused")
            except Exception as exc:  # pragma: no cover - failure path
                errors.append(exc)
            finally:
                connections.close_all()

        threads = [
            threading.Thread(target=attempt, args=(f"item-production-race-000{i}",))
            for i in range(2)
        ]
        with override_settings(**production_pilot_settings(pilot.pk)):
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(timeout=30)

        self.assertFalse(errors)
        self.assertEqual(len(outcomes), 2)
        self.assertEqual(sorted(outcomes), ["created", "refused"])
        self.assertEqual(
            PlaidConnection.objects.filter(environment=ENV_PRODUCTION).count(), 1
        )
