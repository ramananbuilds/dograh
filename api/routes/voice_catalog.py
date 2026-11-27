"""Voice catalog and pricing API (client portal, Phase 3).

Two audiences on one router:

* **Client** — ``GET /voice-catalog``: active entries, priced, **no provider
  names**. This is the only catalog surface a client can reach.
* **Platform admin** — the CRUD underneath, gated by
  ``require_platform_admin``. Base rates are operator COGS and never appear in
  a client response.

The price is always derived (base rate x tier multiplier); no endpoint accepts
a price, so there is no way to store one that disagrees with the formula.
"""

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

from api.db import db_client
from api.db.models import UserModel
from api.services.auth.depends import (
    get_user_with_selected_organization,
    require_platform_admin,
)
from api.services.voice_catalog.catalog import (
    catalog_facets,
    list_admin_catalog,
    list_client_catalog,
)
from api.services.voice_catalog.pricing import (
    TIER_VALUES,
    UnknownTier,
    tier_catalog,
)

router = APIRouter(prefix="/voice-catalog", tags=["voice-catalog"])
PlatformAdmin = Depends(require_platform_admin)


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------


class ProviderPricingUpsert(BaseModel):
    provider: str = Field(min_length=1, max_length=64)
    base_rate_per_minute_usd: float = Field(ge=0)
    notes: str | None = None
    is_active: bool = True


class VoiceCatalogEntryCreate(BaseModel):
    provider: str = Field(min_length=1, max_length=64)
    voice_id: str = Field(min_length=1, max_length=128)
    name: str = Field(min_length=1, max_length=128)
    tier: str = Field(default="standard")
    description: str | None = None
    language: str | None = None
    accent: str | None = None
    gender: str | None = None
    age: str | None = None
    use_cases: list[str] = Field(default_factory=list)
    preview_url: str | None = None
    is_active: bool = True


class VoiceCatalogEntryUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    tier: str | None = None
    description: str | None = None
    language: str | None = None
    accent: str | None = None
    gender: str | None = None
    age: str | None = None
    use_cases: list[str] | None = None
    preview_url: str | None = None
    is_active: bool | None = None
    revision: int | None = None


def _unknown_tier(exc: UnknownTier) -> HTTPException:
    return HTTPException(
        status_code=422,
        detail=f"Unknown quality tier; expected one of {', '.join(TIER_VALUES)}",
    )


# ---------------------------------------------------------------------------
# Client
# ---------------------------------------------------------------------------


@router.get("")
async def get_client_catalog(
    language: str | None = None,
    gender: str | None = None,
    accent: str | None = None,
    tier: str | None = None,
    use_case: str | None = None,
    search: str | None = None,
    _user: UserModel = Depends(get_user_with_selected_organization),
) -> list[dict[str, Any]]:
    """Active voices with a per-minute price. No provider names."""
    return await list_client_catalog(
        language=language,
        gender=gender,
        accent=accent,
        tier=tier,
        use_case=use_case,
        search=search,
    )


@router.get("/facets")
async def get_catalog_facets(
    _user: UserModel = Depends(get_user_with_selected_organization),
) -> dict[str, list[str]]:
    """Distinct filter values, so a client UI does not hard-code the taxonomy."""
    return await catalog_facets()


# ---------------------------------------------------------------------------
# Admin: pricing
# ---------------------------------------------------------------------------


@router.get("/admin/pricing")
async def list_pricing(_user: UserModel = PlatformAdmin) -> list[dict[str, Any]]:
    rows = await db_client.list_provider_pricing(active_only=False)
    return [
        {
            "provider": row.provider,
            "base_rate_per_minute_usd": float(row.base_rate_per_minute_usd or 0.0),
            "notes": row.notes,
            "is_active": row.is_active,
            "updated_at": row.updated_at.isoformat() if row.updated_at else None,
        }
        for row in rows
    ]


