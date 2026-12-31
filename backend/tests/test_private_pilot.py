import os
import tempfile
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import override_settings
from rest_framework.test import APIClient, APITestCase

User = get_user_model()
EMAIL = "owner@mohr.invalid"
PASSWORD = "synthetic-pilot-password-for-tests-only"
PILOT = {
    "MOHR_PRIVATE_PILOT": True,
    "PRODUCTION": True,
    "DEBUG": False,
    "GOOGLE_AUTH_ENABLED": False,
    "PLAID_ENABLED": False,
    "PLAID_PILOT_USER_ID": 37,
    "MIDDLEWARE": [
        "config.pilot.PrivatePilotStaticMiddleware"
        if name == "whitenoise.middleware.WhiteNoiseMiddleware"
        else name
        for name in settings.MIDDLEWARE
    ],
    "AUTHENTICATION_BACKENDS": [
        "axes.backends.AxesStandaloneBackend",
        "config.pilot.PilotAuthenticationGuard",
        "django.contrib.auth.backends.ModelBackend",
    ],
}


def bootstrap(password=PASSWORD):
    output = StringIO()
    with patch.dict(os.environ, {"MOHR_PILOT_PASSWORD": password}):
        call_command("bootstrap_pilot", stdout=output, stderr=output)
    return output.getvalue()


@override_settings(**PILOT)
class PrivatePilotSetupTests(APITestCase):
    def test_creates_one_ordinary_owner_and_only_rehashes_on_rotation(self):
        self.assertEqual(bootstrap(), "")
        owner = User.objects.get()
        self.assertEqual((owner.pk, owner.email), (37, EMAIL))
        self.assertTrue(owner.is_active)
        self.assertFalse(owner.is_staff or owner.is_superuser)
        self.assertTrue(owner.check_password(PASSWORD))
        self.assertFalse(owner.get_all_permissions())
        self.client.force_login(
            owner, backend="django.contrib.auth.backends.ModelBackend"
        )
        original = owner.password
        self.assertEqual(bootstrap(), "")
        self.assertEqual(User.objects.get().password, original)
        self.assertEqual(self.client.get("/api/auth/me/").status_code, 200)

        self.assertEqual(bootstrap(PASSWORD + "-rotated"), "")
        owner.refresh_from_db()
        self.assertTrue(owner.check_password(PASSWORD + "-rotated"))
        self.assertFalse(owner.check_password(PASSWORD))
        self.assertEqual(self.client.get("/api/auth/me/").status_code, 401)

    def test_refuses_to_adopt_an_existing_user_even_on_matching_id_and_email(self):
        other = User.objects.create_user(email=EMAIL, pk=37, password="unrelated")
        with self.assertRaises(CommandError):
            bootstrap()
        self.assertEqual(User.objects.get().password, other.password)
        response = self.client.post(
            "/api/auth/login/", {"email": EMAIL, "password": "unrelated"}, format="json"
        )
        self.assertEqual(response.status_code, 401)

    def test_extra_account_or_changed_owner_prevents_password_reset(self):
        bootstrap()
        original = User.objects.get().password
        for changes in (
            {"email": "different@example.com"},
            {"is_active": False},
            {"is_staff": True},
            {"is_superuser": True},
            {"google_sub": "linked"},
        ):
            with self.subTest(changes=changes):
                User.objects.update(**changes)
                with self.assertRaises(CommandError):
                    bootstrap(PASSWORD + "-rotated")
                self.assertEqual(User.objects.get().password, original)
                User.objects.update(
                    email=EMAIL,
                    is_active=True,
                    is_staff=False,
                    is_superuser=False,
                    google_sub=None,
                )
        User.objects.create_user(email="different@example.com")
        with self.assertRaises(CommandError):
            bootstrap(PASSWORD + "-rotated")
        self.assertEqual(User.objects.get(pk=37).password, original)

    def test_requires_a_private_production_site_and_a_strong_secret(self):
        for changes in (
            {"MOHR_PRIVATE_PILOT": False},
            {"PRODUCTION": False},
            {"DEBUG": True},
            {"PLAID_PILOT_USER_ID": None},
            {"GOOGLE_AUTH_ENABLED": True},
        ):
            with self.subTest(changes=changes), override_settings(**changes):
                with self.assertRaises(CommandError):
                    bootstrap()
        for password in ("", "short", "1" * 32, "z" * 32, PASSWORD + " "):
            with self.assertRaises(CommandError) as error:
                bootstrap(password)
            if password:
                self.assertNotIn(password, str(error.exception))
        self.assertFalse(User.objects.exists())

    def test_refuses_to_reuse_another_service_secret_for_owner_sign_in(self):
        for setting in ("SECRET_KEY", "PLAID_SECRET"):
            with (
                override_settings(**{setting: PASSWORD}),
                self.assertRaises(CommandError),
            ):
                bootstrap()
        with (
            patch.dict(os.environ, {"MOHR_PILOT_TOKEN_SEED": PASSWORD}),
            self.assertRaises(CommandError),
        ):
            bootstrap()
        self.assertFalse(User.objects.exists())


