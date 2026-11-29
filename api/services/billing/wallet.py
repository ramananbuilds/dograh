"""Wallet: credit and debit under a Postgres row lock (client portal, Phase 4).

The invariant this module exists to hold: **a balance never goes negative**.

Two concurrent debits against a $1 balance must not both succeed. The naive
read-modify-write does exactly that — both read 1_000_000, both subtract
1_000_000, both write 0, and the platform has given away two calls for the
price of one. The fix is not application-level locking (which does not survive
two workers) but the database's own row lock:

    SELECT id, balance_micros FROM wallets WHERE organization_id = :id FOR UPDATE

Postgres holds that lock until the transaction commits, so the second caller
blocks at the SELECT and then reads the *post*-debit balance. The check and the
write are one atomic step, and no code path can observe a stale balance.

Idempotency, which is the other half of money code:

* a **debit** is keyed on ``workflow_run_id`` (unique), so a retried completion
  job cannot bill twice;
* a **top-up** is keyed on the request row's own status transition, so "mark
  paid" applied twice credits once — see ``topups.py``.
"""

from datetime import UTC, datetime

from loguru import logger
from sqlalchemy import func, select, text

from api.db import db_client
from api.db.models import UsageEventModel, WalletModel
from api.services.billing.money import SIGNUP_GRANT_MICROS, ZERO_THRESHOLD_MICROS


class InsufficientFunds(RuntimeError):
    """The wallet has less than the requested debit.

    Carries both balances so the caller can render a precise message rather
    than a generic "no money".
    """

    def __init__(self, *, balance_micros: int, requested_micros: int):
        super().__init__(
            f"Insufficient funds: balance {balance_micros} < requested {requested_micros}"
        )
        self.balance_micros = balance_micros
        self.requested_micros = requested_micros


async def get_wallet(organization_id: int) -> WalletModel | None:
    async with db_client.async_session() as session:
        result = await session.execute(
            select(WalletModel).where(WalletModel.organization_id == organization_id)
        )
        return result.scalars().first()


async def get_balance_micros(organization_id: int) -> int:
    wallet = await get_wallet(organization_id)
    return int(wallet.balance_micros or 0) if wallet else 0


async def has_wallet_balance(organization_id: int) -> bool:
    """Whether the org may start a new billable call.

    **Opt-in, like the provisioning gate:** an organisation with no wallet row
    is not gated. Orgs that predate local billing — and self-hosted installs
    that will never use it — must keep working, so "no wallet" means allowed
    rather than "zero balance". Once a wallet exists (created by the signup
    grant or an admin top-up), the balance is enforced.

    Fails **open** on error: a database hiccup must not be reported to a paying
    client as "no money". The authoritative check is the debit at completion,
    which cannot take the balance below zero — so failing open here risks a
    call the platform eats, while failing closed risks refusing a paying
    customer's call over a transient read error. The first is the smaller harm.
    """
    try:
        wallet = await get_wallet(organization_id)
        if wallet is None:
            return True
        return int(wallet.balance_micros or 0) > ZERO_THRESHOLD_MICROS
    except Exception:
        logger.opt(exception=True).warning(
            "Could not read the wallet for org {}; allowing the run to start",
            organization_id,
        )
        return True


async def ensure_wallet(
    organization_id: int, *, opening_micros: int = SIGNUP_GRANT_MICROS
) -> WalletModel:
    """Create the wallet if it does not exist, with the signup grant.

    Idempotent: an existing wallet is returned untouched, so a retried
    provisioning cannot grant twice. ``INSERT ... ON CONFLICT DO NOTHING`` is
    what makes a concurrent pair of callers serialise in the database rather
    than both inserting and one failing.
    """
    async with db_client.async_session() as session:
        # One statement does the get-or-create *and* the grant: if the row is
        # absent it is inserted with the opening balance, and if it exists the
        # conflict clause leaves it untouched. That is what makes a retried
        # provisioning unable to grant twice.
        await session.execute(
            text(
                "INSERT INTO wallets (organization_id, balance_micros) "
                "VALUES (:organization_id, :opening_micros) "
                "ON CONFLICT (organization_id) DO NOTHING"
            ),
            {"organization_id": organization_id, "opening_micros": opening_micros},
        )
        row = await _locked_wallet(session, organization_id)
        await session.commit()
        # Refresh before returning: commit expires the instance, and the session
        # closes on the way out, so an expired attribute would raise
        # DetachedInstanceError in the caller.
        await session.refresh(row)
        return row


async def apply_credit_in_session(
    session, organization_id: int, amount_micros: int, *, note: str | None = None
) -> WalletModel:
    """Credit within a caller's transaction.

    The exactly-once primitive: the caller holds whatever lock makes the credit
    single-shot (a top-up request row) and this adds the balance and the ledger
    row in the same transaction, so a crash cannot leave the money moved but
    unrecorded.

    Both writes are plain SQL rather than ORM ``add``/``flush``. That is not
    style: an ORM ``add`` here lands inside the flush stage of the preceding
    statement and raises ``IllegalStateChangeError`` as soon as a second caller
    is in flight, which is precisely the case this function exists for.
    """
    if amount_micros <= 0:
        raise ValueError("credit amount must be positive")

    wallet = await _locked_wallet(session, organization_id)
    new_balance = int(wallet.balance_micros or 0) + amount_micros

    await session.execute(
        text(
            "UPDATE wallets SET balance_micros = :balance, updated_at = :now "
            "WHERE id = :id"
        ),
        {
            "balance": new_balance,
            "now": datetime.now(UTC),
            "id": wallet.id,
        },
    )
    await session.execute(
        text(
            "INSERT INTO usage_events "
            "(organization_id, cost_micros, kind, voice_name, duration_seconds, "
            " price_per_minute_usd, created_at) "
            "VALUES (:organization_id, :cost_micros, 'top_up', :note, 0, 0, :now)"
        ),
        {
            "organization_id": organization_id,
            "cost_micros": amount_micros,
            "note": note,
            "now": datetime.now(UTC),
        },
    )
    wallet.balance_micros = new_balance
    return wallet


async def credit_micros(
    organization_id: int, amount_micros: int, *, note: str | None = None
) -> WalletModel:
    """Add ``amount_micros`` to an organization's wallet.

    Writes a ``top_up`` ledger row as well as moving the balance: the ledger is
    the book of record, so a credit that is not in it would make
    ``ledger_totals`` report a balance the rows cannot explain.
    """
    if amount_micros <= 0:
        raise ValueError("credit amount must be positive")

    async with db_client.async_session() as session:
        wallet = await apply_credit_in_session(
            session, organization_id, amount_micros, note=note
        )
        await session.commit()
        await session.refresh(wallet)
        logger.info(
            "Credited {} micros to org {} ({}); balance {}",
            amount_micros,
            organization_id,
            note or "credit",
            wallet.balance_micros,
        )
        return wallet


async def _locked_wallet(session, organization_id: int) -> WalletModel:
    """The wallet row, locked, created at zero if absent.

    Created at zero rather than with the signup grant: the grant belongs to
    provisioning, and a credit arriving on its own is not provisioning.

    The get-or-create is a plain ``INSERT ... ON CONFLICT DO NOTHING`` followed
    by a locked read, not an ORM ``add``/``flush`` pair. Two reasons, both
    learned the hard way: the ORM version makes concurrent callers race to
    insert, and SQLAlchemy's ORM-level insert runs through the flush machinery,
    so a later ``session.add()`` lands *inside* a flush and raises
    ``IllegalStateChangeError``. Plain SQL has no such re-entrancy.
    """
    await session.execute(
        text(
            "INSERT INTO wallets (organization_id, balance_micros) "
            "VALUES (:organization_id, 0) "
            "ON CONFLICT (organization_id) DO NOTHING"
        ),
        {"organization_id": organization_id},
    )
    row = await session.scalar(
        select(WalletModel)
        .where(WalletModel.organization_id == organization_id)
        .with_for_update()
    )
    # The upsert above guarantees a row exists; a None here means the
    # transaction was rolled back underneath us.
    if row is None:  # pragma: no cover - defensive
        raise RuntimeError(f"wallet vanished after upsert (org={organization_id})")
    return row


