"""Shared startup and runtime checks for Mohr's exact Plaid callback."""

from ipaddress import ip_address
from urllib.parse import urlsplit

from django.core.exceptions import ImproperlyConfigured

_INVALID = (
    "PLAID_REDIRECT_URI must be an exact /connections callback. Production "
    "requires public HTTPS on an allowed host. Sandbox requires loopback."
)


def request_matches_redirect(request, redirect_uri):
    """Only the origin registered with Plaid can start or resume this flow."""
    parts = urlsplit(redirect_uri)
    port = ":443" if parts.scheme == "https" else ":80"
    return request.scheme == parts.scheme and request.get_host().lower().removesuffix(
        port
    ) == parts.netloc.lower().removesuffix(port)


def validate_redirect_uri(value, allowed_hosts, *, require_public_https):
    """Validate without normalizing or echoing a malformed configuration."""
    if (
        not isinstance(value, str)
        or not value
        or any(ch in value for ch in ("?", "#", "*", "\\"))
    ):
        raise ImproperlyConfigured(_INVALID)
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError:
        raise ImproperlyConfigured(_INVALID) from None
    host = parts.hostname
    if (
        not host
        or parts.username is not None
        or parts.password is not None
        or parts.path != "/connections"
        or parts.netloc.endswith(":")
        or any(char.isspace() or not char.isprintable() for char in value)
    ):
        raise ImproperlyConfigured(_INVALID)
    try:
        address = ip_address(host)
    except ValueError:
        address = None
    loopback = (
        address.is_loopback
        if address
        else host == "localhost" or host.endswith(".localhost")
    )
    if require_public_https:
        if (
            parts.scheme != "https"
            or port not in (None, 443)
            or loopback
            or (address is not None and not address.is_global)
            or host not in {name.lower() for name in allowed_hosts}
        ):
            raise ImproperlyConfigured(_INVALID)
    elif parts.scheme not in ("http", "https") or not loopback:
        raise ImproperlyConfigured(_INVALID)
    return value
