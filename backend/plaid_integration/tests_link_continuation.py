"""OAuth continuation tests with synthetic sessions and an offline Plaid SDK."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from unittest.mock import Mock, patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.db import connections
from django.test import TransactionTestCase, override_settings
from django.utils import timezone
from plaid.model.products import Products
from rest_framework.test import APIClient, APITestCase

from plaid_integration.models import PlaidExchangeHandle, PlaidLinkContinuation
from plaid_integration.services import (
    ENV_PRODUCTION,
    claim_exchange_handle,
    cleanup_plaid_state,
    complete_connection_update,
    disconnect_connection,
    has_open_exchange_handle,
)
from plaid_integration.tests_link_token import FakePlaidApi, gateway_for
from plaid_integration.tests_production_pilot import (
    REDIRECT_URI,
    make_connection,
    production_pilot_settings,
)


class LinkContinuationTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = get_user_model().objects.create_user(email="pilot@example.com")
        cls.other = get_user_model().objects.create_user(email="other@example.com")

    def setUp(self):
        self.enterContext(override_settings(**production_pilot_settings(self.owner.pk)))
        self.client.force_login(self.owner)
        self.api = FakePlaidApi()
        self.gateway = self.enterContext(
            patch(
                "plaid_integration.views.PlaidGateway.from_settings",
                return_value=gateway_for(self.api),
            )
        )
        self.flow = str(uuid4())

    def post(self, path, *, client=None, **headers):
        options = {
            "secure": True,
            "HTTP_HOST": "pilot.mohr.example",
            "HTTP_X_MOHR_PLAID_FLOW": self.flow,
            **headers,
        }
        return (client or self.client).post(
            f"/api/plaid/{path}/", {}, format="json", **options
        )

    def start(self, connection=None):
        prefix = "" if connection is None else f"connections/{connection.pk}/"
        response = self.post(prefix + "link-token")
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response.get("Cache-Control", ""))
        return response.json()

    def test_resume_returns_the_same_link_token_once_and_rotates_the_handle(self):
        issued = self.start()
        self.assertEqual(self.api.calls[0][0].redirect_uri, REDIRECT_URI)
        self.assertEqual(self.api.calls[0][0].products, [Products("transactions")])
        self.assertEqual(
            self.api.calls[0][0].webhook,
            "https://pilot.mohr.example/api/plaid/webhooks/transactions/",
        )
        response = self.post("link-resume")
        self.assertEqual(response.status_code, 200)
        self.assertIn("no-store", response["Cache-Control"])
        resumed = response.json()
        new_handle = resumed.pop("exchange_handle")
        original_handle = issued.pop("exchange_handle")
        self.assertEqual(
            resumed, {**issued, "environment": "production", "connection_id": None}
        )
        self.assertNotEqual(new_handle, original_handle)
        self.assertEqual(self.post("link-resume").status_code, 404)
        self.assertEqual(self.gateway.call_count, 1)
        self.assertFalse(
            claim_exchange_handle(self.owner, original_handle, ENV_PRODUCTION)
        )
        self.assertTrue(claim_exchange_handle(self.owner, new_handle, ENV_PRODUCTION))
        self.assertFalse(claim_exchange_handle(self.owner, new_handle, ENV_PRODUCTION))

    def test_only_ciphertext_and_digests_are_stored_and_resume_erases_ciphertext(self):
        issued = self.start()
        row = PlaidLinkContinuation.objects.get()
        self.assertTrue(row.link_token_encrypted)
        persisted = repr(
            (
                PlaidLinkContinuation.objects.values().get(),
                PlaidExchangeHandle.objects.values().get(),
                dict(self.client.session),
            )
        )
        for secret in (
            issued["link_token"],
            issued["exchange_handle"],
            self.flow,
            self.client.session.session_key,
        ):
            self.assertNotIn(secret, persisted)
        self.assertEqual(self.post("link-resume").status_code, 200)
        row.refresh_from_db()
        self.assertIsNone(row.link_token_encrypted)
        self.assertEqual(self.post("link-cancel").status_code, 204)
        self.assertFalse(PlaidLinkContinuation.objects.exists())

    def test_cancel_after_resume_releases_only_that_lease(self):
        self.start()
        handle = self.post("link-resume").json()["exchange_handle"]
        self.assertEqual(
            self.post("link-cancel", HTTP_X_MOHR_PLAID_FLOW=str(uuid4())).status_code,
            204,
        )
        self.assertTrue(has_open_exchange_handle(self.owner, ENV_PRODUCTION))
        self.assertEqual(self.post("link-cancel").status_code, 204)
        self.assertEqual(self.post("link-cancel").status_code, 204)
        self.assertFalse(claim_exchange_handle(self.owner, handle, ENV_PRODUCTION))
        self.assertFalse(has_open_exchange_handle(self.owner, ENV_PRODUCTION))
        self.flow = str(uuid4())
        self.start()
        self.assertEqual(self.gateway.call_count, 2)

    def test_direct_exchange_removes_the_unused_continuation(self):
        issued = self.start()
        self.assertTrue(
            claim_exchange_handle(self.owner, issued["exchange_handle"], ENV_PRODUCTION)
        )
        self.assertEqual(self.post("link-resume").status_code, 404)
        self.assertFalse(PlaidLinkContinuation.objects.exists())

    def test_broken_ciphertext_does_not_expose_secrets_or_prevent_cancel(self):
        self.start()
        PlaidLinkContinuation.objects.update(link_token_encrypted="unusable-ciphertext")
        response = self.post("link-resume")
        self.assertEqual(response.status_code, 404)
        self.assertNotIn(b"unusable-ciphertext", response.content)
        self.assertTrue(has_open_exchange_handle(self.owner, ENV_PRODUCTION))
        self.assertEqual(self.post("link-cancel").status_code, 204)
        self.assertFalse(has_open_exchange_handle(self.owner, ENV_PRODUCTION))
        self.assertEqual(self.gateway.call_count, 1)

    def test_update_success_and_disconnect_revoke_unused_returns(self):
        conn = make_connection(self.owner, item_id="repair", environment=ENV_PRODUCTION)
        self.start(conn)
        fake = Mock()
        fake.get_item.return_value.has_error = False
        self.assertFalse(complete_connection_update(conn, gateway=fake).blocked)
        self.assertFalse(PlaidLinkContinuation.objects.exists())
        self.assertEqual(self.post("link-resume").status_code, 404)
        self.flow = str(uuid4())
        self.start(conn)
        disconnect_connection(conn, gateway=fake)
        self.assertFalse(PlaidLinkContinuation.objects.exists())
        self.assertEqual(self.post("link-resume").status_code, 404)

    def test_sandbox_with_a_loopback_redirect_supports_return_and_rejects_reused_nonce(
        self,
    ):
        with override_settings(
            PLAID_ENV="sandbox",
            PLAID_REDIRECT_URI="https://localhost/connections",
            ALLOWED_HOSTS=["localhost"],
        ):
            start = self.post("link-token", HTTP_HOST="localhost")
            self.assertEqual(start.status_code, 200)
            second = self.post("link-token", HTTP_HOST="localhost")
            self.assertEqual(second.status_code, 400)
            resumed = self.post("link-resume", HTTP_HOST="localhost")
            self.assertEqual(resumed.status_code, 200)
            self.assertEqual(resumed.json()["environment"], "sandbox")
            self.assertEqual(resumed.json()["link_token"], start.json()["link_token"])
        self.assertEqual(self.gateway.call_count, 1)

    def test_update_at_cap_resumes_without_an_exchange_handle_or_ledger_change(self):
        conn = make_connection(
            self.owner, item_id="update-pilot", environment=ENV_PRODUCTION
        )
        before = type(conn).objects.values().get()
        issued = self.start(conn)
        self.assertEqual(self.api.calls[0][0].redirect_uri, REDIRECT_URI)
        self.assertNotIn("products", self.api.calls[0][0].to_dict())
        response = self.post("link-resume")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                **issued,
                "connection_id": conn.pk,
                "environment": "production",
                "exchange_handle": None,
            },
        )
        self.assertEqual(self.post("link-resume").status_code, 404)
        self.assertEqual(self.gateway.call_count, 1)
        self.assertFalse(PlaidExchangeHandle.objects.exists())
        self.assertEqual(type(conn).objects.values().get(), before)

    @override_settings(
        PLAID_ENV="sandbox",
        PLAID_REDIRECT_URI="http://localhost:5173/connections",
        ALLOWED_HOSTS=["localhost", "127.0.0.1"],
    )
    def test_sandbox_matching_origin_is_required_before_offering_or_minting_link(self):
        conn = make_connection(self.owner, item_id="sandbox-origin")
        with patch(
            "plaid_integration.views.decrypt_connection_access_token"
        ) as decrypt:
            for host, secure in (
                ("127.0.0.1:5173", False),
                ("localhost:8000", False),
                ("localhost:5173", True),
            ):
                headers = {"HTTP_HOST": host, "secure": secure}
                with self.subTest(host=host, secure=secure):
                    config = self.client.get("/api/plaid/configuration/", **headers)
                    self.assertFalse(config.json()["can_connect"])
                    for path in ("link-token", f"connections/{conn.pk}/link-token"):
                        self.assertEqual(self.post(path, **headers).status_code, 503)
            decrypt.assert_not_called()
        self.gateway.assert_not_called()
        self.assertFalse(PlaidExchangeHandle.objects.exists())
        config = self.client.get(
            "/api/plaid/configuration/", HTTP_HOST="localhost:5173"
        )
        self.assertTrue(config.json()["can_connect"])

    def test_configuration_does_not_offer_production_link_from_another_origin(self):
        response = self.client.get(
            "/api/plaid/configuration/", HTTP_HOST="testserver", secure=True
        )
        self.assertFalse(response.json()["can_connect"])
        self.assertIsNone(response.json()["item_limit"])

    def test_resume_and_cancel_require_the_original_session_user_environment_and_origin(
        self,
    ):
        self.start()
        for user in (self.owner, self.other):
            client = APIClient()
            client.force_login(user)
            self.assertEqual(self.post("link-resume", client=client).status_code, 404)
            self.assertEqual(self.post("link-cancel", client=client).status_code, 204)
        with override_settings(
            PLAID_ENV="sandbox",
            PLAID_REDIRECT_URI="https://localhost/connections",
            ALLOWED_HOSTS=["localhost"],
        ):
            self.assertEqual(
                self.post("link-resume", HTTP_HOST="localhost").status_code, 404
            )
            self.assertEqual(
                self.post("link-cancel", HTTP_HOST="localhost").status_code, 204
            )
        with override_settings(PLAID_ENABLED=False):
            self.assertEqual(self.post("link-resume").status_code, 503)
        self.assertEqual(self.post("link-resume", secure=False).status_code, 404)
        self.assertEqual(
            self.post("link-resume", HTTP_HOST="testserver").status_code, 404
        )
        self.assertEqual(self.post("link-resume").status_code, 200)
        self.assertEqual(self.gateway.call_count, 1)

    def test_invalid_request_fails_before_provider_work(self):
        csrf_client = APIClient(enforce_csrf_checks=True)
        csrf_client.force_login(self.owner)
        for path in ("link-token", "link-resume", "link-cancel"):
            with self.subTest(path=path):
                self.assertEqual(
                    self.client.get(f"/api/plaid/{path}/").status_code, 405
                )
                self.assertEqual(self.post(path, client=APIClient()).status_code, 401)
                self.assertEqual(self.post(path, client=csrf_client).status_code, 403)
                for value in (
                    "",
                    "client-supplied-token",
                    "00000000-0000-0000-0000-000000000000",
                ):
                    self.assertEqual(
                        self.post(path, HTTP_X_MOHR_PLAID_FLOW=value).status_code, 400
                    )
                if path != "link-token":
                    self.assertEqual(
                        self.client.post(f"/api/plaid/{path}/").status_code, 400
                    )
        self.gateway.assert_not_called()

    def test_expiration_is_bounded_and_cleanup_preserves_live_state(self):
        issued_at = timezone.now()
        with patch("django.utils.timezone.now", return_value=issued_at):
            self.start()

        until = issued_at + timedelta(minutes=30)
        self.assertEqual(PlaidLinkContinuation.objects.get().expires_at, until)
        cleanup_plaid_state(20, now=until - timedelta(seconds=1))
        self.assertTrue(PlaidLinkContinuation.objects.exists())
        with patch("django.utils.timezone.now", return_value=until):
            self.assertEqual(self.post("link-resume").status_code, 404)
        result = cleanup_plaid_state(20, now=until)
        self.assertEqual(result.exchange_handles_deleted, 1)
        self.assertFalse(PlaidLinkContinuation.objects.exists())
        self.assertFalse(PlaidExchangeHandle.objects.exists())

    def test_update_honors_shorter_expiration_and_cleans_up_without_a_handle(self):
        conn = make_connection(
            self.owner, item_id="update-pilot", environment=ENV_PRODUCTION
        )
        expires = timezone.now() + timedelta(minutes=3)
        self.api.response.expiration = expires
        self.start(conn)
        with patch("django.utils.timezone.now", return_value=expires):
            self.assertEqual(self.post("link-resume").status_code, 404)

        cleanup_plaid_state(20, now=expires)
        self.assertFalse(PlaidLinkContinuation.objects.exists())


class LinkResumeRaceTests(TransactionTestCase):
    def test_simultaneous_requests_cannot_both_receive_the_token(self):
        user = get_user_model().objects.create_user(email="race@example.com")
        self.client.force_login(user)
        headers = {
            "HTTP_HOST": "pilot.mohr.example",
            "HTTP_X_MOHR_PLAID_FLOW": str(uuid4()),
            "secure": True,
        }
        barrier = Barrier(2, timeout=10)

        def resume():
            try:
                client = APIClient()
                client.cookies.update(self.client.cookies)
                barrier.wait()
                return client.post("/api/plaid/link-resume/", **headers).status_code
            finally:
                connections.close_all()

        with (
            override_settings(**production_pilot_settings(user.pk)),
            patch(
                "plaid_integration.views.PlaidGateway.from_settings",
                return_value=gateway_for(FakePlaidApi()),
            ) as gateway,
            ThreadPoolExecutor(max_workers=2) as pool,
        ):
            response = self.client.post("/api/plaid/link-token/", **headers)
            self.assertEqual(response.status_code, 200)
            returns = [pool.submit(resume) for _ in range(2)]
            self.assertEqual(
                sorted(task.result(timeout=20) for task in returns), [200, 404]
            )
            self.assertEqual(gateway.call_count, 1)
