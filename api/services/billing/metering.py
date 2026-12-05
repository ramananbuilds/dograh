"""Metering: turn a finished call into a ledger row (client portal, Phase 4).

Hooks the existing run-completion path **without editing pipecat**
(REBRAND-AND-UPSTREAM-STRATEGY.md §10, §13.4: ``services/pipecat/**`` and
``services/workflow/**`` are upstream territory and every upstream feature
lands there). ``api/tasks/workflow_completion.py`` already runs a checkpointed
list of post-call steps and retries the unfinished ones; metering is one more
step in that list, so it inherits the retry and the exactly-once claim.

The price is resolved from the catalog snapshot the run actually used, not from
whatever the catalog says today — a tier change tomorrow must not reprice
yesterday's calls.
"""

from typing import Any

from loguru import logger

from api.db import db_client
from api.services.billing.money import cost_micros
from api.services.billing.wallet import InsufficientFunds, debit_for_run


def _duration_seconds(run: Any) -> int:
    usage_info = getattr(run, "usage_info", None) or {}
    try:
        return max(0, int(usage_info.get("call_duration_seconds") or 0))
    except (TypeError, ValueError):
        return 0


async def _resolve_price(run: Any) -> dict[str, Any]:
    """The catalog entry and per-minute price this run should be billed at.

    Checks ``initial_context["voice_catalog_entry_uuid"]`` first (stamped by
    catalog-driven callers). When absent, falls back to the run's pinned TTS
    provider + voice in ``model_configuration_snapshot``, and finally to the
    provider's base rate (or ``"default"`` fallback pricing) at the standard
    quality tier so uncatalogued voices do not silently bill at zero when
    provider pricing is configured.
    """
    from api.services.voice_catalog.pricing import (
        DEFAULT_TIER,
        compute_price_per_minute,
    )

    entry = None
    context = getattr(run, "initial_context", None) or {}
    entry_uuid = context.get("voice_catalog_entry_uuid")
    if entry_uuid:
        entry = await db_client.get_voice_catalog_entry(
            str(entry_uuid), active_only=False
        )
        if entry is None:
            logger.warning(
                "Run {} names unknown catalog entry {}",
                getattr(run, "id", None),
                entry_uuid,
            )

    tts_provider, tts_voice = _tts_provider_and_voice_from_run(run)
    if entry is None and tts_provider and tts_voice:
        entry = await db_client.get_voice_catalog_entry_by_voice_id(
            tts_provider, tts_voice
        )

    if entry is not None:
        return {
            "entry": entry,
            "voice_name": entry.name,
            "provider": entry.provider,
            "tier": entry.tier,
            "price_per_minute_usd": compute_price_per_minute(
                await _base_rate(entry.provider), entry.tier
            ),
        }

    base_rate = await _base_rate(tts_provider)
    if base_rate <= 0:
        base_rate = await _base_rate("default")
    if base_rate <= 0:
        return {
            "entry": None,
            "voice_name": tts_voice,
            "provider": tts_provider,
            "tier": None,
            "price_per_minute_usd": 0.0,
        }

    return {
        "entry": None,
        "voice_name": tts_voice,
        "provider": tts_provider,
        "tier": DEFAULT_TIER,
        "price_per_minute_usd": compute_price_per_minute(base_rate, DEFAULT_TIER),
    }


def _tts_provider_and_voice_from_run(run: Any) -> tuple[str | None, str | None]:
    """Extract (provider, voice_id) from the run's pinned model snapshot."""
    snapshot = getattr(run, "model_configuration_snapshot", None) or {}
    services = snapshot.get("services") if isinstance(snapshot, dict) else None
    tts = services.get("tts") if isinstance(services, dict) else None
    if not isinstance(tts, dict):
        return None, None
    provider = tts.get("provider")
    settings = tts.get("settings")
    voice = settings.get("voice") if isinstance(settings, dict) else None
    if not provider or not voice:
        return None, None
    return str(provider), str(voice)


async def _base_rate(provider: str | None) -> float:
    if not provider:
        return 0.0
    row = await db_client.get_provider_pricing(provider)
    return float(row.base_rate_per_minute_usd or 0.0) if row else 0.0


async def record_run_usage(workflow_run_id: int) -> None:
    """Write the ledger row for one completed run.

    Never raises. It runs inside the completion task, whose contract is that a
    failed step is checkpointed and retried — but a metering failure must not
    be able to make a *completed call* look like a failed one to the caller, so
    the error is logged and swallowed. The retry path is the sweeper, and the
    debit's own ``workflow_run_id`` idempotency is what makes that safe.
    """
    try:
        run = await db_client.get_workflow_run_by_id(workflow_run_id)
        if run is None:
            logger.warning("Metering skipped: run {} not found", workflow_run_id)
            return

        organization_id = await _organization_id_for_run(run)
        if organization_id is None:
            logger.warning(
                "Metering skipped: run {} has no organization", workflow_run_id
            )
            return

        resolved = await _resolve_price(run)
        entry = resolved["entry"]
        duration = _duration_seconds(run)
        price = float(resolved["price_per_minute_usd"] or 0.0)
        cost = cost_micros(price, duration)

        await debit_for_run(
            organization_id,
            workflow_run_id=workflow_run_id,
            cost_micros=cost,
            workflow_id=getattr(run, "workflow_id", None),
            voice_catalog_entry_uuid=getattr(entry, "uuid", None),
            voice_name=resolved.get("voice_name"),
            provider=resolved.get("provider"),
            tier=resolved.get("tier"),
            duration_seconds=duration,
            price_per_minute_usd=price,
            kind="call",
        )
        logger.info(
            "Metered run {} for org {}: {}s at ${:.4f}/min = {} micros",
            workflow_run_id,
            organization_id,
            duration,
            price,
            cost,
        )
    except InsufficientFunds as exc:
        # The balance ran out mid-call. The call already happened and the
        # platform already paid the provider, so the row is written at zero
        # rather than dropped: the ledger must still show the call happened.
        logger.warning(
            "Run {} could not be billed (balance {} < {}); recording a zero-cost row",
            workflow_run_id,
            exc.balance_micros,
            exc.requested_micros,
        )
        await _record_zero_cost_row(workflow_run_id, exc)
    except Exception:
        logger.opt(exception=True).error("Metering failed for run {}", workflow_run_id)


async def _organization_id_for_run(run: Any) -> int | None:
    workflow = getattr(run, "workflow", None)
    organization_id = getattr(workflow, "organization_id", None)
    if organization_id is not None:
        return organization_id
    # Fall back to the run's own context, which carries the org for runs whose
    # workflow row was not eager-loaded.
    context = getattr(run, "initial_context", None) or {}
    value = context.get("organization_id")
    return int(value) if isinstance(value, int) else None


async def _record_zero_cost_row(workflow_run_id: int, exc: InsufficientFunds) -> None:
    """Write the run to the ledger at zero cost.

    Uses the same idempotent debit path with a zero amount, so a retry cannot
    produce two rows and a later top-up does not retroactively bill the call.
    """
    try:
        run = await db_client.get_workflow_run_by_id(workflow_run_id)
        organization_id = await _organization_id_for_run(run) if run else None
        if organization_id is None:
            return
        await debit_for_run(
            organization_id,
            workflow_run_id=workflow_run_id,
            cost_micros=0,
            workflow_id=getattr(run, "workflow_id", None),
            duration_seconds=_duration_seconds(run),
            kind="call",
        )
    except Exception:
        logger.opt(exception=True).error(
            "Could not record the zero-cost row for run {}", workflow_run_id
        )
