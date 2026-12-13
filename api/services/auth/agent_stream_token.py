"""Signing for the agent-stream WebSocket.

``/agent-stream/{provider_name}/{workflow_uuid}`` starts billable calls. It used
to be protected by the workflow UUID alone, and that UUID is shown to users in
settings as a copyable "Agent UUID" — so it was not a secret at all.

A caller now presents ``?token=`` of the form::

    {workflow_uuid}:{expires_at_unix}:{hmac_hex}

where the HMAC is keyed by the SHA-256 of the workflow's per-workflow secret.
Only the digest is stored (see ``AgentStreamSecretModel``), so verification
needs no plaintext and a database leak does not hand out a usable signing key.

Tokens are bearer credentials in a URL: they end up in provider dashboards and
access logs. Keep the TTL short and rotate by re-issuing.
"""

import hashlib
import hmac
import secrets
import time

# Long enough that a telephony platform's retry after a transient failure does
# not fail auth, short enough that a leaked URL stops working on its own.
DEFAULT_TOKEN_TTL_SECONDS = 24 * 60 * 60

_SECRET_BYTES = 32


def generate_stream_secret() -> str:
    """A fresh signing secret. Shown to the caller once, never stored."""
    return secrets.token_urlsafe(_SECRET_BYTES)


def hash_stream_secret(secret: str) -> str:
    """Digest stored in the database, and used as the HMAC key."""
    return hashlib.sha256(secret.encode("utf-8")).hexdigest()


def issue_stream_token(
    *, workflow_uuid: str, secret: str, expires_in: int = DEFAULT_TOKEN_TTL_SECONDS
) -> tuple[str, int]:
    """Return ``(token, expires_at_unix)`` for one workflow."""
    expires_at = int(time.time()) + max(int(expires_in), 1)
    payload = f"{workflow_uuid}:{expires_at}"
    signature = hmac.new(
        hash_stream_secret(secret).encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return f"{payload}:{signature}", expires_at


def verify_stream_token(
    *, token: str | None, workflow_uuid: str, secret_hash: str
) -> bool:
    """Whether ``token`` is a live token for ``workflow_uuid``.

    Fails closed on anything malformed: a missing, truncated or differently
    shaped token is rejected rather than raising, because the caller is a
    remote telephony platform that will simply retry.
    """
    if not token or not secret_hash:
        return False

    parts = token.split(":")
    if len(parts) != 3:
        return False

    token_uuid, expires_at_raw, signature = parts
    if not hmac.compare_digest(token_uuid, workflow_uuid):
        return False

    try:
        expires_at = int(expires_at_raw)
    except ValueError:
        return False

    if expires_at <= int(time.time()):
        return False

    payload = f"{workflow_uuid}:{expires_at_raw}"
    expected = hmac.new(
        secret_hash.encode("utf-8"), payload.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return hmac.compare_digest(signature, expected)
