"""One automatic bank sync batch. Output contains aggregate counts only."""

from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError

from plaid_integration.auto_sync import (
    DEFAULT_BATCH_SIZE,
    MAX_BATCH_SIZE,
    AutoSyncUnavailable,
    count_due,
    sync_due,
)


class Command(BaseCommand):
    help = "Sync a bounded batch of due Plaid connections."

    def add_arguments(self, parser):
        parser.add_argument(
            "--batch-size",
            type=int,
            default=DEFAULT_BATCH_SIZE,
            help=f"Maximum connections per run (default {DEFAULT_BATCH_SIZE}, max {MAX_BATCH_SIZE}).",
        )
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Count eligible connections up to the batch limit without claiming or syncing.",
        )

    def handle(self, *args, **options):
        size = options["batch_size"]
        if not 1 <= size <= MAX_BATCH_SIZE:
            raise CommandError(f"--batch-size must be between 1 and {MAX_BATCH_SIZE}.")
        try:
            if options["dry_run"]:
                return f"eligible={count_due(size)}"
            counts = sync_due(size)
        except AutoSyncUnavailable:
            raise CommandError("Automatic Plaid sync is disabled or unsafe.") from None
        except DatabaseError:
            raise CommandError(
                "Automatic Plaid sync could not access the database."
            ) from None

        attempted = counts.synced + counts.busy + counts.failed
        return (
            f"attempted={attempted} synced={counts.synced} "
            f"busy={counts.busy} failed={counts.failed}"
        )
