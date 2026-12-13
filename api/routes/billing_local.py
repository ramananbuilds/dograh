"""Local billing API (client portal, Phase 4).

Two audiences:

* **Client** — balance, ledger, top-up requests, invoices for their own org.
* **Platform billing staff** — every org's top-ups, mark paid / reject, retry
  the ERPNext push. Gated by ``require_billing_staff``.

Money never appears as a float on the wire. Amounts are integer micro-USD and
are converted at the edge, so a client cannot be shown a rounded number that
differs from what was actually charged.
"""

from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from api.db import db_client
from api.db.models import TopUpRequestModel, UserModel
from api.services.auth.depends import (
    get_user_with_selected_organization,
    require_billing_staff,
    require_client_org_admin,
)
from api.services.auth.effective_roles import is_client_workspace
from api.services.billing import invoices as invoice_service
from api.services.billing import topups as topup_service
from api.services.billing import wallet as wallet_service
from api.services.billing.erpnext import push_invoice
from api.services.billing.money import from_micros, to_micros
from api.services.organization_provisioning import resolve_org_owner_emails

router = APIRouter(prefix="/billing", tags=["billing"])
BillingStaff = Depends(require_billing_staff)


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------


class TopUpCreate(BaseModel):
    amount_usd: float = Field(gt=0)
    method: str = Field(default="upi")
    reference: str | None = Field(default=None, max_length=128)
    note: str | None = None


class AdjustRequest(BaseModel):
    amount_usd: float
    note: str = Field(min_length=1, max_length=256)


class InvoiceCreate(BaseModel):
    period_start: datetime
    period_end: datetime


def _topup_dict(
    row: TopUpRequestModel, *, owner_email: str | None = None
) -> dict[str, Any]:
    data = {
        "id": row.id,
        "organization_id": row.organization_id,
        "amount_usd": from_micros(row.amount_micros),
        "method": row.method,
        "status": row.status,
        "reference": row.reference,
        "note": row.note,
        "decided_at": row.decided_at.isoformat() if row.decided_at else None,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }
    if owner_email is not None:
        data["owner_email"] = owner_email
    return data


def _ledger_dict(row) -> dict[str, Any]:
    return {
        "id": row.id,
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "kind": row.kind,
        "voice_name": row.voice_name,
        "provider": row.provider,
        "tier": row.tier,
        "duration_seconds": row.duration_seconds,
        "price_per_minute_usd": row.price_per_minute_usd,
        "amount_usd": from_micros(row.cost_micros),
        "workflow_run_id": row.workflow_run_id,
        "workflow_id": row.workflow_id,
    }


# ---------------------------------------------------------------------------
# Client
# ---------------------------------------------------------------------------


@router.get("/wallet")
async def get_wallet(
    user: UserModel = Depends(get_user_with_selected_organization),
) -> dict[str, Any]:
    organization_id = user.selected_organization_id
    wallet = await wallet_service.get_wallet(organization_id)
    totals = await wallet_service.ledger_totals(organization_id)
    provisioning_status = await db_client.get_provisioning_status(organization_id)
    return {
        "balance_usd": from_micros(wallet.balance_micros if wallet else 0),
        "spent_usd": from_micros(totals["spent_micros"]),
        "credited_usd": from_micros(totals["credited_micros"]),
        "updated_at": wallet.updated_at.isoformat()
        if wallet and wallet.updated_at
        else None,
        "provisioning_status": provisioning_status,
        "is_client_org": await is_client_workspace(organization_id),
    }


@router.get("/ledger")
async def get_ledger(
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    user: UserModel = Depends(get_user_with_selected_organization),
) -> list[dict[str, Any]]:
    rows = await wallet_service.list_ledger(
        user.selected_organization_id, limit=limit, offset=offset
    )
    return [_ledger_dict(row) for row in rows]


