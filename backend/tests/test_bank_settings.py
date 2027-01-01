from pathlib import Path
from unittest import TestCase

import yaml
from cryptography.fernet import Fernet

from tests.test_settings import PRODUCTION_ENV, run_settings

BLUEPRINT = Path(__file__).resolve().parents[2] / "render.pilot.yaml"
SEED = Fernet.generate_key().decode()
PRIVATE = {
    **PRODUCTION_ENV,
    "MOHR_PRIVATE_PILOT": "True",
    "PLAID_PILOT_USER_ID": "1",
    "MOHR_PILOT_TOKEN_SEED": SEED,
    "PLAID_ENV": "production",
}
LIVE = {
    **PRIVATE,
    "PLAID_AUTO_SYNC_ENABLED": "True",
    "PLAID_ENABLED": "True",
    "PLAID_PRODUCTION_ENABLED": "True",
    "PLAID_CLIENT_ID": "synthetic-id",
    "PLAID_SECRET": "synthetic-secret",
}


class BankSettingsTests(TestCase):
    def test_free_blueprint_generates_independent_secrets_and_starts_locked(self):
        config = yaml.safe_load(BLUEPRINT.read_text())
        self.assertEqual(set(config), {"services"})
        (web,) = config["services"]
        self.assertEqual(web["plan"], "free")
        self.assertEqual(web["previews"], {"generation": "off"})
        self.assertEqual(web["autoDeployTrigger"], "checksPass")
        variables = {entry["key"]: entry for entry in web["envVars"]}
        for key in (
            "MOHR_PILOT_PASSWORD",
            "DJANGO_SECRET_KEY",
            "MOHR_PILOT_TOKEN_SEED",
        ):
            self.assertEqual(variables[key], {"key": key, "generateValue": True})
        self.assertEqual(
            variables["DATABASE_URL"], {"key": "DATABASE_URL", "sync": False}
        )
        self.assertNotEqual(web["name"], "mohr")
        self.assertEqual(
            variables["DJANGO_ALLOWED_HOSTS"]["fromService"]["name"], web["name"]
        )
        self.assertFalse(
            {"PLAID_CLIENT_ID", "PLAID_SECRET", "PLAID_TOKEN_KEYS"} & variables.keys()
        )
        settings = {
            key: entry["value"] for key, entry in variables.items() if "value" in entry
        }
        result = run_settings(
            {**PRODUCTION_ENV, **settings},
            """assert settings.MOHR_PRIVATE_PILOT
assert not settings.PLAID_ENABLED and not settings.PLAID_PRODUCTION_ENABLED
assert not settings.PLAID_AUTO_SYNC_ENABLED and settings.PLAID_TOKEN_RING is None
assert settings.AUTHENTICATION_BACKENDS[1] == 'config.pilot.PilotAuthenticationGuard'
assert settings.MIDDLEWARE[1] == 'config.pilot.PrivatePilotStaticMiddleware'
index = settings.MIDDLEWARE.index('django.contrib.auth.middleware.AuthenticationMiddleware')
assert settings.MIDDLEWARE[index+1] == 'config.pilot.PrivatePilotMiddleware'""",
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_enabled_private_site_derives_only_its_own_callback_and_key(self):
        result = run_settings(
            LIVE,
            """assert settings.PLAID_AUTO_SYNC_ENABLED
assert settings.PLAID_REDIRECT_URI == 'https://api.mohr.example/connections'
assert settings.PLAID_TOKEN_RING.primary_key_id == 'pilot-v1'""",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn(SEED, result.stdout + result.stderr)

    def test_private_site_defaults_to_one_connection_and_can_explicitly_add_banks(self):
        for limit in (None, 2, 10):
            config = (
                LIVE
                if limit is None
                else {**LIVE, "PLAID_PILOT_ITEM_LIMIT": str(limit)}
            )
            with self.subTest(limit=limit):
                result = run_settings(
                    config,
                    f"assert settings.PLAID_PILOT_ITEM_LIMIT == {limit or 1}\n"
                    "assert settings.PLAID_PILOT_USER_ID == 1",
                )
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_invalid_modes_fail_closed(self):
        for override in (
            {"MOHR_PRIVATE_PILOT": "false"},
            {
                "MOHR_PRIVATE_PILOT": "false",
                "MOHR_PILOT_TOKEN_SEED": "",
                "PLAID_TOKEN_KEYS": "ok:" + SEED,
                "PLAID_REDIRECT_URI": "https://api.mohr.example/connections",
            },
            {"PLAID_ENV": "sandbox"},
            {"DJANGO_PRODUCTION": "False"},
            {"DJANGO_ALLOWED_HOSTS": "api.mohr.example,another.mohr.example"},
            {"PLAID_PILOT_USER_ID": ""},
            {"PLAID_PILOT_ITEM_LIMIT": "0"},
            {"PLAID_PILOT_ITEM_LIMIT": "11"},
            {"MOHR_PILOT_TOKEN_SEED": "short"},
            {"PLAID_ENABLED": "False"},
            {"PLAID_PRODUCTION_ENABLED": "False"},
        ):
            with self.subTest(fields=list(override)):
                result = run_settings({**LIVE, **override})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("ImproperlyConfigured", result.stderr)
                self.assertNotIn(SEED, result.stderr)
