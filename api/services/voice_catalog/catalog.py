"""Voice catalog: the client-facing list, with prices and no provider names."""

from api.db import db_client
from api.db.models import VoiceCatalogEntryModel
from api.services.voice_catalog.pricing import (
    compute_price_per_minute,
    get_tier,
    tier_catalog,
)


def _entry_to_client_dict(entry: VoiceCatalogEntryModel, base_rate: float) -> dict:
    """Client-facing shape.

    Deliberately **no** ``provider`` and no ``voice_id``: the provider is the
    platform's supplier and the voice id is provider-specific, so either one
    would tell a client who the platform buys from (GAP-ANALYSIS §5). The
    catalog uuid is the client's handle; resolving it to a provider voice is
    what the agent builder does server-side.
    """
    tier = get_tier(entry.tier)
    return {
        "uuid": entry.uuid,
        "name": entry.name,
        "description": entry.description,
        "language": entry.language,
        "accent": entry.accent,
        "gender": entry.gender,
        "age": entry.age,
        "use_cases": list(entry.use_cases or []),
        "tier": tier.value,
        "tier_label": tier.label,
        "price_per_minute_usd": compute_price_per_minute(base_rate, tier.value),
        "preview_url": entry.preview_url,
    }


def _entry_to_admin_dict(entry: VoiceCatalogEntryModel, base_rate: float) -> dict:
    """Operator-facing shape: adds the provider, the base rate and the margin."""
    tier = get_tier(entry.tier)
    client = _entry_to_client_dict(entry, base_rate)
    return {
        **client,
        "provider": entry.provider,
        "voice_id": entry.voice_id,
        "base_rate_per_minute_usd": round(float(base_rate or 0.0), 6),
        "margin_per_minute_usd": round(
            client["price_per_minute_usd"] - float(base_rate or 0.0), 6
        ),
        "is_active": entry.is_active,
        "revision": entry.revision,
        "created_at": entry.created_at.isoformat() if entry.created_at else None,
        "updated_at": entry.updated_at.isoformat() if entry.updated_at else None,
    }


async def _base_rate_by_provider() -> dict[str, float]:
    rows = await db_client.list_provider_pricing(active_only=True)
    return {row.provider: float(row.base_rate_per_minute_usd or 0.0) for row in rows}


async def list_client_catalog(
    *,
    language: str | None = None,
    gender: str | None = None,
    accent: str | None = None,
    tier: str | None = None,
    use_case: str | None = None,
    search: str | None = None,
) -> list[dict]:
    """Active entries, priced, with no provider names.

    Filtering happens in Python rather than SQL because the price is derived
    (base rate x tier) and the tier predicate belongs with the same code that
    computes it — a SQL-side filter would be a second definition of the formula.
    """
    entries = await db_client.list_voice_catalog_entries(active_only=True)
    base_rates = await _base_rate_by_provider()

    needle = (search or "").strip().lower()
    results: list[dict] = []
    for entry in entries:
        if language and (entry.language or "").lower() != language.lower():
            continue
        if gender and (entry.gender or "").lower() != gender.lower():
            continue
        if accent and (entry.accent or "").lower() != accent.lower():
            continue
        if tier and (entry.tier or "") != tier:
            continue
        if use_case and use_case.lower() not in [
            str(item).lower() for item in (entry.use_cases or [])
        ]:
            continue
        if (
            needle
            and needle
            not in " ".join(
                filter(
                    None,
                    [
                        entry.name,
                        entry.description,
                        entry.language,
                        entry.accent,
                        entry.gender,
                    ],
                )
            ).lower()
        ):
            continue

        results.append(
            _entry_to_client_dict(entry, base_rates.get(entry.provider, 0.0))
        )

    results.sort(key=lambda item: (item["price_per_minute_usd"], item["name"]))
    return results


async def list_admin_catalog() -> list[dict]:
    """Every entry with provider, base rate and margin, for the admin CRUD."""
    entries = await db_client.list_voice_catalog_entries(active_only=False)
    base_rates = await _base_rate_by_provider()
    return [
        _entry_to_admin_dict(entry, base_rates.get(entry.provider, 0.0))
        for entry in entries
    ]


async def catalog_facets() -> dict[str, list[str]]:
    """Distinct values a client can filter on, derived from the active entries."""
    entries = await db_client.list_voice_catalog_entries(active_only=True)

    def _distinct(values: list[str]) -> list[str]:
        return sorted({value for value in values if value})

    return {
        "languages": _distinct([entry.language or "" for entry in entries]),
        "accents": _distinct([entry.accent or "" for entry in entries]),
        "genders": _distinct([entry.gender or "" for entry in entries]),
        "tiers": [tier["value"] for tier in tier_catalog()],
        "use_cases": sorted(
            {case for entry in entries for case in (entry.use_cases or [])}
        ),
    }
