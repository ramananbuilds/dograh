"""Invoice persistence helpers (client portal, Phase 4).

Split from ``services/billing/invoices.py`` because the DB layer must own the
SQL (api/AGENTS.md: routes and services call DB clients, never sessions). The
service builds and numbers invoices; this writes them and records push
outcomes.
"""

from datetime import datetime

from sqlalchemy import select

from api.db.base_client import BaseDBClient
from api.db.models import InvoiceModel


class InvoiceClient(BaseDBClient):
    async def create_invoice(self, invoice: InvoiceModel) -> InvoiceModel:
        async with self.async_session() as session:
            session.add(invoice)
            await session.commit()
            await session.refresh(invoice)
            return invoice

    async def get_invoice(self, invoice_id: int) -> InvoiceModel | None:
        async with self.async_session() as session:
            return await session.get(InvoiceModel, invoice_id)

    async def mark_invoice_pushed(
        self, invoice_id: int, *, erpnext_id: str, pushed_at: datetime
    ) -> None:
        async with self.async_session() as session:
            row = await session.get(InvoiceModel, invoice_id)
            if row is None:
                return
            row.erpnext_status = "pushed"
            row.erpnext_id = erpnext_id
            row.erpnext_error = None
            row.pushed_at = pushed_at
            row.updated_at = datetime.now(pushed_at.tzinfo)
            await session.commit()

    async def mark_invoice_push_failed(self, invoice_id: int, *, error: str) -> None:
        async with self.async_session() as session:
            row = await session.get(InvoiceModel, invoice_id)
            if row is None:
                return
            row.erpnext_status = "failed"
            row.erpnext_error = error
            row.updated_at = datetime.now()
            await session.commit()

    async def get_organization_provider_id(self, organization_id: int) -> str | None:
        from api.db.models import OrganizationModel

        async with self.async_session() as session:
            row = await session.get(OrganizationModel, organization_id)
            return row.provider_id if row else None

    async def count_invoices_with_prefix(self, prefix: str) -> int:
        from sqlalchemy import func

        async with self.async_session() as session:
            return int(
                await session.scalar(
                    select(func.count())
                    .select_from(InvoiceModel)
                    .where(InvoiceModel.invoice_number.like(f"{prefix}-%"))
                )
                or 0
            )

    async def sum_usage_cost(
        self,
        organization_id: int,
        *,
        period_start: datetime,
        period_end: datetime,
    ) -> int:
        """Total metered spend for one org over ``[period_start, period_end)``."""
        from sqlalchemy import func

        from api.db.models import UsageEventModel

        async with self.async_session() as session:
            return int(
                await session.scalar(
                    select(
                        func.coalesce(func.sum(UsageEventModel.cost_micros), 0)
                    ).where(
                        UsageEventModel.organization_id == organization_id,
                        UsageEventModel.kind == "call",
                        UsageEventModel.created_at >= period_start,
                        UsageEventModel.created_at < period_end,
                    )
                )
                or 0
            )

    async def list_invoices_all(self, *, erpnext_status: str | None = None) -> list:
        stmt = select(InvoiceModel)
        if erpnext_status:
            stmt = stmt.where(InvoiceModel.erpnext_status == erpnext_status)
        stmt = stmt.order_by(InvoiceModel.id)
        async with self.async_session() as session:
            result = await session.execute(stmt)
            return list(result.scalars().all())
