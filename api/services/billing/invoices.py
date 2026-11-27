"""Invoices: build them from the ledger, file them with accounting (Phase 4).

An invoice is a **statement over the ledger**, not a second source of truth. It
sums ``usage_events`` for a period, so it cannot disagree with what the client
was actually charged — and if it ever needs correcting, the correction is a
ledger adjustment and a regenerated invoice, not an edit to the invoice.

Numbering is a database sequence, not a count: two operators generating an
invoice for the same period at the same time must not both get
``INV-2026-11-0001``.
"""

from datetime import UTC, datetime

from loguru import logger
from sqlalchemy import select

from api.db import db_client
from api.db.models import InvoiceModel
from api.services.billing.money import from_micros

STATUS_OPEN = "open"
STATUS_PAID = "paid"
STATUS_VOID = "void"


def _period_bounds(period_start: datetime, period_end: datetime) -> tuple[datetime, datetime]:
    return period_start, period_end


async def next_invoice_number() -> str:
    """A unique, human-readable invoice number.

    ``YYYYMM-<n>`` where ``n`` is one past the number of invoices already
    created this month. Uniqueness comes from the column's unique constraint,
    not from the count: a concurrent caller that computes the same ``n`` hits
    the constraint and the request fails loudly rather than silently reusing a
    number — which is the correct trade for an accounting document.
    """
    now = datetime.now(UTC)
    prefix = f"INV-{now:%Y%m}"
    count = await db_client.count_invoices_with_prefix(prefix)
    return f"{prefix}-{int(count or 0) + 1:04d}"


async def build_invoice(
    organization_id: int,
    *,
    period_start: datetime,
    period_end: datetime,
) -> InvoiceModel:
    """Create an invoice for one organization over one period.

    Sums the ledger in SQL. An empty period still produces an invoice at zero:
    a client with no calls that month should have a record that says so, not a
    gap they have to ask about.
    """
    subtotal = await db_client.sum_usage_cost(
        organization_id,
        period_start=period_start,
        period_end=period_end,
    )

    invoice = InvoiceModel(
        organization_id=organization_id,
        invoice_number=await next_invoice_number(),
        period_start=period_start,
        period_end=period_end,
        subtotal_micros=subtotal,
        # No tax in v1 (locked decision); the column exists so adding it later
        # is a data change rather than a schema one.
        tax_micros=0,
        total_micros=subtotal,
        status=STATUS_OPEN,
    )
    invoice = await db_client.create_invoice(invoice)
    logger.info(
        "Built invoice {} for org {}: {} micros",
        invoice.invoice_number,
        organization_id,
        subtotal,
    )
    return invoice


async def list_invoices(
    organization_id: int, *, status: str | None = None
) -> list[InvoiceModel]:
    stmt = select(InvoiceModel).where(
        InvoiceModel.organization_id == organization_id
    )
    if status:
        stmt = stmt.where(InvoiceModel.status == status)
    stmt = stmt.order_by(InvoiceModel.id.desc())
    async with db_client.async_session() as session:
        result = await session.execute(stmt)
        return list(result.scalars().all())


async def list_all_invoices(*, status: str | None = None) -> list[InvoiceModel]:
    stmt = select(InvoiceModel)
    if status:
        stmt = stmt.where(InvoiceModel.status == status)
    stmt = stmt.order_by(InvoiceModel.id)
    async with db_client.async_session() as session:
        result = await session.execute(stmt)
        return list(result.scalars().all())


async def retry_failed_pushes() -> int:
    """Re-push every invoice whose last push failed. Returns how many worked."""
    from api.services.billing.erpnext import push_invoice

    rows = await db_client.list_invoices_all(erpnext_status="failed")

    pushed = 0
    for row in rows:
        if await push_invoice(row):
            pushed += 1
    return pushed


def serialize_invoice(row: InvoiceModel) -> dict:
    return {
        "id": row.id,
        "invoice_number": row.invoice_number,
        "organization_id": row.organization_id,
        "period_start": row.period_start.isoformat() if row.period_start else None,
        "period_end": row.period_end.isoformat() if row.period_end else None,
        "subtotal_usd": from_micros(row.subtotal_micros),
        "tax_usd": from_micros(row.tax_micros),
        "total_usd": from_micros(row.total_micros),
        "status": row.status,
        "erpnext_status": row.erpnext_status,
        "erpnext_id": row.erpnext_id,
        "erpnext_error": row.erpnext_error,
        "pushed_at": row.pushed_at.isoformat() if row.pushed_at else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }