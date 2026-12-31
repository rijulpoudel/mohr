"""Resolve calendar dates for the current request without changing global state."""

from datetime import UTC, date
from functools import cache
from zoneinfo import ZoneInfo, available_timezones

from django.http import HttpRequest
from django.utils import timezone
from rest_framework.exceptions import ValidationError


@cache
def _iana_zones() -> frozenset[str]:
    # Read the installed database once. Never use the server's local clock alias.
    return frozenset(available_timezones() - {"localtime"})


def reporting_date(request: HttpRequest) -> date:
    """The server's current instant in the browser's zone, or UTC when omitted."""
    name = request.headers.get("X-Mohr-Time-Zone", "UTC")
    if name == "UTC":
        return timezone.localdate(timezone=UTC)
    if not name or len(name) > 128 or name not in _iana_zones():
        raise ValidationError({"time_zone": ["Choose a valid IANA time zone."]})
    return timezone.localdate(timezone=ZoneInfo(name))
