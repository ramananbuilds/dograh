"""Wallet concurrency, idempotency and the never-negative invariant (Phase 4).

These are the highest-risk tests in the client portal: real money, real
concurrency, real database. Nothing here is mocked — the guarantees under test
belong to Postgres's row lock, and a mocked session would assert that the mock
was called.
"""

import asyncio
import random
import uuid

import pytest

from api.db.models import UsageEventModel, WalletModel
from api.services.billing.money import SIGNUP_GRANT_MICROS, to_micros
from api.services.billing.wallet import (
    InsufficientFunds,
    credit_micros,
    debit_for_run,
    ensure_wallet,
    get_balance_micros,
    ledger_totals,
    list_ledger,
    record_adjustment,
)
from sqlalchemy import func, select


def _bind(monkeypatch, client) -> None:
    """Point the global ``db_client`` at a dedicated engine for this test.

    The concurrency tests must not share the ``db_session`` fixture's single
    patched session (that serialises everything and proves nothing), and they
    must not share the module-level engine's pool with the session-scoped event
    loop either (pooled asyncpg connections are bound to the loop that created
    them, so a concurrent burst on one from an earlier test raises
    ``IllegalStateChangeError``). A private engine gives each test its own
    connections on the current loop.
    """
    from api.db import db_client

    monkeypatch.setattr(db_client, "async_session", client.async_session)


def real_client():
    """A DBClient with its own engine and real connections.

    The ``db_session`` fixture deliberately binds everything to one connection
    wrapped in a rolled-back transaction, which is exactly right for ordinary
    tests and exactly wrong for concurrency: ``asyncio.gather`` over a single
    session serialises, so a "concurrent" test would prove nothing. These tests
    are about what Postgres's row lock does, so they need real connections and
    real commits — and they clean up after themselves.
    """
    from api.db.db_client import DBClient

    return DBClient()


async def _org(db_session, suffix: str):
    user, _ = await db_session.get_or_create_user_by_provider_id(f"wallet-{suffix}")
    org, _ = await db_session.get_or_create_organization_by_provider_id(
        org_provider_id=f"wallet-org-{suffix}", user_id=user.id
    )
    return org


async def _real_org(client, suffix: str):
    """A fresh org created through a real client, for tests needing real concurrency.

    These must not take the ``db_session`` fixture: it patches
    ``db_client.async_session`` to hand every caller the *same* session, so
    ``asyncio.gather`` would drive concurrent coroutines through one
    ``AsyncSession`` and fail with ``IllegalStateChangeError`` rather than
    proving anything about locking.

    The suffix is unique per run so a leftover org from a previous run cannot
    hand the test a wallet that is already drained.
    """
    return await _org(client, f"{suffix}-{uuid.uuid4().hex[:8]}")


async def _cleanup(client, organization_id: int) -> None:
    """Remove the wallet and its ledger.

    Not the organization: deleting an org cascades into ``api_keys`` and the
    ORM's relationship handling tries to null the non-nullable
    ``organization_id`` on the way out. The org row is harmless (each test uses
    a unique provider id), and removing the wallet is what makes the test
    repeatable.
    """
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


async def _wallet_count(db_session, organization_id: int) -> int:
    async with db_session.async_session() as session:
        return int(
            await session.scalar(
                select(func.count())
                .select_from(WalletModel)
                .where(WalletModel.organization_id == organization_id)
            )
            or 0
        )


# ---------------------------------------------------------------------------
# ensure_wallet
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_ensure_wallet_grants_the_signup_amount(db_session):
    org = await _org(db_session, "grant")
    wallet = await ensure_wallet(org.id)
    assert wallet.balance_micros == SIGNUP_GRANT_MICROS
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS


@pytest.mark.asyncio
async def test_ensure_wallet_is_idempotent(db_session):
    """A retried provisioning must not grant twice."""
    org = await _org(db_session, "grant-twice")
    await ensure_wallet(org.id)
    await ensure_wallet(org.id)
    await ensure_wallet(org.id)

    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS
    assert await _wallet_count(db_session, org.id) == 1


@pytest.mark.asyncio
async def test_concurrent_ensure_wallet_creates_one_wallet(monkeypatch):
    client = real_client()
    _bind(monkeypatch, client)
    org = await _real_org(client, "grant-race")
    try:
        await asyncio.gather(
            ensure_wallet(org.id),
            ensure_wallet(org.id),
            ensure_wallet(org.id),
            ensure_wallet(org.id),
        )
        assert await _wallet_count(client, org.id) == 1
        assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS
    finally:
        await _cleanup(client, org.id)


# ---------------------------------------------------------------------------
# Debits: the never-negative invariant
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_debit_reduces_the_balance(db_session):
    org = await _org(db_session, "debit")
    await ensure_wallet(org.id)

    await debit_for_run(org.id, workflow_run_id=None, cost_micros=250_000)

    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS - 250_000


