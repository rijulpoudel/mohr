import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path
from unittest import TestCase

from cryptography.fernet import Fernet

PLAID_TEST_KEYS = [Fernet.generate_key().decode() for _ in range(2)]
PLAID_VALID_TOKEN_KEYS = f"key-a:{PLAID_TEST_KEYS[0]},key-b:{PLAID_TEST_KEYS[1]}"
PLAID_ENABLED_ENV = {
    "PLAID_ENABLED": "True",
    "PLAID_ENV": "sandbox",
    "PLAID_CLIENT_ID": "settings-test-client-id",
    "PLAID_SECRET": "settings-test-secret",
    "PLAID_TOKEN_KEYS": PLAID_VALID_TOKEN_KEYS,
}

BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

DUMMY_SECRET_KEY = "django-insecure-settings-test-key"

SCRIPT_TEMPLATE = textwrap.dedent(
    """\
    import json
    import os

    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

    import config.settings as settings

    {body}
    """
)

PRODUCTION_ENV = {
    "DJANGO_PRODUCTION": "True",
    "DJANGO_DEBUG": "False",
    "DJANGO_ALLOWED_HOSTS": "api.mohr.example",
    "DJANGO_CSRF_TRUSTED_ORIGINS": "https://api.mohr.example",
    "DATABASE_URL": (
        "postgres://mohr:settings-test-pass@neon.example:5432/mohr?sslmode=require"
    ),
}

COMPONENT_ENV = {
    "DJANGO_PRODUCTION": "False",
    "DJANGO_DEBUG": "False",
    "DJANGO_ALLOWED_HOSTS": "localhost,127.0.0.1",
    "DJANGO_CSRF_TRUSTED_ORIGINS": "",
    "DATABASE_URL": "",
    "POSTGRES_DB": "mohr",
    "POSTGRES_USER": "postgres",
    "POSTGRES_PASSWORD": "settings-test-pass",
    "POSTGRES_HOST": "localhost",
    "POSTGRES_PORT": "5432",
}

DUMP_PRODUCTION = textwrap.dedent(
    """\
    print(
        json.dumps(
            {
                "allowed_hosts": settings.ALLOWED_HOSTS,
                "csrf_trusted_origins": settings.CSRF_TRUSTED_ORIGINS,
                "db_engine": settings.DATABASES["default"]["ENGINE"],
                "db_sslmode": settings.DATABASES["default"]
                .get("OPTIONS", {})
                .get("sslmode"),
                "secure_proxy_ssl_header": settings.SECURE_PROXY_SSL_HEADER,
                "secure_ssl_redirect": settings.SECURE_SSL_REDIRECT,
                "session_cookie_secure": settings.SESSION_COOKIE_SECURE,
                "csrf_cookie_secure": settings.CSRF_COOKIE_SECURE,
                "csrf_cookie_httponly": settings.CSRF_COOKIE_HTTPONLY,
                "hsts_seconds": settings.SECURE_HSTS_SECONDS,
                "hsts_include_subdomains": settings.SECURE_HSTS_INCLUDE_SUBDOMAINS,
                "hsts_preload": settings.SECURE_HSTS_PRELOAD,
                "db_conn_max_age": settings.DATABASES["default"].get(
                    "CONN_MAX_AGE"
                ),
                "db_conn_health_checks": settings.DATABASES["default"].get(
                    "CONN_HEALTH_CHECKS"
                ),
                "debug": settings.DEBUG,
            }
        )
    )
    """
)

DUMP_STATIC_CONFIG = textwrap.dedent(
    """\
    print(
        json.dumps(
            {
                "static_url": settings.STATIC_URL,
                "static_root": str(settings.STATIC_ROOT),
                "middleware": settings.MIDDLEWARE,
                "staticfiles_storage": settings.STORAGES["staticfiles"][
                    "BACKEND"
                ],
                "default_storage": settings.STORAGES["default"]["BACKEND"],
                "secure_redirect_exempt": getattr(
                    settings, "SECURE_REDIRECT_EXEMPT", None
                ),
                "whitenoise_autorefresh": getattr(
                    settings, "WHITENOISE_AUTOREFRESH", None
                ),
            }
        )
    )
    """
)

