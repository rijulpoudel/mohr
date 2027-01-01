"""Read-only Plaid deployment readiness preflight (issue #117 phase 1).

One invocation reports safe configuration booleans and counts and exits
non-zero when a required condition fails. It NEVER constructs a client,
makes a provider request, or mutates a row. It also cannot prove the Plaid
Dashboard redirect allowlist, the correctness of the credentials against the
provider, or deployed HTTPS reachability; those remain operator checks. No
username, email, user id, item id, token, key, or connection string is ever
printed.
"""

import json

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError

from plaid_integration.exchange_recovery import pending_exchange_safe_for_startup
from plaid_integration.gateway import _pilot_redirect_uri_is_safe
from plaid_integration.models import (
    PlaidConnection,
    PlaidExchangeHandle,
    PlaidExchangeRecovery,
)

SANDBOX = "sandbox"
PRODUCTION = "production"


class Command(BaseCommand):
    help = (
        "Report safe Plaid deployment readiness booleans/counts without any "
        "provider call or mutation. Exits non-zero when a required condition "
        "fails."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--allow-pending-exchange",
            action="store_true",
            help="Allow private startup while the owner reconciles one pending exchange.",
        )

    def handle(self, *args, **options):
        environment = getattr(settings, "PLAID_ENV", None)
        environment_valid = environment in (SANDBOX, PRODUCTION)
        token_ring = getattr(settings, "PLAID_TOKEN_RING", None)
        unresolved = PlaidExchangeRecovery.objects.count()

        checks = {
            "plaid_enabled": bool(getattr(settings, "PLAID_ENABLED", False)),
            "environment_valid": environment_valid,
            "credentials_configured": bool(
                getattr(settings, "PLAID_CLIENT_ID", "")
                and getattr(settings, "PLAID_SECRET", "")
            ),
            "encryption_configured": token_ring is not None,
            "exchange_resolved": unresolved == 0,
        }
        required = [
            "plaid_enabled",
            "environment_valid",
            "credentials_configured",
            "encryption_configured",
        ]

        foreign_connections = None
        foreign_handles = None
        production_connections = None
        sandbox_connections = None
        if environment_valid:
            foreign_connections = PlaidConnection.objects.exclude(
                environment=environment
            ).count()
            foreign_handles = PlaidExchangeHandle.objects.exclude(
                environment=environment
            ).count()
            production_connections = PlaidConnection.objects.filter(
                environment=PRODUCTION
            ).count()
            sandbox_connections = PlaidConnection.objects.filter(
                environment=SANDBOX
            ).count()
            checks["one_environment_data"] = (
                foreign_connections == 0 and foreign_handles == 0
            )
            required.append("one_environment_data")

        if environment == PRODUCTION:
            pilot_user_id = getattr(settings, "PLAID_PILOT_USER_ID", None)
            item_limit = getattr(settings, "PLAID_PILOT_ITEM_LIMIT", None)
            pilot_configured = isinstance(pilot_user_id, int) and pilot_user_id > 0
            pilot_active = False
            if pilot_configured:
                pilot_active = (
                    get_user_model()
                    .objects.filter(pk=pilot_user_id, is_active=True)
                    .exists()
                )
            checks.update(
                {
                    "production_enabled": bool(
                        getattr(settings, "PLAID_PRODUCTION_ENABLED", False)
                    ),
                    "django_production": bool(getattr(settings, "PRODUCTION", False)),
                    "debug_disabled": not getattr(settings, "DEBUG", False),
                    "pilot_user_configured": pilot_configured,
                    "pilot_user_active": pilot_active,
                    "redirect_configured": _pilot_redirect_uri_is_safe(
                        getattr(settings, "PLAID_REDIRECT_URI", None)
                    ),
                    "item_limit_valid": isinstance(item_limit, int)
                    and 1 <= item_limit <= 10,
                    "item_capacity_available": isinstance(production_connections, int)
                    and isinstance(item_limit, int)
                    and production_connections < item_limit,
                }
            )
            required.extend(
                [
                    "production_enabled",
                    "django_production",
                    "debug_disabled",
                    "pilot_user_configured",
                    "pilot_user_active",
                    "redirect_configured",
                    "item_limit_valid",
                ]
            )

        # A suspended host must be able to serve the existing ledger after an
        # ambiguous exchange. Link remains blocked until operator reconciliation.
        if not (
            options["allow_pending_exchange"]
            and unresolved == 1
            and all(checks[name] for name in required)
            and pending_exchange_safe_for_startup()
        ):
            required.append("exchange_resolved")

        report = {
            "checks": checks,
            "counts": {
                "production_connections": production_connections,
                "sandbox_connections": sandbox_connections,
                "foreign_environment_connections": foreign_connections,
                "foreign_environment_handles": foreign_handles,
                "unresolved_production_exchanges": unresolved,
            },
            "notes": [
                "Cannot prove the Plaid Dashboard redirect allowlist.",
                "Cannot prove the configured credentials are correct.",
                "Cannot prove deployed HTTPS reachability.",
            ],
        }
        self.stdout.write(json.dumps(report, sort_keys=True))

        failed = [name for name in required if not checks.get(name)]
        if failed:
            raise CommandError(
                "Plaid preflight failed: " + ", ".join(sorted(failed)) + "."
            )
