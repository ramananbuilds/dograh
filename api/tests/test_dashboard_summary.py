"""Client dashboard summary (Phase 6).

Real database: the numbers are aggregates over the ledger and the run table, and
a mocked session would only assert that the mock was called.
"""

import uuid

import pytest

from api.db.models import WorkflowModel, WorkflowRunModel
from api.enums import WorkflowRunState
from api.services.billing.wallet import debit_for_run, ensure_wallet
from api.services.dashboard.summary import build_summary


async def _org(db_session, suffix: str):
    user, _ = await db_session.get_or_create_user_by_provider_id(f"dash-{suffix}")
    org, _ = await db_session.get_or_create_organization_by_provider_id(
        org_provider_id=f"dash-org-{suffix}-{uuid.uuid4().hex[:6]}", user_id=user.id
    )
    return user, org


async def _run(db_session, org, user, *, state: str, duration: int | None = None):
    workflow = await db_session.create_workflow(
        name=f"dash-wf-{uuid.uuid4().hex[:6]}",
        workflow_definition={"nodes": [], "edges": []},
        user_id=user.id,
        organization_id=org.id,
    )
    run = await db_session.create_workflow_run(
        name="dash run",
        workflow_id=workflow.id,
        mode="voice",
        user_id=user.id,
        organization_id=org.id,
    )
    if state != WorkflowRunState.INITIALIZED.value:
        await db_session.update_workflow_run(run.id, state=state)
    if duration is not None:
        await db_session.update_workflow_run(
            run.id, usage_info={"call_duration_seconds": duration}
        )
    return run


@pytest.mark.asyncio
async def test_empty_org_reports_zeroes_not_an_error(db_session):
    _, org = await _org(db_session, "empty")

    summary = await build_summary(org.id)

    assert summary["calls"] == 0
    assert summary["cost_usd"] == 0.0
    assert summary["talk_seconds"] == 0
    # No finished calls is not a 0% success rate.
    assert summary["success_rate"] is None
    assert summary["spend_by_voice"] == []


@pytest.mark.asyncio
async def test_summary_counts_calls_and_cost(db_session):
    user, org = await _org(db_session, "counts")
    await ensure_wallet(org.id)
    await debit_for_run(
        org.id,
        workflow_run_id=None,
        cost_micros=150_000,
        voice_name="Aria",
        duration_seconds=60,
    )
    await debit_for_run(
        org.id,
        workflow_run_id=None,
        cost_micros=75_000,
        voice_name="Ravi",
        duration_seconds=30,
    )

    summary = await build_summary(org.id)

    assert summary["calls"] == 2
    assert summary["cost_usd"] == 0.225
    assert summary["talk_seconds"] == 90
    assert summary["average_duration_seconds"] == 45.0


@pytest.mark.asyncio
async def test_spend_by_voice_is_sorted_by_cost(db_session):
    user, org = await _org(db_session, "by-voice")
    await ensure_wallet(org.id)
    await debit_for_run(
        org.id, workflow_run_id=None, cost_micros=100_000, voice_name="Cheap"
    )
    await debit_for_run(
        org.id, workflow_run_id=None, cost_micros=900_000, voice_name="Pricey"
    )

    summary = await build_summary(org.id)

    assert [row["voice"] for row in summary["spend_by_voice"]] == ["Pricey", "Cheap"]
    assert summary["spend_by_voice"][0]["cost_usd"] == 0.9


@pytest.mark.asyncio
async def test_p95_is_a_real_observed_duration(db_session):
    """Nearest-rank, so the number is one a call actually had."""
    user, org = await _org(db_session, "p95")
    await ensure_wallet(org.id)
    for index in range(1, 21):
        await debit_for_run(
            org.id,
            workflow_run_id=None,
            cost_micros=1,
            duration_seconds=index * 10,
        )

    summary = await build_summary(org.id)

    # Nearest-rank p95 over 20 values: rank ceil(0.95 x 20) = 19, so the 19th
    # value (190s) — not an interpolated 200s no call ever had.
    assert summary["p95_duration_seconds"] == 190.0
    assert summary["p95_duration_seconds"] in {i * 10 for i in range(1, 21)}


@pytest.mark.asyncio
async def test_success_rate_is_completed_over_finished(db_session):
    user, org = await _org(db_session, "success")
    await _run(db_session, org, user, state=WorkflowRunState.COMPLETED.value)
    await _run(db_session, org, user, state=WorkflowRunState.COMPLETED.value)
    await _run(db_session, org, user, state=WorkflowRunState.COMPLETED.value)
    await _run(db_session, org, user, state=WorkflowRunState.RUNNING.value)

    summary = await build_summary(org.id)

    assert summary["success_rate"] == 0.75


@pytest.mark.asyncio
async def test_summary_is_scoped_to_the_organization(db_session):
    user_a, org_a = await _org(db_session, "scope-a")
    user_b, org_b = await _org(db_session, "scope-b")
    await ensure_wallet(org_a.id)
    await debit_for_run(org_a.id, workflow_run_id=None, cost_micros=500_000)

    assert (await build_summary(org_a.id))["calls"] == 1
    assert (await build_summary(org_b.id))["calls"] == 0


@pytest.mark.asyncio
async def test_summary_never_mentions_a_provider(db_session):
    """No provider name may reach a client, in any field."""
    user, org = await _org(db_session, "no-provider")
    await ensure_wallet(org.id)
    await debit_for_run(
        org.id,
        workflow_run_id=None,
        cost_micros=1_000,
        voice_name="Aria",
        provider="elevenlabs",
        tier="standard",
    )

    summary = await build_summary(org.id)

    assert "elevenlabs" not in str(summary)
    assert "provider" not in summary
    # The client sees the price, never the base rate or the margin.
    assert "base_rate_per_minute_usd" not in str(summary)


@pytest.mark.asyncio
async def test_balance_is_reported(db_session):
    user, org = await _org(db_session, "balance")
    await ensure_wallet(org.id)
    await debit_for_run(org.id, workflow_run_id=None, cost_micros=250_000)

    summary = await build_summary(org.id)

    assert summary["balance_usd"] == 0.75