DUMP_NON_PRODUCTION = textwrap.dedent(
    """\
    print(
        json.dumps(
            {
                "databases": settings.DATABASES,
                "secure_ssl_redirect": getattr(
                    settings, "SECURE_SSL_REDIRECT", False
                ),
                "secure_proxy_ssl_header": getattr(
                    settings, "SECURE_PROXY_SSL_HEADER", None
                ),
                "session_cookie_secure": getattr(
                    settings, "SESSION_COOKIE_SECURE", False
                ),
                "csrf_cookie_secure": getattr(
                    settings, "CSRF_COOKIE_SECURE", False
                ),
                "hsts_seconds": getattr(settings, "SECURE_HSTS_SECONDS", 0),
                "conn_max_age": getattr(settings, "CONN_MAX_AGE", 0),
                "conn_health_checks": getattr(
                    settings, "CONN_HEALTH_CHECKS", False
                ),
                "csrf_cookie_httponly": settings.CSRF_COOKIE_HTTPONLY,
            }
        )
    )
    """
)

DUMP_PLAID_DISABLED = textwrap.dedent(
    """\
    print(
        json.dumps(
            {
                "plaid_enabled": getattr(settings, "PLAID_ENABLED", None),
                "plaid_env": getattr(settings, "PLAID_ENV", None),
                "plaid_token_ring": getattr(settings, "PLAID_TOKEN_RING", None),
            }
        )
    )
    """
)

DUMP_PLAID_ENABLED = textwrap.dedent(
    """\
    print(
        json.dumps(
            {
                "plaid_enabled": settings.PLAID_ENABLED,
                "plaid_env": settings.PLAID_ENV,
                "client_id_set": bool(settings.PLAID_CLIENT_ID),
                "secret_set": bool(settings.PLAID_SECRET),
                "key_ids": settings.PLAID_TOKEN_RING.key_ids(),
                "primary_key_id": settings.PLAID_TOKEN_RING.primary_key_id,
            }
        )
    )
    """
)


DUMP_PLAID_INBOX = textwrap.dedent(
    """\
    print(
        json.dumps(
            {
                "cap": settings.PLAID_WEBHOOK_INBOX_CAP,
                "retention_days": settings.PLAID_WEBHOOK_PROCESSED_RETENTION_DAYS,
            }
        )
    )
    """
)

# Synthetic production-pilot configuration. The pilot user id and redirect
# host are fabricated for tests only; no real identity or provider value is
# used anywhere in this file.
PLAID_PILOT_ENV = {
    **PLAID_ENABLED_ENV,
    "PLAID_ENV": "production",
    "PLAID_PRODUCTION_ENABLED": "True",
    "DJANGO_PRODUCTION": "True",
    "DJANGO_DEBUG": "False",
    "DJANGO_ALLOWED_HOSTS": "pilot.mohr.example",
    "DJANGO_CSRF_TRUSTED_ORIGINS": "https://pilot.mohr.example",
    "DATABASE_URL": (
        "postgres://mohr:settings-test-pass@pilot.example:5432/mohr?sslmode=require"
    ),
    "PLAID_REDIRECT_URI": "https://pilot.mohr.example/connections",
    "PLAID_PILOT_USER_ID": "7",
}

DUMP_PLAID_PILOT = textwrap.dedent(
    """\
    print(
        json.dumps(
            {
                "plaid_enabled": settings.PLAID_ENABLED,
                "environment": settings.PLAID_ENV,
                "production_enabled": settings.PLAID_PRODUCTION_ENABLED,
                "redirect_uri": settings.PLAID_REDIRECT_URI,
                "pilot_user_id": settings.PLAID_PILOT_USER_ID,
                "item_limit": settings.PLAID_PILOT_ITEM_LIMIT,
            }
        )
    )
    """
)


DUMP_GOOGLE_DISABLED = textwrap.dedent(
    """\
    print(
        json.dumps(
            {
                "enabled": getattr(settings, "GOOGLE_AUTH_ENABLED", None),
                "client_id": getattr(settings, "GOOGLE_CLIENT_ID", None),
                "redirect_uri": getattr(settings, "GOOGLE_REDIRECT_URI", None),
            }
        )
    )
    """
)

DUMP_GOOGLE_ENABLED = textwrap.dedent(
    """\
    print(
        json.dumps(
            {
                "enabled": settings.GOOGLE_AUTH_ENABLED,
                "client_id_set": bool(settings.GOOGLE_CLIENT_ID),
                "secret_set": bool(settings.GOOGLE_CLIENT_SECRET),
                "redirect_uri": settings.GOOGLE_REDIRECT_URI,
                "session_engine": settings.SESSION_ENGINE,
            }
        )
    )
    """
)


def run_settings(env_overrides, body="pass"):
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": os.path.expanduser("~"),
        "PYTHONPATH": BACKEND_DIR,
        "DJANGO_SETTINGS_MODULE": "config.settings",
        "DJANGO_SECRET_KEY": DUMMY_SECRET_KEY,
        **COMPONENT_ENV,
    }
    env.update(env_overrides)
    return subprocess.run(
        [sys.executable, "-c", SCRIPT_TEMPLATE.format(body=body)],
        env=env,
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
    )


class ProductionSettingsTests(TestCase):
    def test_production_enables_security_flags_and_parses_settings(self):
        result = run_settings(PRODUCTION_ENV, body=DUMP_PRODUCTION)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["allowed_hosts"], ["api.mohr.example"])
        self.assertEqual(payload["csrf_trusted_origins"], ["https://api.mohr.example"])
        self.assertEqual(payload["db_engine"], "django.db.backends.postgresql")
        self.assertEqual(payload["db_sslmode"], "require")
        self.assertEqual(
            payload["secure_proxy_ssl_header"],
            ["HTTP_X_FORWARDED_PROTO", "https"],
        )
        self.assertIs(payload["secure_ssl_redirect"], True)
        self.assertIs(payload["session_cookie_secure"], True)
        self.assertIs(payload["csrf_cookie_secure"], True)
        self.assertIs(payload["csrf_cookie_httponly"], False)
        self.assertEqual(payload["hsts_seconds"], 3600)
        self.assertIs(payload["hsts_include_subdomains"], False)
        self.assertIs(payload["hsts_preload"], False)
        self.assertEqual(payload["db_conn_max_age"], 60)
        self.assertIs(payload["db_conn_health_checks"], True)

        combined_output = result.stdout + result.stderr
        self.assertNotIn("settings-test-pass", combined_output)
        self.assertNotIn("postgres://", combined_output)

    def test_production_rejects_debug_true(self):
        env = {**PRODUCTION_ENV, "DJANGO_DEBUG": "True"}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("DJANGO_DEBUG must be False", result.stderr)

    def test_production_rejects_empty_allowed_hosts(self):
        env = {**PRODUCTION_ENV, "DJANGO_ALLOWED_HOSTS": ""}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("must list every allowed host", result.stderr)

    def test_production_rejects_wildcard_allowed_host(self):
        env = {**PRODUCTION_ENV, "DJANGO_ALLOWED_HOSTS": "*"}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("must not contain", result.stderr)

    def test_production_rejects_subdomain_wildcard_allowed_host(self):
        env = {**PRODUCTION_ENV, "DJANGO_ALLOWED_HOSTS": ".mohr.example"}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("begin with '.'", result.stderr)
        self.assertNotIn(".mohr.example", result.stderr)

    def test_production_rejects_insecure_csrf_trusted_origin(self):
        env = {
            **PRODUCTION_ENV,
            "DJANGO_CSRF_TRUSTED_ORIGINS": "http://mohr.example",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("must start with 'https://'", result.stderr)
        self.assertNotIn("http://mohr.example", result.stderr)

    def test_production_rejects_wildcard_csrf_trusted_origin(self):
        env = {
            **PRODUCTION_ENV,
            "DJANGO_CSRF_TRUSTED_ORIGINS": "https://*.mohr.example",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("must not contain '*'", result.stderr)
        self.assertNotIn("https://*.mohr.example", result.stderr)

    def test_production_rejects_missing_database_url(self):
        env = {**PRODUCTION_ENV, "DATABASE_URL": ""}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("DATABASE_URL is required", result.stderr)

    def test_production_rejects_database_url_without_sslmode(self):
        env = {
            **PRODUCTION_ENV,
            "DATABASE_URL": (
                "postgres://mohr:settings-test-pass@neon.example:5432/mohr"
            ),
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("sslmode=require", result.stderr)

    def test_production_rejects_non_postgres_database_url(self):
        env = {
            **PRODUCTION_ENV,
            "DATABASE_URL": ("mysql://mohr:settings-test-pass@neon.example:5432/mohr"),
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("must point to a PostgreSQL database", result.stderr)
        self.assertNotIn("mysql://", result.stderr)
        self.assertNotIn("settings-test-pass", result.stderr)

    def test_production_uses_absolute_static_url_and_static_root(self):
        result = run_settings(PRODUCTION_ENV, body=DUMP_STATIC_CONFIG)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["static_url"], "/static/")
        self.assertEqual(payload["static_root"], str(Path(BACKEND_DIR) / "staticfiles"))

    def test_production_places_whitenoise_after_security_middleware(self):
        result = run_settings(PRODUCTION_ENV, body=DUMP_STATIC_CONFIG)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(
            payload["middleware"].index("whitenoise.middleware.WhiteNoiseMiddleware"),
            payload["middleware"].index("django.middleware.security.SecurityMiddleware")
            + 1,
        )

    def test_production_uses_compressed_staticfiles_storage(self):
        result = run_settings(PRODUCTION_ENV, body=DUMP_STATIC_CONFIG)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(
            payload["staticfiles_storage"],
            "whitenoise.storage.CompressedStaticFilesStorage",
        )
        self.assertEqual(
            payload["default_storage"],
            "django.core.files.storage.FileSystemStorage",
        )

    def test_production_does_not_use_whitenoise_autorefresh(self):
        result = run_settings(PRODUCTION_ENV, body=DUMP_STATIC_CONFIG)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIs(payload["whitenoise_autorefresh"], False)

    def test_production_exempts_health_check_from_ssl_redirect(self):
        result = run_settings(PRODUCTION_ENV, body=DUMP_STATIC_CONFIG)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIn(r"^api/health/$", payload["secure_redirect_exempt"])


class NonProductionSettingsTests(TestCase):
    def test_component_based_database_config_remains_correct(self):
        result = run_settings(COMPONENT_ENV, body=DUMP_NON_PRODUCTION)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(
            payload["databases"]["default"],
            {
                "ENGINE": "django.db.backends.postgresql",
                "NAME": "mohr",
                "USER": "postgres",
                "PASSWORD": "settings-test-pass",
                "HOST": "localhost",
                "PORT": "5432",
            },
        )
        self.assertNotIn("CONN_MAX_AGE", payload["databases"]["default"])
        self.assertNotIn("CONN_HEALTH_CHECKS", payload["databases"]["default"])
        self.assertIs(payload["secure_ssl_redirect"], False)
        self.assertIsNone(payload["secure_proxy_ssl_header"])
        self.assertIs(payload["session_cookie_secure"], False)
        self.assertIs(payload["csrf_cookie_secure"], False)
        self.assertEqual(payload["hsts_seconds"], 0)
        self.assertEqual(payload["conn_max_age"], 0)
        self.assertIs(payload["conn_health_checks"], False)

    def test_non_production_uses_absolute_static_url_and_static_root(self):
        result = run_settings(COMPONENT_ENV, body=DUMP_STATIC_CONFIG)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["static_url"], "/static/")
        self.assertEqual(payload["static_root"], str(Path(BACKEND_DIR) / "staticfiles"))

    def test_non_production_places_whitenoise_after_security_middleware(self):
        result = run_settings(COMPONENT_ENV, body=DUMP_STATIC_CONFIG)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(
            payload["middleware"].index("whitenoise.middleware.WhiteNoiseMiddleware"),
            payload["middleware"].index("django.middleware.security.SecurityMiddleware")
            + 1,
        )

    def test_non_production_uses_compressed_staticfiles_storage(self):
        result = run_settings(COMPONENT_ENV, body=DUMP_STATIC_CONFIG)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(
            payload["staticfiles_storage"],
            "whitenoise.storage.CompressedStaticFilesStorage",
        )

    def test_non_production_uses_whitenoise_autorefresh(self):
        result = run_settings(COMPONENT_ENV, body=DUMP_STATIC_CONFIG)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIs(payload["whitenoise_autorefresh"], True)

    def test_non_production_does_not_exempt_health_check_from_ssl_redirect(self):
        result = run_settings(COMPONENT_ENV, body=DUMP_STATIC_CONFIG)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIsNone(payload["secure_redirect_exempt"])

    def test_csrf_cookie_is_not_httponly(self):
        body = textwrap.dedent(
            """\
            print(json.dumps({"csrf_cookie_httponly": settings.CSRF_COOKIE_HTTPONLY}))
            """
        )
        result = run_settings(COMPONENT_ENV, body=body)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIs(payload["csrf_cookie_httponly"], False)

    def test_non_production_allows_database_url_without_forced_security(self):
        env = {
            "DJANGO_PRODUCTION": "False",
            "DJANGO_ALLOWED_HOSTS": "localhost",
            "DATABASE_URL": (
                "postgres://mohr:settings-test-pass@neon.example:5432/mohr"
                "?sslmode=require"
            ),
        }
        body = textwrap.dedent(
            """\
            print(
                json.dumps(
                    {
                        "db_engine": settings.DATABASES["default"]["ENGINE"],
                        "db_sslmode": settings.DATABASES["default"]
                        .get("OPTIONS", {})
                        .get("sslmode"),
                        "secure_ssl_redirect": getattr(
                            settings, "SECURE_SSL_REDIRECT", False
                        ),
                    }
                )
            )
            """
        )
        result = run_settings(env, body=body)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["db_engine"], "django.db.backends.postgresql")
        self.assertEqual(payload["db_sslmode"], "require")
        self.assertIs(payload["secure_ssl_redirect"], False)


class PlaidSettingsTests(TestCase):
    def test_plaid_disabled_is_default_and_requires_no_credentials(self):
        result = run_settings({}, body=DUMP_PLAID_DISABLED)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIs(payload["plaid_enabled"], False)
        self.assertEqual(payload["plaid_env"], "sandbox")
        self.assertIsNone(payload["plaid_token_ring"])

    def test_plaid_disabled_ignores_incomplete_or_foreign_credentials(self):
        env = {
            "PLAID_ENABLED": "",
            "PLAID_ENV": "production",
            "PLAID_CLIENT_ID": "",
            "PLAID_SECRET": "",
            "PLAID_TOKEN_KEYS": "",
        }
        result = run_settings(env, body=DUMP_PLAID_DISABLED)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIs(payload["plaid_enabled"], False)
        self.assertIsNone(payload["plaid_token_ring"])

    def test_plaid_enabled_accepts_complete_sandbox_configuration(self):
        result = run_settings(PLAID_ENABLED_ENV, body=DUMP_PLAID_ENABLED)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIs(payload["plaid_enabled"], True)
        self.assertEqual(payload["plaid_env"], "sandbox")
        self.assertIs(payload["client_id_set"], True)
        self.assertIs(payload["secret_set"], True)
        self.assertEqual(payload["key_ids"], ["key-a", "key-b"])
        self.assertEqual(payload["primary_key_id"], "key-a")

        combined_output = result.stdout + result.stderr
        for key in PLAID_TEST_KEYS:
            self.assertNotIn(key, combined_output)
        self.assertNotIn("settings-test-client-id", combined_output)
        self.assertNotIn("settings-test-secret", combined_output)

    def test_plaid_enabled_rejects_unknown_environment(self):
        env = {**PLAID_ENABLED_ENV, "PLAID_ENV": "development"}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("PLAID_ENV must be exactly", result.stderr)
        self.assertNotIn("development", result.stderr)

    def test_plaid_enabled_rejects_empty_client_id(self):
        env = {**PLAID_ENABLED_ENV, "PLAID_CLIENT_ID": ""}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("PLAID_CLIENT_ID must be non-empty", result.stderr)

    def test_plaid_enabled_rejects_empty_secret(self):
        env = {**PLAID_ENABLED_ENV, "PLAID_SECRET": ""}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("PLAID_SECRET must be non-empty", result.stderr)

    def test_plaid_enabled_rejects_whitespace_only_client_id(self):
        env = {**PLAID_ENABLED_ENV, "PLAID_CLIENT_ID": " \t "}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("PLAID_CLIENT_ID must be non-empty", result.stderr)
        self.assertNotIn("\t", result.stderr)

    def test_plaid_enabled_rejects_whitespace_only_secret(self):
        env = {**PLAID_ENABLED_ENV, "PLAID_SECRET": " \t "}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("PLAID_SECRET must be non-empty", result.stderr)
        self.assertNotIn("\t", result.stderr)

    def test_plaid_enabled_preserves_exact_non_empty_credential_strings(self):
        env = {
            **PLAID_ENABLED_ENV,
            "PLAID_CLIENT_ID": "  exact-client-id  ",
            "PLAID_SECRET": "  exact-secret  ",
        }
        body = textwrap.dedent(
            """\
            print(
                json.dumps(
                    {
                        "client_id": settings.PLAID_CLIENT_ID,
                        "secret": settings.PLAID_SECRET,
                    }
                )
            )
            """
        )
        result = run_settings(env, body=body)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["client_id"], "  exact-client-id  ")
        self.assertEqual(payload["secret"], "  exact-secret  ")

    def test_plaid_enabled_rejects_empty_token_keys(self):
        env = {**PLAID_ENABLED_ENV, "PLAID_TOKEN_KEYS": ""}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("PLAID_TOKEN_KEYS", result.stderr)

    def test_plaid_enabled_rejects_malformed_token_keys(self):
        env = {**PLAID_ENABLED_ENV, "PLAID_TOKEN_KEYS": "key-a"}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("PLAID_TOKEN_KEYS", result.stderr)

    def test_plaid_enabled_rejects_duplicate_key_ids(self):
        env = {
            **PLAID_ENABLED_ENV,
            "PLAID_TOKEN_KEYS": (
                f"key-a:{PLAID_TEST_KEYS[0]},key-a:{PLAID_TEST_KEYS[1]}"
            ),
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("duplicate key id", result.stderr)

    def test_plaid_enabled_rejects_unsafe_key_id(self):
        env = {
            **PLAID_ENABLED_ENV,
            "PLAID_TOKEN_KEYS": f"bad id!:{PLAID_TEST_KEYS[0]}",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("unsafe key id", result.stderr)
        self.assertNotIn("bad id!", result.stderr)

    def test_plaid_enabled_rejects_invalid_fernet_key(self):
        env = {
            **PLAID_ENABLED_ENV,
            "PLAID_TOKEN_KEYS": "key-a:not-a-fernet-key",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("invalid Fernet key", result.stderr)
        self.assertNotIn("not-a-fernet-key", result.stderr)


class PlaidProductionPilotSettingsTests(TestCase):
    """Production Plaid is a separate, default-off, explicitly authorized pilot."""

    def test_production_pilot_requires_production_enabled_flag(self):
        env = {**PLAID_PILOT_ENV, "PLAID_PRODUCTION_ENABLED": "False"}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("PLAID_PRODUCTION_ENABLED must be True", result.stderr)
        combined = result.stdout + result.stderr
        self.assertNotIn("pilot.mohr.example", combined)
        self.assertNotIn("settings-test-pass", combined)

    def test_production_pilot_requires_django_production(self):
        env = {**PLAID_PILOT_ENV, "DJANGO_PRODUCTION": "False"}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("DJANGO_PRODUCTION must be True", result.stderr)

    def test_production_pilot_rejects_debug_true(self):
        env = {**PLAID_PILOT_ENV, "DJANGO_DEBUG": "True"}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("DJANGO_DEBUG must be False", result.stderr)

    def test_production_pilot_requires_positive_pilot_user_id(self):
        for value in ("", "0", "-3", "not-an-int"):
            with self.subTest(value=value):
                env = {**PLAID_PILOT_ENV, "PLAID_PILOT_USER_ID": value}
                result = run_settings(env)

                self.assertNotEqual(result.returncode, 0)
                self.assertIn("ImproperlyConfigured", result.stderr)
                self.assertIn("PLAID_PILOT_USER_ID", result.stderr)

    def test_production_pilot_requires_redirect_uri(self):
        env = {**PLAID_PILOT_ENV, "PLAID_REDIRECT_URI": ""}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("PLAID_REDIRECT_URI", result.stderr)

    def test_production_pilot_rejects_unsafe_redirect_uris(self):
        unsafe = [
            "http://pilot.mohr.example/connections",
            "https://pilot.mohr.example/not-connections",
            "https://pilot.mohr.example/connections/",
            "https://pilot.mohr.example/connections?next=1",
            "https://pilot.mohr.example/connections#frag",
            "https://user:pass@pilot.mohr.example/connections",
            "https://*.mohr.example/connections",
            "https://localhost/connections",
            "https://127.0.0.1/connections",
            "https://other.mohr.example/connections",
            "https://pilot.mohr.example:444/connections",
            " https://pilot.mohr.example/connections",
            "https://pilot.mohr.example:/connections",
            "https://pilot.mohr.example/connections?",
            "https://pilot.mohr.example/connections#",
            "https://pilot.mohr.example/connec\ntions",
        ]
        for value in unsafe:
            with self.subTest(value=value):
                env = {**PLAID_PILOT_ENV, "PLAID_REDIRECT_URI": value}
                result = run_settings(env)

                self.assertNotEqual(result.returncode, 0)
                self.assertIn("ImproperlyConfigured", result.stderr)
                self.assertIn("PLAID_REDIRECT_URI", result.stderr)
                self.assertNotIn(value, result.stderr)

    def test_production_pilot_accepts_complete_explicit_configuration(self):
        result = run_settings(PLAID_PILOT_ENV, body=DUMP_PLAID_PILOT)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIs(payload["plaid_enabled"], True)
        self.assertEqual(payload["environment"], "production")
        self.assertIs(payload["production_enabled"], True)
        self.assertEqual(
            payload["redirect_uri"], "https://pilot.mohr.example/connections"
        )
        self.assertEqual(payload["pilot_user_id"], 7)
        self.assertEqual(payload["item_limit"], 1)

        combined_output = result.stdout + result.stderr
        for key in PLAID_TEST_KEYS:
            self.assertNotIn(key, combined_output)
        self.assertNotIn("settings-test-client-id", combined_output)
        self.assertNotIn("settings-test-secret", combined_output)

    def test_pilot_item_limit_defaults_to_one_and_accepts_one_through_ten(self):
        accepted = {
            "": 1,
            "1": 1,
            "5": 5,
            "10": 10,
        }
        for value, expected in accepted.items():
            with self.subTest(value=value):
                env = {**PLAID_PILOT_ENV, "PLAID_PILOT_ITEM_LIMIT": value}
                result = run_settings(env, body=DUMP_PLAID_PILOT)

                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)["item_limit"], expected)

    def test_pilot_item_limit_rejects_out_of_range(self):
        for value in ("0", "-1", "11", "100", "abc", "1.5"):
            with self.subTest(value=value):
                env = {**PLAID_PILOT_ENV, "PLAID_PILOT_ITEM_LIMIT": value}
                result = run_settings(env)

                self.assertNotEqual(result.returncode, 0)
                self.assertIn("ImproperlyConfigured", result.stderr)
                self.assertIn("PLAID_PILOT_ITEM_LIMIT", result.stderr)

    def test_sandbox_remains_the_default_and_needs_no_pilot_flags(self):
        result = run_settings(PLAID_ENABLED_ENV, body=DUMP_PLAID_PILOT)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["environment"], "sandbox")
        self.assertIsNone(payload["pilot_user_id"])
        self.assertIsNone(payload["redirect_uri"])
        self.assertEqual(payload["item_limit"], 1)


