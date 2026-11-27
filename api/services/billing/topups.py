"""Top-ups: offline money in, credited exactly once (client portal, Phase 4).

The platform takes UPI and bank transfers, not cards. So the flow is:

1. the client declares a transfer (amount, method, their payment reference);
2. an operator verifies it against the bank statement;
3. the operator marks it paid, which credits the wallet.

Step 3 is the money moment and it is idempotent by construction: the request
row is locked, its status is checked, and the credit and the status change
commit in the same transaction. Two operators clicking "mark paid" at once
serialise on that lock, and the second sees ``paid`` and does nothing. The
client is credited once no matter how many times the button is pressed.
"""

from datetime import UTC, datetime

from loguru import logger
from sqlalchemy import select

from api.db import db_client
from api.db.models import TopUpRequestModel
from api.services.billing.wallet import apply_credit_in_session

STATUS_PENDING = "pending"
STATUS_PAID = "paid"
STATUS_REJECTED = "rejected"

METHOD_UPI = "upi"
METHOD_BANK = "bank"
METHODS = (METHOD_UPI, METHOD_BANK)


class TopUpNotFound(ValueError):
    """No top-up request with that id (or it belongs to another org)."""


class TopUpConflict(RuntimeError):
    """The request is not in a state the requested transition allows."""


async def create_top_up_request(
    organization_id: int,
    *,
    amount_micros: int,
    method: str,
    reference: str | None = None,
    note: str | None = None,
    requested_by: int | None = None,
) -> TopUpRequestModel:
    if amount_micros <= 0:
        raise ValueError("amount must be positive")
    if method not in METHODS:
        raise ValueError(f"method must be one of {', '.join(METHODS)}")

    row = TopUpRequestModel(
        organization_id=organization_id,
        amount_micros=amount_micros,
        method=method,
        reference=reference or None,
        note=note,
        requested_by=requested_by,
        status=STATUS_PENDING,
    )
    async with db_client.async_session() as session:
        session.add(row)
        await session.commit()
        await session.refresh(row)
        return row


async def list_top_up_requests(
    organization_id: int, *, status: str | None = None
) -> list[TopUpRequestModel]:
    stmt = select(TopUpRequestModel).where(
        TopUpRequestModel.organization_id == organization_id
    )
    if status:
        stmt = stmt.where(TopUpRequestModel.status == status)
    stmt = stmt.order_by(TopUpRequestModel.id.desc())
    async with db_client.async_session() as session:
        result = await session.execute(stmt)
        return list(result.scalars().all())


async def list_all_top_up_requests(*, status: str | None = None) -> list:
    """Every org's requests, for the platform billing screen."""
    stmt = select(TopUpRequestModel)
    if status:
        stmt = stmt.where(TopUpRequestModel.status == status)
    stmt = stmt.order_by(TopUpRequestModel.id)
    async with db_client.async_session() as session:
        result = await session.execute(stmt)
        return list(result.scalars().all())


async def mark_top_up_paid(
    request_id: int, *, decided_by: int | None = None
) -> TopUpRequestModel:
    """Credit the wallet and mark the request paid — once.

    The idempotency boundary is the request's own status transition, guarded by
    its row lock. A second call, from any worker, blocks on the lock and then
    reads ``paid``.
    """
    async with db_client.async_session() as session:
        row = await session.scalar(
            select(TopUpRequestModel)
            .where(TopUpRequestModel.id == request_id)
            .with_for_update()
        )
        if row is None:
            raise TopUpNotFound(f"Top-up request {request_id} not found")
        if row.status == STATUS_PAID:
            return row
        if row.status == STATUS_REJECTED:
            raise TopUpConflict(
                f"Top-up request {request_id} was rejected and cannot be paid"
            )

        wallet = await apply_credit_in_session(
            session,
            row.organization_id,
            int(row.amount_micros or 0),
            note=f"Top-up {row.id}",
        )
        # Read the balance *before* commit: commit expires every instance, and
        # touching an expired attribute afterwards needs a lazy load that cannot
        # run outside a greenlet — which is exactly what a concurrent caller is.
        new_balance = int(wallet.balance_micros or 0)
        amount = int(row.amount_micros or 0)
        organization_id = row.organization_id
        request_id = row.id

        row.status = STATUS_PAID
        row.decided_by = decided_by
        row.decided_at = datetime.now(UTC)
        row.updated_at = datetime.now(UTC)

        await session.commit()
        await session.refresh(row)
        logger.info(
            "Top-up {} marked paid: {} micros credited to org {}; balance {}",
            request_id,
            amount,
            organization_id,
            new_balance,
        )
        return row


async def reject_top_up(
    request_id: int, *, decided_by: int | None = None
) -> TopUpRequestModel:
    async with db_client.async_session() as session:
        row = await session.scalar(
            select(TopUpRequestModel)
            .where(TopUpRequestModel.id == request_id)
            .with_for_update()
        )
        if row is None:
            raise TopUpNotFound(f"Top-up request {request_id} not found")
        if row.status != STATUS_PENDING:
            raise TopUpConflict(
                f"Top-up request {request_id} is already {row.status}"
            )
        row.status = STATUS_REJECTED
        row.decided_by = decided_by
        row.decided_at = datetime.now(UTC)
        row.updated_at = datetime.now(UTC)
        await session.commit()
        await session.refresh(row)
        return row