@override_settings(**PILOT)
class PrivatePilotAccessTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        bootstrap()
        cls.owner = User.objects.get()

    def test_only_login_page_and_public_endpoints_are_available_before_sign_in(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            override_settings(STATIC_ROOT=Path(tmp)),
        ):
            Path(tmp, "index.html").write_text("<head></head><body>app shell</body>")
            login = self.client.get("/login")
            self.assertContains(
                login, '<meta name="mohr-private-pilot" content="true">'
            )
            self.assertEqual(login["Cache-Control"], "no-store")
            for url in ("/", "/accounts", "/connections?oauth_state_id=sensitive"):
                response = self.client.get(url)
                self.assertRedirects(response, "/login", fetch_redirect_response=False)
                self.assertEqual(response["Cache-Control"], "no-store")
                self.assertEqual(response["Referrer-Policy"], "no-referrer")
                self.assertNotIn(b"sensitive", response.content)
        self.assertEqual(self.client.get("/api/health/").json(), {"status": "ok"})
        self.assertEqual(self.client.get("/api/auth/me/").status_code, 401)
        config = self.client.get("/api/auth/google/config/").json()
        self.assertTrue(config["private_pilot"])
        self.assertFalse(config["enabled"] or config["linked"])
        for url in ("/api/accounts/", "/api/auth/export/", "/api/plaid/configuration/"):
            self.assertEqual(self.client.get(url).status_code, 401)
        webhook = "/api/plaid/webhooks/transactions/"
        self.assertEqual(self.client.get(webhook).status_code, 401)
        self.assertEqual(self.client.post(webhook, {}, format="json").status_code, 400)

    def test_signed_in_owner_can_resume_a_private_bank_connection(self):
        self.client.force_login(
            self.owner, backend="django.contrib.auth.backends.ModelBackend"
        )
        with (
            tempfile.TemporaryDirectory() as tmp,
            override_settings(STATIC_ROOT=Path(tmp)),
        ):
            Path(tmp, "index.html").write_text("<head></head><body>app shell</body>")
            response = self.client.get("/connections?oauth_state_id=synthetic")
            self.assertContains(
                response, '<meta name="mohr-private-pilot" content="true">'
            )
            self.assertEqual(response["Cache-Control"], "no-store")
            self.assertEqual(response["Referrer-Policy"], "strict-origin")
            self.assertNotIn(b"synthetic", response.content)

    def test_static_files_cannot_serve_the_unmarked_public_app_shell(self):
        with (
            tempfile.TemporaryDirectory() as tmp,
            override_settings(STATIC_ROOT=Path(tmp), WHITENOISE_AUTOREFRESH=False),
        ):
            Path(tmp, "index.html").write_text("public app shell")
            Path(tmp, "app.js").write_text("script")
            for suffix in ("", ".gz", ".br"):
                response = self.client.get("/static/index.html" + suffix)
                self.assertEqual(response.status_code, 404)
            asset = self.client.get("/static/app.js")
            self.assertEqual(asset.status_code, 200)
            self.assertEqual(b"".join(asset.streaming_content), b"script")

    def test_owner_uses_normal_csrf_protected_password_login_and_logout(self):
        client = APIClient(enforce_csrf_checks=True)
        credentials = {"email": EMAIL, "password": PASSWORD}
        self.assertEqual(
            client.post("/api/auth/login/", credentials, format="json").status_code, 403
        )
        client.get("/api/auth/csrf/")
        response = client.post(
            "/api/auth/login/",
            credentials,
            format="json",
            HTTP_X_CSRFTOKEN=client.cookies["csrftoken"].value,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(client.get("/api/auth/me/").json()["email"], EMAIL)
        self.assertEqual(client.get("/api/accounts/").status_code, 200)
        response = client.post(
            "/api/auth/logout/", HTTP_X_CSRFTOKEN=client.cookies["csrftoken"].value
        )
        self.assertEqual(response.status_code, 204)
        self.assertEqual(client.get("/api/auth/me/").status_code, 401)

    def test_repeated_bad_passwords_still_lock_out_the_owner(self):
        for password in ["wrong"] * 5 + [PASSWORD]:
            response = self.client.post(
                "/api/auth/login/",
                {"email": EMAIL, "password": password},
                format="json",
            )
        self.assertEqual(response.status_code, 429)
        self.assertNotIn("_auth_user_id", self.client.session)

    def test_no_registration_demo_admin_or_google_routes_even_for_owner(self):
        for signed_in in (False, True):
            if signed_in:
                self.client.force_login(
                    self.owner, backend="django.contrib.auth.backends.ModelBackend"
                )
            for url in (
                "/register",
                "/demo",
                "/demo/accounts",
                "/admin/login/",
                "/api/auth/google/callback/?code=synthetic",
            ):
                self.assertEqual(self.client.get(url).status_code, 404)
            for url in ("/api/auth/register/", "/api/auth/google/start/"):
                response = self.client.post(
                    url,
                    {"email": "other@example.com", "password": PASSWORD},
                    format="json",
                )
                self.assertEqual(response.status_code, 404)
        self.assertEqual(User.objects.count(), 1)

    def test_another_users_valid_password_and_existing_session_are_denied(self):
        other = User.objects.create_user(email="other@example.com", password=PASSWORD)
        response = self.client.post(
            "/api/auth/login/",
            {"email": other.email, "password": PASSWORD},
            format="json",
        )
        self.assertEqual(response.status_code, 401)
        self.assertNotIn("_auth_user_id", self.client.session)
        self.client.force_login(
            other, backend="django.contrib.auth.backends.ModelBackend"
        )
        self.assertEqual(self.client.get("/api/auth/me/").status_code, 401)
        self.assertEqual(self.client.get("/api/accounts/").status_code, 401)
        self.assertNotIn("_auth_user_id", self.client.session)

    @override_settings(PLAID_PILOT_USER_ID=38)
    def test_owner_id_change_revokes_access_and_does_not_create_another_user(self):
        with self.assertRaises(CommandError):
            bootstrap()
        self.assertEqual(User.objects.count(), 1)
        self.client.force_login(
            self.owner, backend="django.contrib.auth.backends.ModelBackend"
        )
        self.assertEqual(self.client.get("/api/auth/me/").status_code, 401)
