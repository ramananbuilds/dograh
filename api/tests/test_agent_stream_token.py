"""Signing/verification of agent-stream tokens.

These are pure functions with no DB, so they run without the test database.
"""

import hashlib
import hmac
import time

import pytest

from api.services.auth.agent_stream_token import (
    generate_stream_secret,
    hash_stream_secret,
    issue_stream_token,
    verify_stream_token,
)

WORKFLOW_UUID = "11111111-2222-3333-4444-555555555555"


def _signed(secret: str, expires_in: int = 3600) -> str:
    token, _ = issue_stream_token(
        workflow_uuid=WORKFLOW_UUID, secret=secret, expires_in=expires_in
    )
    return token


def test_round_trip_verifies():
    secret = generate_stream_secret()
    token = _signed(secret)

    assert verify_stream_token(
        token=token,
        workflow_uuid=WORKFLOW_UUID,
        secret_hash=hash_stream_secret(secret),
    )


def test_secret_is_not_recoverable_from_stored_hash():
    """The stored digest is the HMAC key, so verification needs no plaintext."""
    secret = generate_stream_secret()

    assert secret not in hash_stream_secret(secret)


@pytest.mark.parametrize(
    "token",
    [
        None,
        "",
        "garbage",
        "only:two",
        "a:b:c:d",
        # Right shape, but the uuid does not match the workflow.
        f"other-uuid:{int(time.time()) + 60}:deadbeef",
    ],
)
def test_malformed_or_mismatched_tokens_are_rejected(token):
    secret = generate_stream_secret()

    assert not verify_stream_token(
        token=token,
        workflow_uuid=WORKFLOW_UUID,
        secret_hash=hash_stream_secret(secret),
    )


def test_token_signed_with_a_different_secret_is_rejected():
    token = _signed(generate_stream_secret())

    assert not verify_stream_token(
        token=token,
        workflow_uuid=WORKFLOW_UUID,
        secret_hash=hash_stream_secret(generate_stream_secret()),
    )


def test_expired_token_is_rejected():
    """A token whose expiry has passed must not verify.

    Signed by hand: ``issue_stream_token`` clamps ``expires_in`` to at least one
    second so it can never mint an already-expired token.
    """
    secret = generate_stream_secret()
    expires_at = int(time.time()) - 60
    payload = f"{WORKFLOW_UUID}:{expires_at}"
    signature = hmac.new(
        hash_stream_secret(secret).encode("utf-8"),
        payload.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    assert not verify_stream_token(
        token=f"{payload}:{signature}",
        workflow_uuid=WORKFLOW_UUID,
        secret_hash=hash_stream_secret(secret),
    )


def test_issue_never_mints_an_already_expired_token():
    secret = generate_stream_secret()

    token, expires_at = issue_stream_token(
        workflow_uuid=WORKFLOW_UUID, secret=secret, expires_in=-1
    )

    assert expires_at > int(time.time())
    assert verify_stream_token(
        token=token, workflow_uuid=WORKFLOW_UUID, secret_hash=hash_stream_secret(secret)
    )


def test_token_for_another_workflow_is_rejected():
    secret = generate_stream_secret()

    assert not verify_stream_token(
        token=_signed(secret),
        workflow_uuid="99999999-8888-7777-6666-555555555555",
        secret_hash=hash_stream_secret(secret),
    )


def test_issued_token_expiry_is_in_the_future():
    _, expires_at = issue_stream_token(
        workflow_uuid=WORKFLOW_UUID, secret=generate_stream_secret()
    )

    assert expires_at > int(time.time())


def test_rotating_the_secret_invalidates_the_old_token():
    """Rotation is the eviction mechanism for a removed telephony integration."""
    old_secret = generate_stream_secret()
    old_token = _signed(old_secret)
    old_hash = hash_stream_secret(old_secret)

    new_hash = hash_stream_secret(generate_stream_secret())

    assert verify_stream_token(
        token=old_token, workflow_uuid=WORKFLOW_UUID, secret_hash=old_hash
    )
    assert not verify_stream_token(
        token=old_token, workflow_uuid=WORKFLOW_UUID, secret_hash=new_hash
    )


def test_two_secrets_do_not_collide():
    assert generate_stream_secret() != generate_stream_secret()


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(pytest.main([__file__, "-v"]))