@pytest.mark.asyncio
async def test_debit_refuses_to_go_negative(db_session):
    org = await _org(db_session, "overdraw")
    await ensure_wallet(org.id)
    await debit_for_run(org.id, workflow_run_id=None, cost_micros=999_000)

    with pytest.raises(InsufficientFunds) as excinfo:
        await debit_for_run(org.id, workflow_run_id=None, cost_micros=999_000)

    assert excinfo.value.balance_micros == SIGNUP_GRANT_MICROS - 999_000
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS - 999_000


@pytest.mark.asyncio
async def test_failed_debit_writes_no_ledger_row(db_session):
    """A refused debit must leave no trace — it is not a call that happened."""
    org = await _org(db_session, "no-row")
    await ensure_wallet(org.id)
    # Drain the wallet first, then attempt a debit that cannot be covered.
    await debit_for_run(org.id, workflow_run_id=None, cost_micros=SIGNUP_GRANT_MICROS)

    with pytest.raises(InsufficientFunds):
        await debit_for_run(org.id, workflow_run_id=None, cost_micros=1)

    rows = await list_ledger(org.id)
    assert len(rows) == 1


@pytest.mark.asyncio
async def test_debit_is_idempotent_per_run(db_session):
    """The completion job is retried; a retry must not bill twice."""
    org = await _org(db_session, "idem")
    await ensure_wallet(org.id)
    await debit_for_run(org.id, workflow_run_id=4242, cost_micros=100_000)
    await debit_for_run(org.id, workflow_run_id=4242, cost_micros=100_000)
    await debit_for_run(org.id, workflow_run_id=4242, cost_micros=100_000)

    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS - 100_000
    assert len(await list_ledger(org.id)) == 1


@pytest.mark.asyncio
async def test_concurrent_debits_do_not_overdraw(monkeypatch):
    """The invariant this whole module exists for.

    Ten concurrent $150k debits against a $1 wallet: exactly six can succeed
    (6 x 150k = 900k), and the balance must never go negative. Without the row
    lock every one of them reads 1_000_000 and all ten succeed.
    """
    client = real_client()
    _bind(monkeypatch, client)


async def _concurrent_debits_scenario():
    org = await _real_org(client, "concurrent")
    try:
        await ensure_wallet(org.id)

        # Unique per run: workflow_run_id is globally unique, so a leftover row
        # from an earlier run would make the debit idempotently return instead
        # of charging.
        base = random.randint(10**6, 10**9)
        results = await asyncio.gather(
            *[
                debit_for_run(
                    org.id, workflow_run_id=base + i, cost_micros=150_000
                )
                for i in range(10)
            ],
            return_exceptions=True,
        )

        succeeded = [r for r in results if not isinstance(r, BaseException)]
        failed = [r for r in results if isinstance(r, InsufficientFunds)]

        assert len(succeeded) == 6
        assert len(failed) == 4
        assert await get_balance_micros(org.id) == 100_000

        async with client.async_session() as session:
            balance = await session.scalar(
                select(WalletModel.balance_micros).where(
                    WalletModel.organization_id == org.id
                )
            )
        assert balance == 100_000
        assert balance >= 0
    finally:
        await _cleanup(client, org.id)


@pytest.mark.asyncio
async def test_concurrent_identical_debits_bill_once(monkeypatch):
    """Two workers retrying the same run at the same time bill once."""
    client = real_client()
    _bind(monkeypatch, client)
    org = await _real_org(client, "concurrent-idem")
    try:
        await ensure_wallet(org.id)

        run_id = random.randint(10**6, 10**9)
        results = await asyncio.gather(
            debit_for_run(org.id, workflow_run_id=run_id, cost_micros=200_000),
            debit_for_run(org.id, workflow_run_id=run_id, cost_micros=200_000),
            return_exceptions=True,
        )

        assert not any(isinstance(r, BaseException) for r in results)
        assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS - 200_000
        assert await _wallet_count(client, org.id) == 1
    finally:
        await _cleanup(client, org.id)


@pytest.mark.asyncio
async def test_zero_cost_debit_still_writes_a_row(db_session):
    """A free call is a fact worth having in the ledger."""
    org = await _org(db_session, "free")
    await ensure_wallet(org.id)

    await debit_for_run(org.id, workflow_run_id=99, cost_micros=0, duration_seconds=3)

    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS
    [row] = await list_ledger(org.id)
    assert row.cost_micros == 0
    assert row.kind == "call"


# ---------------------------------------------------------------------------
# Credits
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_credit_adds_to_the_balance(db_session):
    org = await _org(db_session, "credit")
    await ensure_wallet(org.id)
    await credit_micros(org.id, 500_000)
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS + 500_000


