"""Client dashboard queries (client portal, Phase 6).

Every number here comes from the ``usage_events`` ledger or from
``workflow_runs`` — never from the provider, and never from the platform's own
cost data. A client sees what they were charged, not what the platform paid.

Read-only and org-scoped: the caller's ``organization_id`` is a required
argument to every function, so there is no unscoped fallback to forget.
"""

from typing import Any

from sqlalchemy import func, select

from api.db import db_client
from api.db.models import (
    UsageEventModel,
    WorkflowModel,
    WorkflowRunModel,
)
from api.enums import WorkflowRunState
from api.services.billing.money import from_micros


async def _call_rows(organization_id: int) -> list[UsageEventModel]:
    async with db_client.async_session() as session:
        result = await session.execute(
            select(UsageEventModel)
            .where(
                UsageEventModel.organization_id == organization_id,
                UsageEventModel.kind == "call",
            )
            .order_by(UsageEventModel.id)
        )
        return list(result.scalars().all())


def _percentile(values: list[int], percentile: float) -> float:
    """Nearest-rank percentile.

    Nearest-rank rather than interpolation: with a handful of calls, an
    interpolated p95 invents a value no call actually had, and a client asking
    "how long is a typical call" is better served by a real one.
    """
    if not values:
        return 0.0
    ordered = sorted(values)
    rank = max(1, int(round(percentile / 100.0 * len(ordered))))
    return float(ordered[min(rank, len(ordered)) - 1])


async def build_summary(organization_id: int) -> dict[str, Any]:
    """The client dashboard payload."""
    rows = await _call_rows(organization_id)

    durations = [int(row.duration_seconds or 0) for row in rows]
    total_cost = sum(int(row.cost_micros or 0) for row in rows)
    total_seconds = sum(durations)

    by_voice: dict[str, dict[str, Any]] = {}
    for row in rows:
        key = row.voice_name or "Unknown voice"
        entry = by_voice.setdefault(
            key,
            {"voice": key, "calls": 0, "seconds": 0, "cost_micros": 0},
        )
        entry["calls"] += 1
        entry["seconds"] += int(row.duration_seconds or 0)
        entry["cost_micros"] += int(row.cost_micros or 0)

    spend_by_voice = sorted(
        (
            {
                "voice": entry["voice"],
                "calls": entry["calls"],
                "seconds": entry["seconds"],
                "cost_usd": from_micros(entry["cost_micros"]),
            }
            for entry in by_voice.values()
        ),
        key=lambda item: item["cost_usd"],
        reverse=True,
    )

    from api.services.billing.wallet import get_wallet

    wallet = await get_wallet(organization_id)
    balance = int(wallet.balance_micros or 0) if wallet else 0

    return {
        "organization_id": organization_id,
        "calls": len(rows),
        "talk_seconds": total_seconds,
        "cost_usd": from_micros(total_cost),
        "balance_usd": from_micros(balance),
        "average_duration_seconds": (
            round(total_seconds / len(rows), 1) if rows else 0.0
        ),
        "p95_duration_seconds": _percentile(durations, 95),
        "success_rate": await _success_rate(organization_id),
        "active_calls": await _active_calls(organization_id),
        "spend_by_voice": spend_by_voice,
    }


async def _success_rate(organization_id: int) -> float | None:
    """Completed runs over finished runs, as a 0-1 ratio.

    ``None`` when nothing has finished, which is different from a 0% success
    rate and must render differently: "no calls yet" is not "every call failed".
    """
    # Runs carry no organization_id of their own; the org is on the workflow.
    async with db_client.async_session() as session:
        finished = await session.scalar(
            select(func.count())
            .select_from(WorkflowRunModel)
            .join(WorkflowModel, WorkflowRunModel.workflow_id == WorkflowModel.id)
            .where(
                WorkflowModel.organization_id == organization_id,
                WorkflowRunModel.state == WorkflowRunState.COMPLETED.value,
            )
        )
        total = await session.scalar(
            select(func.count())
            .select_from(WorkflowRunModel)
            .join(WorkflowModel, WorkflowRunModel.workflow_id == WorkflowModel.id)
            .where(
                WorkflowModel.organization_id == organization_id,
                WorkflowRunModel.state.in_(
                    [WorkflowRunState.COMPLETED.value, WorkflowRunState.RUNNING.value]
                ),
            )
        )
    if not total:
        return None
    return round(int(finished or 0) / int(total), 4)


async def _active_calls(organization_id: int) -> int:
    """Calls in flight right now.

    Counted from the concurrency service when it is reachable, because that is
    the same counter the platform enforces limits against; a Redis outage falls
    back to counting ``running`` rows rather than reporting zero, which would be
    a lie.
    """
    try:
        from api.services.call_concurrency.service import call_concurrency

        return int(await call_concurrency.get_org_active_calls(organization_id))
    except Exception:
        async with db_client.async_session() as session:
            return int(
                await session.scalar(
                    select(func.count())
                    .select_from(WorkflowRunModel)
                    .join(
                        WorkflowModel, WorkflowRunModel.workflow_id == WorkflowModel.id
                    )
                    .where(
                        WorkflowModel.organization_id == organization_id,
                        WorkflowRunModel.state == WorkflowRunState.RUNNING.value,
                    )
                )
                or 0
            )