GOOGLE_ENABLED_ENV = {
    "GOOGLE_AUTH_ENABLED": "True",
    "GOOGLE_CLIENT_ID": "settings-test-google-client",
    "GOOGLE_CLIENT_SECRET": "settings-test-google-secret",
    "GOOGLE_REDIRECT_URI": "http://localhost/api/auth/google/callback/",
}


class GoogleSettingsTests(TestCase):
    def test_google_disabled_is_default_and_requires_no_credentials(self):
        result = run_settings({}, body=DUMP_GOOGLE_DISABLED)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIs(payload["enabled"], False)

    def test_google_disabled_ignores_incomplete_credentials(self):
        env = {
            "GOOGLE_AUTH_ENABLED": "",
            "GOOGLE_CLIENT_ID": "",
            "GOOGLE_CLIENT_SECRET": "",
            "GOOGLE_REDIRECT_URI": "",
        }
        result = run_settings(env, body=DUMP_GOOGLE_DISABLED)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIs(json.loads(result.stdout)["enabled"], False)

    def test_google_enabled_accepts_local_http_callback(self):
        result = run_settings(GOOGLE_ENABLED_ENV, body=DUMP_GOOGLE_ENABLED)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertIs(payload["enabled"], True)
        self.assertIs(payload["client_id_set"], True)
        self.assertIs(payload["secret_set"], True)
        self.assertEqual(
            payload["redirect_uri"], "http://localhost/api/auth/google/callback/"
        )
        self.assertEqual(
            payload["session_engine"], "django.contrib.sessions.backends.db"
        )
        combined = result.stdout + result.stderr
        self.assertNotIn("settings-test-google-secret", combined)
        self.assertNotIn("settings-test-google-client", combined)

    def test_google_enabled_rejects_empty_client_id(self):
        env = {**GOOGLE_ENABLED_ENV, "GOOGLE_CLIENT_ID": ""}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("GOOGLE_CLIENT_ID", result.stderr)

    def test_google_enabled_rejects_empty_secret(self):
        env = {**GOOGLE_ENABLED_ENV, "GOOGLE_CLIENT_SECRET": " \t "}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("GOOGLE_CLIENT_SECRET", result.stderr)
        self.assertNotIn("\t", result.stderr)

    def test_google_enabled_rejects_empty_redirect_uri(self):
        env = {**GOOGLE_ENABLED_ENV, "GOOGLE_REDIRECT_URI": ""}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("GOOGLE_REDIRECT_URI", result.stderr)

    def test_google_enabled_rejects_wrong_callback_path(self):
        env = {**GOOGLE_ENABLED_ENV, "GOOGLE_REDIRECT_URI": "http://localhost/nope/"}
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("/api/auth/google/callback/", result.stderr)

    def test_google_enabled_rejects_plain_http_callback_for_a_non_local_host(self):
        env = {
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": "http://mohr.example/api/auth/google/callback/",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertNotIn("mohr.example", result.stderr)

    def test_google_enabled_rejects_whitespace_padded_redirect_uri(self):
        env = {
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": " http://localhost/api/auth/google/callback/ ",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("GOOGLE_REDIRECT_URI", result.stderr)

    def test_google_enabled_rejects_userinfo_in_redirect_uri(self):
        env = {
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": (
                "http://user:pass@localhost/api/auth/google/callback/"
            ),
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("GOOGLE_REDIRECT_URI", result.stderr)
        self.assertNotIn("user:pass", result.stderr)

    def test_google_enabled_rejects_an_imprecise_callback_path(self):
        env = {
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": ("http://localhost/evil/api/auth/google/callback/"),
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("/api/auth/google/callback/", result.stderr)

    def test_google_enabled_rejects_empty_userinfo(self):
        env = {
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": "http://@localhost/api/auth/google/callback/",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("GOOGLE_REDIRECT_URI", result.stderr)

    def test_google_enabled_rejects_a_fragment_hidden_callback_path(self):
        env = {
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": "http://localhost/#/api/auth/google/callback/",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("/api/auth/google/callback/", result.stderr)

    def test_google_enabled_rejects_a_query_on_the_callback(self):
        env = {
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": (
                "http://localhost/api/auth/google/callback/?next=/"
            ),
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("/api/auth/google/callback/", result.stderr)

    def test_google_enabled_rejects_an_invalid_port(self):
        for uri in (
            "http://localhost:70000/api/auth/google/callback/",
            "http://localhost:notaport/api/auth/google/callback/",
            "http://localhost:/api/auth/google/callback/",
        ):
            with self.subTest(uri=uri):
                env = {**GOOGLE_ENABLED_ENV, "GOOGLE_REDIRECT_URI": uri}
                result = run_settings(env)

                self.assertNotEqual(result.returncode, 0)
                self.assertIn("ImproperlyConfigured", result.stderr)
                self.assertIn("GOOGLE_REDIRECT_URI", result.stderr)

    def test_google_enabled_rejects_a_malformed_redirect_uri(self):
        env = {
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": "http://[::1/api/auth/google/callback/",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("GOOGLE_REDIRECT_URI", result.stderr)

    def test_google_enabled_production_requires_https_and_allowed_host(self):
        env = {
            **PRODUCTION_ENV,
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": "https://api.mohr.example/api/auth/google/callback/",
        }
        result = run_settings(env, body=DUMP_GOOGLE_ENABLED)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIs(json.loads(result.stdout)["enabled"], True)

    def test_google_enabled_production_rejects_plain_http_callback(self):
        env = {
            **PRODUCTION_ENV,
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": "http://api.mohr.example/api/auth/google/callback/",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertNotIn("http://api.mohr.example", result.stderr)

    def test_google_enabled_production_rejects_unknown_callback_host(self):
        env = {
            **PRODUCTION_ENV,
            **GOOGLE_ENABLED_ENV,
            "GOOGLE_REDIRECT_URI": "https://other.example/api/auth/google/callback/",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertNotIn("other.example", result.stderr)

    def test_google_enabled_rejects_a_non_database_session_engine(self):
        env = {
            **GOOGLE_ENABLED_ENV,
            "SESSION_ENGINE": "django.contrib.sessions.backends.cache",
        }
        result = run_settings(env)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ImproperlyConfigured", result.stderr)
        self.assertIn("SESSION_ENGINE", result.stderr)


class PlaidInboxSettingsTests(TestCase):
    def test_defaults_are_bounded(self):
        result = run_settings({}, body=DUMP_PLAID_INBOX)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["cap"], 10000)
        self.assertEqual(payload["retention_days"], 30)

    def test_configured_positive_values_are_preserved(self):
        env = {
            "PLAID_WEBHOOK_INBOX_CAP": "42",
            "PLAID_WEBHOOK_PROCESSED_RETENTION_DAYS": "7",
        }
        result = run_settings(env, body=DUMP_PLAID_INBOX)

        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["cap"], 42)
        self.assertEqual(payload["retention_days"], 7)

    def test_invalid_values_fail_closed_at_import(self):
        cases = [
            ("PLAID_WEBHOOK_INBOX_CAP", "0"),
            ("PLAID_WEBHOOK_INBOX_CAP", "-1"),
            ("PLAID_WEBHOOK_INBOX_CAP", "abc"),
            ("PLAID_WEBHOOK_INBOX_CAP", ""),
            ("PLAID_WEBHOOK_INBOX_CAP", "1.5"),
            ("PLAID_WEBHOOK_PROCESSED_RETENTION_DAYS", "0"),
            ("PLAID_WEBHOOK_PROCESSED_RETENTION_DAYS", "-5"),
            ("PLAID_WEBHOOK_PROCESSED_RETENTION_DAYS", "later"),
            ("PLAID_WEBHOOK_PROCESSED_RETENTION_DAYS", ""),
        ]
        for name, value in cases:
            with self.subTest(name=name, value=value):
                result = run_settings({name: value})

                self.assertNotEqual(result.returncode, 0)
                self.assertIn("ImproperlyConfigured", result.stderr)
                self.assertIn(name, result.stderr)
