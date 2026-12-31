"""Reconcile the private pilot without exchanging again or removing an Item."""

from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError

from plaid_integration.exchange_recovery import recover_exchange
from plaid_integration.gateway import PlaidGatewayError
from plaid_integration.services import (
    PlaidEnvironmentMismatch,
    PlaidExchangeDuplicateItem,
    PlaidExchangeProviderDataError,
    PlaidPilotRefused,
)


class Command(BaseCommand):
    help = (
        "Resolve the isolated pilot's pending token exchange without creating an Item."
    )

    def add_arguments(self, parser):
        action = parser.add_mutually_exclusive_group(required=True)
        action.add_argument(
            "--resume",
            action="store_true",
            help="Retry the provider lookup and local save.",
        )
        action.add_argument(
            "--confirm-reconciled",
            action="store_true",
            help="Discard local recovery data only after the owner verifies external resolution.",
        )

    def handle(self, *args, **options):
        try:
            recover_exchange(confirm_reconciled=options["confirm_reconciled"])
        except (
            DatabaseError,
            PlaidGatewayError,
            PlaidEnvironmentMismatch,
            PlaidPilotRefused,
            PlaidExchangeDuplicateItem,
            PlaidExchangeProviderDataError,
        ):
            raise CommandError(
                "Cannot reconcile the pilot exchange. Review preflight and the operator runbook."
            ) from None
        self.stdout.write("Pilot exchange reconciled.")
