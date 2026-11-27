"""Top-ups: offline money credited exactly once (Phase 4).

The property under test is that "mark paid" is single-shot no matter how many
times it is called or from how many workers at once. That is the difference
between a client being credited once and being credited five times.
"""

import asyncio
import random
import uuid

import pytest

from api.db.models import TopUpRequestModel
from api.services.billing.money import SIGNUP_GRANT_MICROS
from api.services.billing.topups import (
    STATUS_PAID,
    STATUS_PENDING,
    STATUS_REJECTED,
    TopUpConflict,
    TopUpNotFound,
    create_top_up_request,
    list_all_top_up_requests,
    list_top_up_requests,
    mark_top_up_paid,
    reject_top_up,
)
from api.services.billing.wallet import ensure_wallet, get_balance_micros


async def _org(db_session, suffix: str):
    user, _ = await db_session.get_or_create_user_by_provider_id(f"topup-{suffix}")
    org, _ = await db_session.get_or_create_organization_by_provider_id(
        org_provider_id=f"topup-org-{suffix}-{uuid.uuid4().hex[:6]}",
        user_id=user.id,
    )
    return org


# ---------------------------------------------------------------------------
# Creation and validation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_records_a_pending_request(db_session):
    org = await _org(db_session, "create")
    row = await create_top_up_request(
        org.id, amount_micros=500_000, method="upi", reference="UPI-1"
    )
    assert row.status == STATUS_PENDING
    assert row.amount_micros == 500_000
    assert row.reference == "UPI-1"


@pytest.mark.asyncio
async def test_create_rejects_non_positive_amounts(db_session):
    org = await _org(db_session, "bad-amount")
    with pytest.raises(ValueError):
        await create_top_up_request(org.id, amount_micros=0, method="upi")
    with pytest.raises(ValueError):
        await create_top_up_request(org.id, amount_micros=-1, method="upi")


@pytest.mark.asyncio
async def test_create_rejects_an_unknown_method(db_session):
    org = await _org(db_session, "bad-method")
    with pytest.raises(ValueError):
        await create_top_up_request(org.id, amount_micros=100, method="carrier-pigeon")


@pytest.mark.asyncio
async def test_same_reference_twice_is_rejected(db_session):
    """The reference is the real-world payment id; two of them cannot exist."""
    from sqlalchemy.exc import IntegrityError

    org = await _org(db_session, "dup-ref")
    await create_top_up_request(
        org.id, amount_micros=100_000, method="upi", reference="UPI-DUP"
    )
    with pytest.raises(IntegrityError):
        await create_top_up_request(
            org.id, amount_micros=100_000, method="upi", reference="UPI-DUP"
        )


@pytest.mark.asyncio
async def test_requests_are_listed_newest_first(db_session):
    org = await _org(db_session, "list")
    await create_top_up_request(org.id, amount_micros=1, method="upi")
    await create_top_up_request(org.id, amount_micros=2, method="bank")

    rows = await list_top_up_requests(org.id)
    assert [row.amount_micros for row in rows] == [2, 1]


@pytest.mark.asyncio
async def test_requests_are_scoped_to_the_organization(db_session):
    first = await _org(db_session, "scope-a")
    second = await _org(db_session, "scope-b")
    await create_top_up_request(first.id, amount_micros=100, method="upi")

    assert await list_top_up_requests(second.id) == []
    assert len(await list_all_top_up_requests()) >= 1


# ---------------------------------------------------------------------------
# Marking paid: the money moment
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_mark_paid_credits_the_wallet(db_session):
    org = await _org(db_session, "pay")
    await ensure_wallet(org.id)
    row = await create_top_up_request(
        org.id, amount_micros=500_000, method="upi", reference="UPI-9"
    )

    paid = await mark_top_up_paid(row.id)

    assert paid.status == STATUS_PAID
    assert paid.decided_at is not None
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS + 500_000