@router.put("/admin/pricing")
async def upsert_pricing(
    payload: ProviderPricingUpsert, _user: UserModel = PlatformAdmin
) -> dict[str, Any]:
    row = await db_client.upsert_provider_pricing(
        payload.provider,
        base_rate_per_minute_usd=payload.base_rate_per_minute_usd,
        notes=payload.notes,
        is_active=payload.is_active,
    )
    return {
        "provider": row.provider,
        "base_rate_per_minute_usd": float(row.base_rate_per_minute_usd or 0.0),
        "notes": row.notes,
        "is_active": row.is_active,
    }


@router.delete("/admin/pricing/{provider}", status_code=204)
async def delete_pricing(
    provider: str, _user: UserModel = PlatformAdmin
) -> Response:
    if not await db_client.delete_provider_pricing(provider):
        raise HTTPException(status_code=404, detail="Provider pricing not found")
    return Response(status_code=204)


@router.get("/admin/tiers")
async def get_tiers(_user: UserModel = PlatformAdmin) -> list[dict[str, Any]]:
    return tier_catalog()


# ---------------------------------------------------------------------------
# Admin: catalog CRUD
# ---------------------------------------------------------------------------


@router.get("/admin/entries")
async def list_entries(_user: UserModel = PlatformAdmin) -> list[dict[str, Any]]:
    return await list_admin_catalog()


@router.post("/admin/entries", status_code=201)
async def create_entry(
    payload: VoiceCatalogEntryCreate, _user: UserModel = PlatformAdmin
) -> dict[str, Any]:
    try:
        row = await db_client.create_voice_catalog_entry(
            provider=payload.provider,
            voice_id=payload.voice_id,
            name=payload.name,
            tier=payload.tier,
            description=payload.description,
            language=payload.language,
            accent=payload.accent,
            gender=payload.gender,
            age=payload.age,
            use_cases=payload.use_cases,
            preview_url=payload.preview_url,
            is_active=payload.is_active,
        )
    except UnknownTier as exc:
        raise _unknown_tier(exc) from None

    base_rate = await _base_rate(row.provider)
    return _admin_entry(row, base_rate)


@router.patch("/admin/entries/{entry_uuid}")
async def update_entry(
    entry_uuid: str, payload: VoiceCatalogEntryUpdate, _user: UserModel = PlatformAdmin
) -> dict[str, Any]:
    existing = await db_client.get_voice_catalog_entry(entry_uuid)
    if existing is None:
        raise HTTPException(status_code=404, detail="Voice catalog entry not found")
    if payload.revision is not None and payload.revision != existing.revision:
        raise HTTPException(
            status_code=409, detail="Voice catalog entry changed; refresh and retry"
        )

    changes = {
        key: value
        for key, value in payload.model_dump(exclude_unset=True).items()
        if key != "revision"
    }
    try:
        row = await db_client.update_voice_catalog_entry(
            entry_uuid, changes=changes, expected_revision=payload.revision
        )
    except UnknownTier as exc:
        raise _unknown_tier(exc) from None
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None

    if row is None:  # pragma: no cover - deleted between the two reads
        raise HTTPException(status_code=404, detail="Voice catalog entry not found")
    return _admin_entry(row, await _base_rate(row.provider))


@router.delete("/admin/entries/{entry_uuid}", status_code=204)
async def delete_entry(entry_uuid: str, _user: UserModel = PlatformAdmin) -> Response:
    if not await db_client.delete_voice_catalog_entry(entry_uuid):
        raise HTTPException(status_code=404, detail="Voice catalog entry not found")
    return Response(status_code=204)


async def _base_rate(provider: str) -> float:
    row = await db_client.get_provider_pricing(provider)
    return float(row.base_rate_per_minute_usd or 0.0) if row else 0.0


def _admin_entry(row, base_rate: float) -> dict[str, Any]:
    from api.services.voice_catalog.catalog import _entry_to_admin_dict

    return _entry_to_admin_dict(row, base_rate)