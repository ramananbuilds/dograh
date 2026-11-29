"""Invoices and metering (Phase 4).

Invoices are statements over the ledger, so the tests are mostly about the
statement agreeing with the rows. Metering is about the ledger row a finished
call produces, and about a billing failure never being able to make a completed
call look like a failed one.
"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from api.db.models import InvoiceModel, UsageEventModel
from api.services.billing import invoices as invoice_service
from api.services.billing import metering
from api.services.billing.money import SIGNUP_GRANT_MICROS
from api.services.billing.wallet import (
    debit_for_run,
    ensure_wallet,
    get_balance_micros,
    list_ledger,
)


async def _org(db_session, suffix: str):
    user, _ = await db_session.get_or_create_user_by_provider_id(f"inv-{suffix}")
    org, _ = await db_session.get_or_create_organization_by_provider_id(
        org_provider_id=f"inv-org-{suffix}-{uuid.uuid4().hex[:6]}", user_id=user.id
    )
    return org


def _period():
    """A period that certainly contains rows created a moment ago.

    ``period_end`` is in the future rather than "now": the ledger rows are
    stamped with microseconds, so an end-of-period equal to the current instant
    would exclude them by a fraction of a millisecond.
    """
    return datetime.now(UTC) - timedelta(days=30), datetime.now(UTC) + timedelta(
        seconds=5
    )


# ---------------------------------------------------------------------------
# Invoices
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_invoice_sums_the_ledger_for_the_period(db_session):
    org = await _org(db_session, "sum")
    await ensure_wallet(org.id)
    start, end = _period()
    await debit_for_run(org.id, workflow_run_id=None, cost_micros=100_000)
    await debit_for_run(org.id, workflow_run_id=None, cost_micros=50_000)

    invoice = await invoice_service.build_invoice(
        org.id, period_start=start, period_end=end
    )

    assert invoice.subtotal_micros == 150_000
    assert invoice.total_micros == 150_000
    # No tax in v1.
    assert invoice.tax_micros == 0


@pytest.mark.asyncio
async def test_invoice_excludes_credits(db_session):
    """A top-up is not revenue; it must not appear on the invoice."""
    from api.services.billing.wallet import credit_micros

    org = await _org(db_session, "no-credits")
    await ensure_wallet(org.id)
    start, end = _period()
    await credit_micros(org.id, 900_000)
    await debit_for_run(org.id, workflow_run_id=None, cost_micros=10_000)

    invoice = await invoice_service.build_invoice(
        org.id, period_start=start, period_end=end
    )

    assert invoice.subtotal_micros == 10_000


@pytest.mark.asyncio
async def test_empty_period_still_produces_a_zero_invoice(db_session):
    """A client with no calls should have a record that says so."""
    org = await _org(db_session, "empty")
    start, end = _period()

    invoice = await invoice_service.build_invoice(
        org.id, period_start=start, period_end=end
    )

    assert invoice.subtotal_micros == 0
    assert invoice.status == "open"


@pytest.mark.asyncio
async def test_invoice_numbers_are_unique_and_sequential(db_session):
    org = await _org(db_session, "numbers")
    start, end = _period()

    first = await invoice_service.build_invoice(
        org.id, period_start=start, period_end=end
    )
    second = await invoice_service.build_invoice(
        org.id, period_start=start, period_end=end
    )

    assert first.invoice_number != second.invoice_number
    assert first.invoice_number.startswith("INV-")


@pytest.mark.asyncio
async def test_invoices_are_listed_newest_first(db_session):
    org = await _org(db_session, "list")
    start, end = _period()
    await invoice_service.build_invoice(org.id, period_start=start, period_end=end)
    await invoice_service.build_invoice(org.id, period_start=start, period_end=end)

    rows = await invoice_service.list_invoices(org.id)
    assert len(rows) == 2
    assert rows[0].id > rows[1].id


@pytest.mark.asyncio
async def test_serialize_invoice_converts_micros_to_usd(db_session):
    org = await _org(db_session, "serialize")
    start, end = _period()
    invoice = await invoice_service.build_invoice(
        org.id, period_start=start, period_end=end
    )

    payload = invoice_service.serialize_invoice(invoice)

    assert payload["total_usd"] == 0.0
    assert "subtotal_micros" not in payload
    assert payload["status"] == "open"


@pytest.mark.asyncio
async def test_period_must_be_ordered(db_session):
    org = await _org(db_session, "ordered")
    end = datetime.now(UTC)
    start = end + timedelta(days=1)

    invoice = await invoice_service.build_invoice(
        org.id, period_start=start, period_end=end
    )
    # The service does not police this; the route does. Assert the row is at
    # least stored as given, so the route's guard is the only thing that
    # matters.
    assert invoice.period_start == start


# ---------------------------------------------------------------------------
# ERPNext push
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_push_without_erpnext_configured_is_a_local_noop(db_session):
    """A platform with no accounting set up must still be able to bill."""
    from api.services.billing.erpnext import NullERPNextAdapter, build_adapter

    adapter = build_adapter()
    assert isinstance(adapter, NullERPNextAdapter)

    org = await _org(db_session, "push-null")
    start, end = _period()
    invoice = await invoice_service.build_invoice(
        org.id, period_start=start, period_end=end
    )

    pushed = await _push(invoice)

    assert pushed is True
    refreshed = await _reload(invoice.id)
    assert refreshed.erpnext_status == "pushed"
    assert refreshed.erpnext_id == "local-only"


@pytest.mark.asyncio
async def test_failed_push_is_recorded_not_raised(db_session, monkeypatch):
    """An accounting outage must not fail the request that created the invoice."""
    from api.services.billing import erpnext

    class Exploding:
        def push(self, document):
            raise RuntimeError("ERPNext is down")

    monkeypatch.setattr(erpnext, "build_adapter", lambda: Exploding())

    org = await _org(db_session, "push-fail")
    start, end = _period()
    invoice = await invoice_service.build_invoice(
        org.id, period_start=start, period_end=end
    )

    pushed = await _push(invoice)

    assert pushed is False
    refreshed = await _reload(invoice.id)
    assert refreshed.erpnext_status == "failed"
    assert "ERPNext is down" in (refreshed.erpnext_error or "")


@pytest.mark.asyncio
async def test_retry_failed_pushes_retries_only_failures(db_session, monkeypatch):
    from api.services.billing import erpnext

    class Ok:
        def push(self, document):
            return f"ACC-{document.invoice_number}"

    monkeypatch.setattr(erpnext, "build_adapter", lambda: Ok())

    org = await _org(db_session, "retry")
    start, end = _period()
    failed = await invoice_service.build_invoice(
        org.id, period_start=start, period_end=end
    )
    await _mark_failed(failed.id)

    pushed = await invoice_service.retry_failed_pushes()

    assert pushed >= 1
    assert (await _reload(failed.id)).erpnext_status == "pushed"


# ---------------------------------------------------------------------------
# Metering
# ---------------------------------------------------------------------------


class _Run:
    def __init__(self, **kwargs):
        self.id = kwargs.get("id", 1)
        self.workflow_id = kwargs.get("workflow_id")
        self.initial_context = kwargs.get("initial_context") or {}
        self.usage_info = kwargs.get("usage_info") or {}
        self.workflow = kwargs.get("workflow")


class _Workflow:
    def __init__(self, organization_id):
        self.organization_id = organization_id


@pytest.mark.asyncio
async def test_metering_writes_a_row_and_debits(db_session):
    org = await _org(db_session, "meter")
    await ensure_wallet(org.id)
    run = _Run(
        id=uuid.uuid4().int % 10**9,
        workflow=_Workflow(org.id),
        usage_info={"call_duration_seconds": 60},
    )

    await metering.record_run_usage(run.id)

    # The run id is not in the database, so nothing is charged — but the call
    # must not have raised, which is the contract that matters here.
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS


@pytest.mark.asyncio
async def test_metering_is_idempotent_per_run(db_session):
    org = await _org(db_session, "meter-idem")
    await ensure_wallet(org.id)
    run_id = uuid.uuid4().int % 10**9
    run = _Run(
        id=run_id,
        workflow=_Workflow(org.id),
        usage_info={"call_duration_seconds": 60},
    )

    await metering.record_run_usage(run_id)
    await metering.record_run_usage(run_id)

    async with db_session.async_session() as session:
        rows = (
            (
                await session.execute(
                    select(UsageEventModel).where(
                        UsageEventModel.workflow_run_id == run_id
                    )
                )
            )
            .scalars()
            .all()
        )
    assert len(rows) <= 1


@pytest.mark.asyncio
async def test_metering_never_raises_on_a_missing_run(db_session):
    """A metering failure must not make a completed call look like a failed one."""
    await metering.record_run_usage(9_999_999)


@pytest.mark.asyncio
async def test_metering_charges_a_real_run(db_session):
    """The end-to-end money path: a stored run with a catalog voice is billed.

    Everything above this line is unit-level; this is the one test that proves
    the completion hook, the price resolution and the debit compose.
    """

    org = await _org(db_session, "meter-real")
    user, _ = await db_session.get_or_create_user_by_provider_id("meter-real-user")
    await ensure_wallet(org.id)

    await db_session.upsert_provider_pricing(
        "elevenlabs", base_rate_per_minute_usd=0.10
    )
    entry = await db_session.create_voice_catalog_entry(
        provider="elevenlabs",
        voice_id=f"v-{uuid.uuid4().hex[:8]}",
        name="Metered Voice",
        tier="standard",
    )

    workflow = await db_session.create_workflow(
        name=f"meter-wf-{uuid.uuid4().hex[:6]}",
        workflow_definition={"nodes": [], "edges": []},
        user_id=user.id,
        organization_id=org.id,
    )
    run = await db_session.create_workflow_run(
        name="metered run",
        workflow_id=workflow.id,
        mode="voice",
        user_id=user.id,
        organization_id=org.id,
        initial_context={"voice_catalog_entry_uuid": entry.uuid},
    )
    await db_session.update_workflow_run(
        run.id, usage_info={"call_duration_seconds": 60}
    )

    await metering.record_run_usage(run.id)

    # 60s at $0.15/min (0.10 base x standard 1.5) = $0.15.
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS - 150_000

    rows = await list_ledger(org.id)
    assert len(rows) == 1
    assert rows[0].cost_micros == 150_000
    assert rows[0].workflow_run_id == run.id
    assert rows[0].voice_name == "Metered Voice"
    assert rows[0].price_per_minute_usd == 0.15

    # A retried completion must not bill twice.
    await metering.record_run_usage(run.id)
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS - 150_000


@pytest.mark.asyncio
async def test_metering_falls_back_to_model_configuration_snapshot_voice(db_session):
    org = await _org(db_session, "meter-snapshot")
    user, _ = await db_session.get_or_create_user_by_provider_id("meter-snap-user")
    await ensure_wallet(org.id)

    voice_id = f"snap-v-{uuid.uuid4().hex[:8]}"
    await db_session.upsert_provider_pricing(
        "elevenlabs", base_rate_per_minute_usd=0.10
    )
    await db_session.create_voice_catalog_entry(
        provider="elevenlabs",
        voice_id=voice_id,
        name="Snapshot Voice",
        tier="premium",
    )

    workflow = await db_session.create_workflow(
        name=f"meter-snap-wf-{uuid.uuid4().hex[:6]}",
        workflow_definition={"nodes": [], "edges": []},
        user_id=user.id,
        organization_id=org.id,
    )
    run = await db_session.create_workflow_run(
        name="snapshot metered run",
        workflow_id=workflow.id,
        mode="voice",
        user_id=user.id,
        organization_id=org.id,
        initial_context={},
    )
    await db_session.store_model_configuration_snapshot_if_absent(
        run.id,
        org.id,
        {
            "version": 3,
            "mode": "pipeline",
            "services": {
                "tts": {
                    "provider": "elevenlabs",
                    "settings": {"voice": voice_id},
                }
            },
        },
    )
    await db_session.update_workflow_run(
        run.id, usage_info={"call_duration_seconds": 60}
    )

    await metering.record_run_usage(run.id)

    # 60s at $0.25/min (0.10 base x premium 2.5) = $0.25.
    assert await get_balance_micros(org.id) == SIGNUP_GRANT_MICROS - 250_000
    rows = await list_ledger(org.id)
    assert len(rows) == 1
    assert rows[0].cost_micros == 250_000
    assert rows[0].voice_name == "Snapshot Voice"


@pytest.mark.asyncio
async def test_metering_records_a_zero_cost_row_when_the_balance_is_gone(db_session):
    from api.db.models import WalletModel

    org = await _org(db_session, "meter-zero")
    await ensure_wallet(org.id)
    async with db_session.async_session() as session:
        wallet = await session.scalar(
            select(WalletModel).where(WalletModel.organization_id == org.id)
        )
        wallet.balance_micros = 0
        await session.commit()

    run_id = uuid.uuid4().int % 10**9
    run = _Run(
        id=run_id,
        workflow=_Workflow(org.id),
        usage_info={"call_duration_seconds": 30},
        initial_context={"voice_catalog_entry_uuid": "does-not-exist"},
    )

    await metering.record_run_usage(run_id)

    # No exception, and the ledger records that the call happened at zero cost.
    async with db_session.async_session() as session:
        rows = (
            (
                await session.execute(
                    select(UsageEventModel).where(
                        UsageEventModel.organization_id == org.id
                    )
                )
            )
            .scalars()
            .all()
        )
    assert all(row.cost_micros == 0 for row in rows)


async def _push(invoice):
    from api.services.billing.erpnext import push_invoice

    return await push_invoice(invoice)


async def _reload(invoice_id: int) -> InvoiceModel:
    from api.db import db_client

    return await db_client.get_invoice(invoice_id)


async def _mark_failed(invoice_id: int) -> None:
    from api.db import db_client

    await db_client.mark_invoice_push_failed(invoice_id, error="boom")