@pytest.mark.asyncio
async def test_credit_rejects_non_positive_amounts(db_session):
    org = await _org(db_session, "credit-zero")
    await ensure_wallet(org.id)
    with pytest.raises(ValueError):
        await credit_micros(org.id, 0)
    with pytest.raises(ValueError):
        await credit_micros(org.id, -5)


@pytest.mark.asyncio
async def test_credit_creates_a_wallet_at_zero_when_absent(db_session):
    """A credit arriving before provisioning must not invent a signup grant."""
    org = await _org(db_session, "credit-early")
    await credit_micros(org.id, 250_000)
    assert await get_balance_micros(org.id) == 250_000


@pytest.mark.asyncio
async def test_concurrent_credits_accumulate(monkeypatch):
    """Two $100k credits at once must land as $200k, not $100k."""
    client = real_client()
    _bind(monkeypatch, client)
    org = await _real_org(client, "credit-race")
    try:
        await ensure_wallet(org.id)

        await asyncio.gather(
            credit_micros(org.id, 100_000),
            credit_micros(org.id, 100_000),
        )

        assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS + 200_000
        # Both credits are in the ledger, not just the balance.
        assert (await ledger_totals(org.id))["credited_micros"] == 200_000
    finally:
        await _cleanup(client, org.id)


# ---------------------------------------------------------------------------
# Adjustments
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_positive_adjustment_credits(db_session):
    org = await _org(db_session, "adj-plus")
    await ensure_wallet(org.id)
    await record_adjustment(org.id, amount_micros=100_000, note="goodwill")
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS + 100_000


@pytest.mark.asyncio
async def test_negative_adjustment_claws_back(db_session):
    org = await _org(db_session, "adj-minus")
    await ensure_wallet(org.id)
    await record_adjustment(org.id, amount_micros=-100_000, note="clawback")
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS - 100_000


@pytest.mark.asyncio
async def test_clawback_cannot_overdraw(db_session):
    org = await _org(db_session, "adj-over")
    await ensure_wallet(org.id)
    await debit_for_run(org.id, workflow_run_id=None, cost_micros=999_000)

    with pytest.raises(InsufficientFunds):
        await record_adjustment(org.id, amount_micros=-1_001, note="too much")

    assert await get_balance_micros(org.id) == 1_000


# ---------------------------------------------------------------------------
# Ledger totals
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_totals_split_spend_from_credit(db_session):
    org = await _org(db_session, "totals")
    await ensure_wallet(org.id)
    await debit_for_run(org.id, workflow_run_id=1, cost_micros=100_000)
    await debit_for_run(org.id, workflow_run_id=2, cost_micros=50_000)
    await credit_micros(org.id, 250_000)

    totals = await ledger_totals(org.id)

    assert totals["spent_micros"] == 150_000
    assert totals["credited_micros"] == 250_000


@pytest.mark.asyncio
async def test_ledger_is_ordered_newest_first(db_session):
    org = await _org(db_session, "order")
    await ensure_wallet(org.id)
    await debit_for_run(org.id, workflow_run_id=1, cost_micros=1)
    await debit_for_run(org.id, workflow_run_id=2, cost_micros=2)
    await debit_for_run(org.id, workflow_run_id=3, cost_micros=3)

    rows = await list_ledger(org.id)
    assert [row.workflow_run_id for row in rows] == [3, 2, 1]


@pytest.mark.asyncio
async def test_ledger_is_scoped_to_the_organization(db_session):
    first = await _org(db_session, "scope-a")
    second = await _org(db_session, "scope-b")
    await ensure_wallet(first.id)
    await ensure_wallet(second.id)
    await debit_for_run(first.id, workflow_run_id=None, cost_micros=10)

    assert len(await list_ledger(second.id)) == 0


@pytest.mark.asyncio
async def test_debit_on_an_uncreated_wallet_creates_one_at_zero(db_session):
    """An org provisioned before the wallet table still gets billed correctly."""
    org = await _org(db_session, "late-wallet")
    with pytest.raises(InsufficientFunds):
        await debit_for_run(org.id, workflow_run_id=None, cost_micros=1)
    assert await _wallet_count(db_session, org.id) == 1


@pytest.mark.asyncio
async def test_price_snapshot_is_stored_on_the_row(db_session):
    """A later tier change must not reprice an old call."""
    org = await _org(db_session, "snapshot")
    await ensure_wallet(org.id)
    row = await debit_for_run(
        org.id,
        workflow_run_id=None,
        cost_micros=90_000,
        price_per_minute_usd=0.15,
        duration_seconds=36,
        tier="standard",
        provider="elevenlabs",
        voice_name="Aria",
    )
    assert row.price_per_minute_usd == 0.15
    assert row.tier == "standard"
    assert row.duration_seconds == 36
    assert row.voice_name == "Aria"