@router.post("/top-ups", status_code=201)
async def create_top_up(
    payload: TopUpCreate,
    user: UserModel = Depends(require_client_org_admin),
) -> dict[str, Any]:
    try:
        row = await topup_service.create_top_up_request(
            user.selected_organization_id,
            amount_micros=to_micros(payload.amount_usd),
            method=payload.method,
            reference=payload.reference,
            note=payload.note,
            requested_by=user.id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    return _topup_dict(row)


@router.get("/top-ups")
async def list_top_ups(
    status: str | None = None,
    user: UserModel = Depends(get_user_with_selected_organization),
) -> list[dict[str, Any]]:
    rows = await topup_service.list_top_up_requests(
        user.selected_organization_id, status=status
    )
    return [_topup_dict(row) for row in rows]


@router.get("/invoices")
async def list_invoices(
    status: str | None = None,
    user: UserModel = Depends(get_user_with_selected_organization),
) -> list[dict[str, Any]]:
    rows = await invoice_service.list_invoices(
        user.selected_organization_id, status=status
    )
    return [invoice_service.serialize_invoice(row) for row in rows]


@router.post("/invoices", status_code=201)
async def create_invoice(
    payload: InvoiceCreate,
    user: UserModel = Depends(require_client_org_admin),
) -> dict[str, Any]:
    if payload.period_end <= payload.period_start:
        raise HTTPException(
            status_code=422, detail="period_end must be after period_start"
        )
    row = await invoice_service.build_invoice(
        user.selected_organization_id,
        period_start=payload.period_start,
        period_end=payload.period_end,
    )
    return invoice_service.serialize_invoice(row)


# ---------------------------------------------------------------------------
# Platform billing staff
# ---------------------------------------------------------------------------


@router.get("/admin/top-ups")
async def admin_list_top_ups(
    status: str | None = None, _user: UserModel = BillingStaff
) -> list[dict[str, Any]]:
    rows = await topup_service.list_all_top_up_requests(status=status)
    email_by_org = await resolve_org_owner_emails({row.organization_id for row in rows})
    return [
        _topup_dict(row, owner_email=email_by_org.get(row.organization_id))
        for row in rows
    ]


@router.post("/admin/top-ups/{request_id}/pay")
async def admin_mark_paid(
    request_id: int, _user: UserModel = BillingStaff
) -> dict[str, Any]:
    """Credit the wallet. Idempotent: a second call is a no-op."""
    try:
        row = await topup_service.mark_top_up_paid(request_id, decided_by=_user.id)
    except topup_service.TopUpNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except topup_service.TopUpConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    return _topup_dict(row)


@router.post("/admin/top-ups/{request_id}/reject")
async def admin_reject(
    request_id: int, _user: UserModel = BillingStaff
) -> dict[str, Any]:
    try:
        row = await topup_service.reject_top_up(request_id, decided_by=_user.id)
    except topup_service.TopUpNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except topup_service.TopUpConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    return _topup_dict(row)


@router.get("/admin/invoices")
async def admin_list_invoices(
    status: str | None = None, _user: UserModel = BillingStaff
) -> list[dict[str, Any]]:
    rows = await db_client.list_invoices_all()
    return [invoice_service.serialize_invoice(row) for row in rows]


@router.post("/admin/invoices/{invoice_id}/push")
async def admin_push_invoice(
    invoice_id: int, _user: UserModel = BillingStaff
) -> dict[str, Any]:
    row = await db_client.get_invoice(invoice_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Invoice not found")
    pushed = await push_invoice(row)
    refreshed = await db_client.get_invoice(invoice_id)
    return {
        "pushed": pushed,
        "invoice": invoice_service.serialize_invoice(refreshed or row),
    }


@router.post("/admin/invoices/retry-failed")
async def admin_retry_failed(_user: UserModel = BillingStaff) -> dict[str, int]:
    return {"pushed": await invoice_service.retry_failed_pushes()}


@router.post("/admin/adjustments")
async def admin_adjust(
    organization_id: int, payload: AdjustRequest, _user: UserModel = BillingStaff
) -> dict[str, Any]:
    """A manual ledger entry. The only way to correct the ledger."""
    try:
        row = await wallet_service.record_adjustment(
            organization_id,
            amount_micros=to_micros(payload.amount_usd),
            note=payload.note,
        )
    except wallet_service.InsufficientFunds as exc:
        raise HTTPException(
            status_code=409,
            detail=(
                f"Adjustment would overdraw the wallet: balance "
                f"${from_micros(exc.balance_micros):.2f}, adjustment "
                f"${from_micros(exc.requested_micros):.2f}"
            ),
        ) from None
    return _ledger_dict(row)