async def debit_for_run(
    organization_id: int,
    *,
    workflow_run_id: int | None,
    cost_micros: int,
    workflow_id: int | None = None,
    voice_catalog_entry_uuid: str | None = None,
    voice_name: str | None = None,
    provider: str | None = None,
    tier: str | None = None,
    duration_seconds: int = 0,
    price_per_minute_usd: float = 0.0,
    kind: str = "call",
) -> UsageEventModel:
    """Charge one billable run. Idempotent on ``workflow_run_id``.

    The whole thing is one transaction: the row lock, the balance check, the
    balance write and the ledger insert commit together, so a crash between
    "took the money" and "wrote the row" is impossible.

    A zero-cost run still writes a ledger row. The ledger is the record of what
    happened, and a call that cost nothing is a fact worth having.
    """
    async with db_client.async_session() as session:
        wallet = await _locked_wallet(session, organization_id)

        # Idempotency check inside the lock: a concurrent retry blocks here
        # until the first transaction commits, then sees the row and returns it
        # instead of charging again.
        if workflow_run_id is not None:
            existing = await session.scalar(
                select(UsageEventModel).where(
                    UsageEventModel.workflow_run_id == workflow_run_id
                )
            )
            if existing is not None:
                logger.info(
                    "Run {} already billed for org {}; not charging twice",
                    workflow_run_id,
                    organization_id,
                )
                return existing

        balance = int(wallet.balance_micros or 0)
        if cost_micros > balance:
            # Raise out of the transaction: nothing is written, so a caller that
            # retries after the client tops up bills exactly once.
            raise InsufficientFunds(
                balance_micros=balance, requested_micros=cost_micros
            )

        wallet.balance_micros = balance - cost_micros
        wallet.updated_at = datetime.now(UTC)

        event = UsageEventModel(
            organization_id=organization_id,
            workflow_run_id=workflow_run_id,
            workflow_id=workflow_id,
            voice_catalog_entry_uuid=voice_catalog_entry_uuid,
            voice_name=voice_name,
            provider=provider,
            tier=tier,
            duration_seconds=int(duration_seconds or 0),
            price_per_minute_usd=float(price_per_minute_usd or 0.0),
            cost_micros=int(cost_micros or 0),
            kind=kind,
        )
        session.add(event)
        await session.commit()
        await session.refresh(event)
        return event


async def record_adjustment(
    organization_id: int,
    *,
    amount_micros: int,
    note: str,
) -> UsageEventModel:
    """A manual ledger entry, positive or negative.

    The only way to correct the ledger without deleting from it. A negative
    adjustment is a clawback and may take the balance to zero but not below — a
    platform that cannot go negative must not be able to claw back more than a
    client holds.
    """
    async with db_client.async_session() as session:
        wallet = await _locked_wallet(session, organization_id)
        balance = int(wallet.balance_micros or 0)
        new_balance = balance + amount_micros
        if new_balance < 0:
            raise InsufficientFunds(
                balance_micros=balance, requested_micros=abs(amount_micros)
            )

        wallet.balance_micros = new_balance
        wallet.updated_at = datetime.now(UTC)
        event = UsageEventModel(
            organization_id=organization_id,
            voice_name=note,
            duration_seconds=0,
            cost_micros=amount_micros,
            kind="adjustment",
        )
        session.add(event)
        await session.commit()
        await session.refresh(event)
        return event


async def list_ledger(
    organization_id: int, *, limit: int = 100, offset: int = 0
) -> list[UsageEventModel]:
    async with db_client.async_session() as session:
        result = await session.execute(
            select(UsageEventModel)
            .where(UsageEventModel.organization_id == organization_id)
            .order_by(UsageEventModel.id.desc())
            .limit(limit)
            .offset(offset)
        )
        return list(result.scalars().all())


async def ledger_totals(organization_id: int) -> dict[str, int]:
    """Spend and credit totals, computed in SQL over the ledger.

    ``call`` rows are spend. Every other kind is a credit, and its ``cost_micros``
    is the signed effect: positive for a top-up, negative for a clawback. So a
    clawback reduces the credit total, which is what it should do.
    """
    async with db_client.async_session() as session:
        spent = await session.scalar(
            select(func.coalesce(func.sum(UsageEventModel.cost_micros), 0)).where(
                UsageEventModel.organization_id == organization_id,
                UsageEventModel.kind == "call",
            )
        )
        credited = await session.scalar(
            select(func.coalesce(func.sum(UsageEventModel.cost_micros), 0)).where(
                UsageEventModel.organization_id == organization_id,
                UsageEventModel.kind != "call",
            )
        )
    return {"spent_micros": int(spent or 0), "credited_micros": int(credited or 0)}