@pytest.mark.asyncio
async def test_mark_paid_is_idempotent(db_session):
    """The button can be pressed any number of times; the client is paid once."""
    org = await _org(db_session, "pay-twice")
    await ensure_wallet(org.id)
    row = await create_top_up_request(
        org.id, amount_micros=500_000, method="upi", reference="UPI-10"
    )

    await mark_top_up_paid(row.id)
    await mark_top_up_paid(row.id)
    await mark_top_up_paid(row.id)

    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS + 500_000


@pytest.mark.asyncio
async def test_concurrent_mark_paid_credits_once(monkeypatch):
    """Two operators clicking at the same instant must not double-credit.

    Bound to a private engine for the reason spelled out in
    ``test_billing_wallet._bind``: a shared session would serialise the callers
    and a shared pool would fail on a stale event loop, and either way the test
    would stop proving anything about the lock.
    """
    from api.db import db_client

    client = _real_client()
    monkeypatch.setattr(db_client, "async_session", client.async_session)
    org = await _org(client, "pay-race")
    try:
        await ensure_wallet(org.id)
        row = await create_top_up_request(
            org.id, amount_micros=250_000, method="bank", reference="UPI-RACE"
        )

        await asyncio.gather(
            mark_top_up_paid(row.id),
            mark_top_up_paid(row.id),
        )

        assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS + 250_000
    finally:
        await _cleanup(client, org.id)


@pytest.mark.asyncio
async def test_paying_a_rejected_request_is_a_conflict(db_session):
    org = await _org(db_session, "pay-rejected")
    await ensure_wallet(org.id)
    row = await create_top_up_request(org.id, amount_micros=100, method="upi")
    await reject_top_up(row.id)

    with pytest.raises(TopUpConflict):
        await mark_top_up_paid(row.id)

    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS


@pytest.mark.asyncio
async def test_paying_an_unknown_request_is_404(db_session):
    with pytest.raises(TopUpNotFound):
        await mark_top_up_paid(9_999_999)


@pytest.mark.asyncio
async def test_mark_paid_records_who_decided(db_session):
    org = await _org(db_session, "who")
    await ensure_wallet(org.id)
    staff, _ = await db_session.get_or_create_user_by_provider_id("topup-staff-who")
    row = await create_top_up_request(org.id, amount_micros=100, method="upi")

    paid = await mark_top_up_paid(row.id, decided_by=staff.id)

    assert paid.decided_by == staff.id


@pytest.mark.asyncio
async def test_paid_request_writes_a_ledger_row(db_session):
    """The credit must be in the ledger, not only in the balance."""
    from api.services.billing.wallet import ledger_totals

    org = await _org(db_session, "ledger")
    await ensure_wallet(org.id)
    row = await create_top_up_request(org.id, amount_micros=100_000, method="upi")

    await mark_top_up_paid(row.id)

    assert (await ledger_totals(org.id))["credited_micros"] == 100_000


# ---------------------------------------------------------------------------
# Rejection
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_reject_does_not_credit(db_session):
    org = await _org(db_session, "reject")
    await ensure_wallet(org.id)
    row = await create_top_up_request(org.id, amount_micros=100_000, method="upi")

    rejected = await reject_top_up(row.id)

    assert rejected.status == STATUS_REJECTED
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS


@pytest.mark.asyncio
async def test_rejecting_twice_is_a_conflict(db_session):
    org = await _org(db_session, "reject-twice")
    row = await create_top_up_request(org.id, amount_micros=100, method="upi")
    await reject_top_up(row.id)

    with pytest.raises(TopUpConflict):
        await reject_top_up(row.id)


def _real_client():
    from api.db.db_client import DBClient

    return DBClient()


async def _cleanup(client, organization_id: int) -> None:
    from sqlalchemy import delete

    from api.db.models import UsageEventModel, WalletModel

    async with client.async_session() as session:
        await session.execute(
            delete(UsageEventModel).where(
                UsageEventModel.organization_id == organization_id
            )
        )
        await session.execute(
            delete(WalletModel).where(
                WalletModel.organization_id == organization_id
            )
        )
        await session.commit()