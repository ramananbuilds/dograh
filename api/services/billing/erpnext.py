"""ERPNext (Frappe) invoice push (client portal, Phase 4).

An adapter, not a client: the platform's accounting is a custom
Frappe/ERPNext instance reached over its REST API, and the shape of that
instance — which doctype, which fields, which endpoint — is the platform's
business, not this code's. Everything instance-specific lives behind
:class:`ERPNextAdapter` so a different accounting backend is a new adapter
rather than a rewrite of the billing routes.

The push is **best effort and retryable**. An invoice is a record of work
already done; failing to file it must not fail the request that created it, and
must not lose it either. So ``push_invoice`` records the attempt on the invoice
row (``erpnext_status`` / ``erpnext_error``) and the admin screen can retry.
"""

from dataclasses import dataclass
from typing import Any, Protocol

import httpx
from loguru import logger

from api.constants import (
    BILLING_CURRENCY,
    ERPNext_API_KEY,
    ERPNext_API_SECRET,
    ERPNext_API_URL,
)


@dataclass(frozen=True)
class InvoiceDocument:
    """What the accounting system needs to create an invoice."""

    invoice_number: str
    organization_id: int
    organization_name: str
    period_start: str
    period_end: str
    subtotal_usd: float
    tax_usd: float
    total_usd: float
    line_items: list[dict[str, Any]]


class ERPNextAdapter(Protocol):
    """Files one invoice with the accounting system."""

    def push(self, document: InvoiceDocument) -> str:
        """Return the remote document id. Raises on failure."""


class ERPNextRESTAdapter:
    """Files invoices with a Frappe/ERPNext instance over its REST API.

    ``doctype`` and ``field_map`` are constructor arguments because they are
    properties of the *instance*, not of this code: a Frappe install can rename
    or add custom fields, and hard-coding them here would make the adapter
    silently wrong on the next instance.
    """

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        api_secret: str,
        doctype: str = "Sales Invoice",
        timeout: float = 15.0,
    ):
        self.base_url = base_url.rstrip("/")
        self._api_key = api_key
        self._api_secret = api_secret
        self.doctype = doctype
        self.timeout = timeout

    def push(self, document: InvoiceDocument) -> str:
        payload = _document_payload(document, self.doctype)
        response = httpx.post(
            f"{self.base_url}/api/resource/{self.doctype}",
            json=payload,
            headers={
                "Authorization": f"token {self._api_key}:{self._api_secret}",
                "Content-Type": "application/json",
            },
            timeout=self.timeout,
        )
        response.raise_for_status()
        body = response.json() if response.content else {}
        name = (body.get("data") or {}).get("name")
        if not name:
            raise ValueError(
                f"{self.doctype} create returned no document name: {body!r}"
            )
        return str(name)


class NullERPNextAdapter:
    """Discards invoices.

    The default when no ERPNext is configured. A platform that has not set up
    accounting should still be able to bill locally; the invoice exists in
    ``invoices`` either way, and pushing is a separate concern.
    """

    def push(self, document: InvoiceDocument) -> str:
        logger.info(
            "ERPNext is not configured; invoice {} recorded locally only",
            document.invoice_number,
        )
        return "local-only"


def _document_payload(document: InvoiceDocument, doctype: str) -> dict[str, Any]:
    """The Frappe document body.

    Field names are the standard Sales Invoice ones; an instance with custom
    fields overrides this by subclassing rather than by configuring a map, so
    there is exactly one place to look.
    """
    return {
        "doctype": doctype,
        "name": document.invoice_number,
        "customer": document.organization_name,
        "posting_date": document.period_end[:10],
        "due_date": document.period_end[:10],
        "currency": BILLING_CURRENCY,
        "items": document.line_items,
        "total": round(document.total_usd, 6),
        "taxes": [],
        "remarks": (
            f"Platform usage {document.period_start} to {document.period_end} "
            f"(organization {document.organization_id})"
        ),
    }


def build_adapter() -> ERPNextAdapter:
    """The configured adapter, or the null one when ERPNext is not set up."""
    if not (ERPNext_API_URL and ERPNext_API_KEY and ERPNext_API_SECRET):
        return NullERPNextAdapter()
    return ERPNextRESTAdapter(
        base_url=ERPNext_API_URL,
        api_key=ERPNext_API_KEY,
        api_secret=ERPNext_API_SECRET,
    )


async def push_invoice(invoice) -> bool:
    """Push one invoice row and record the outcome on it.

    Returns whether the push succeeded. Never raises: the caller is an admin
    action or a background retry, and an accounting outage must not surface as a
    500 on an unrelated request.
    """
    from datetime import UTC, datetime

    from api.services.billing.money import from_micros

    adapter = build_adapter()
    document = InvoiceDocument(
        invoice_number=invoice.invoice_number,
        organization_id=invoice.organization_id,
        organization_name=await _organization_name(invoice.organization_id),
        period_start=invoice.period_start.isoformat(),
        period_end=invoice.period_end.isoformat(),
        subtotal_usd=from_micros(invoice.subtotal_micros),
        tax_usd=from_micros(invoice.tax_micros),
        total_usd=from_micros(invoice.total_micros),
        line_items=[
            {
                "item_code": "platform-usage",
                "description": (
                    f"Platform usage {invoice.period_start:%Y-%m} "
                    f"(organization {invoice.organization_id})"
                ),
                "qty": 1,
                "rate": round(from_micros(invoice.total_micros), 6),
            }
        ],
    )

    try:
        remote_id = adapter.push(document)
    except Exception as exc:  # noqa: BLE001 - recorded, not raised
        logger.opt(exception=True).error(
            "ERPNext push failed for invoice {}", invoice.invoice_number
        )
        await _record_push_failure(invoice.id, str(exc))
        return False

    await _record_push_success(invoice.id, remote_id, datetime.now(UTC))
    return True


async def _organization_name(organization_id: int) -> str:
    """The organization's label for the invoice.

    Falls back to the id: an invoice with a slightly wrong customer label is a
    bookkeeping nuisance, while a missing invoice is a lost receivable.
    """
    from api.db import db_client

    try:
        label = await db_client.get_organization_provider_id(organization_id)
    except Exception:
        logger.opt(exception=True).warning(
            "Could not resolve a name for organization {}", organization_id
        )
        return f"Organization {organization_id}"
    return label or f"Organization {organization_id}"


async def _record_push_success(invoice_id: int, remote_id: str, when) -> None:
    from api.db import db_client

    await db_client.mark_invoice_pushed(
        invoice_id, erpnext_id=remote_id, pushed_at=when
    )


async def _record_push_failure(invoice_id: int, error: str) -> None:
    from api.db import db_client

    await db_client.mark_invoice_push_failed(invoice_id, error=error[:2000])
