"""Voice catalog pricing and redaction (Phase 3).

Real database for the same reason as the other client-portal tests: the
guarantee under test is that a client response cannot be made to contain a
provider name or a base rate, and that is a property of the query plus the
serialiser, not of a mock.
"""

import pytest

from api.services.voice_catalog.catalog import (
    catalog_facets,
    list_admin_catalog,
    list_client_catalog,
)
from api.services.voice_catalog.pricing import (
    DEFAULT_TIER,
    TIER_VALUES,
    UnknownTier,
    compute_price_per_minute,
    get_tier,
    margin_per_minute,
    parse_tier,
    tier_catalog,
)


async def _price(db_session, provider: str, rate: float):
    return await db_session.upsert_provider_pricing(
        provider, base_rate_per_minute_usd=rate
    )


async def _entry(db_session, **overrides):
    defaults = dict(
        provider="elevenlabs",
        voice_id="voice-1",
        name="Aria",
        tier="standard",
        language="en",
        accent="american",
        gender="female",
        use_cases=["receptionist"],
    )
    defaults.update(overrides)
    return await db_session.create_voice_catalog_entry(**defaults)


# ---------------------------------------------------------------------------
# Pure pricing
# ---------------------------------------------------------------------------


def test_price_is_base_times_tier_multiplier():
    assert compute_price_per_minute(0.10, "economy") == 0.10
    assert compute_price_per_minute(0.10, "standard") == 0.15
    assert compute_price_per_minute(0.10, "premium") == 0.25


def test_price_rounds_to_six_places_so_small_rates_survive():
    # A per-minute rate of $0.0000125 at premium must not collapse to 0.
    assert compute_price_per_minute(0.0000125, "premium") == 0.000031


def test_negative_base_rate_is_clamped_not_propagated():
    assert compute_price_per_minute(-5.0, "premium") == 0.0


def test_missing_base_rate_prices_at_zero():
    assert compute_price_per_minute(None, "standard") == 0.0


def test_unknown_tier_falls_back_to_the_default():
    assert get_tier("ultra").value == DEFAULT_TIER
    assert compute_price_per_minute(0.10, "ultra") == compute_price_per_minute(
        0.10, DEFAULT_TIER
    )


def test_parse_tier_rejects_an_unknown_tier():
    with pytest.raises(UnknownTier):
        parse_tier("ultra")
    with pytest.raises(UnknownTier):
        parse_tier(None)


def test_margin_is_the_difference_and_is_operator_only():
    assert margin_per_minute(0.10, "premium") == 0.15
    assert margin_per_minute(0.10, "economy") == 0.0


def test_tier_catalog_exposes_all_three_with_multipliers():
    tiers = tier_catalog()
    assert [tier["value"] for tier in tiers] == list(TIER_VALUES)
    assert len(tiers) == 3


# ---------------------------------------------------------------------------
# Client list redaction
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_client_entry_carries_no_provider_or_voice_id(db_session):
    await _price(db_session, "elevenlabs", 0.10)
    await _entry(db_session)

    [entry] = await list_client_catalog()

    assert "provider" not in entry
    assert "voice_id" not in entry
    assert "base_rate_per_minute_usd" not in entry
    assert "margin_per_minute_usd" not in entry
    assert "elevenlabs" not in str(entry)
    assert "voice-1" not in str(entry)


@pytest.mark.asyncio
async def test_client_entry_carries_the_computed_price(db_session):
    await _price(db_session, "elevenlabs", 0.10)
    await _entry(db_session, tier="premium")

    [entry] = await list_client_catalog()

    assert entry["price_per_minute_usd"] == 0.25
    assert entry["tier"] == "premium"
    assert entry["tier_label"] == "Premium"
    assert entry["uuid"]


@pytest.mark.asyncio
async def test_admin_entry_carries_the_base_rate_and_margin(db_session):
    await _price(db_session, "elevenlabs", 0.10)
    await _entry(db_session, tier="premium")

    [entry] = await list_admin_catalog()

    assert entry["provider"] == "elevenlabs"
    assert entry["voice_id"] == "voice-1"
    assert entry["base_rate_per_minute_usd"] == 0.10
    assert entry["margin_per_minute_usd"] == 0.15


@pytest.mark.asyncio
async def test_client_list_is_sorted_by_price_then_name(db_session):
    await _price(db_session, "elevenlabs", 0.10)
    await _entry(db_session, voice_id="v-premium", name="Zoe", tier="premium")
    await _entry(db_session, voice_id="v-economy", name="Bob", tier="economy")
    await _entry(db_session, voice_id="v-std", name="Aria", tier="standard")

    prices = [entry["price_per_minute_usd"] for entry in await list_client_catalog()]

    assert prices == sorted(prices)


@pytest.mark.asyncio
async def test_inactive_entries_are_hidden_from_clients_but_not_admins(db_session):
    await _price(db_session, "elevenlabs", 0.10)
    await _entry(db_session, is_active=False)

    assert await list_client_catalog() == []
    assert len(await list_admin_catalog()) == 1


@pytest.mark.asyncio
async def test_entry_with_no_pricing_row_prices_at_zero(db_session):
    await _entry(db_session)
    [entry] = await list_client_catalog()
    assert entry["price_per_minute_usd"] == 0.0


# ---------------------------------------------------------------------------
# Filtering and facets
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_filters_narrow_the_client_list(db_session):
    await _price(db_session, "elevenlabs", 0.10)
    await _entry(db_session, voice_id="v1", name="Aria", language="en", gender="female")
    await _entry(db_session, voice_id="v2", name="Ravi", language="hi", gender="male")

    assert len(await list_client_catalog(language="en")) == 1
    assert len(await list_client_catalog(gender="male")) == 1
    assert len(await list_client_catalog(language="fr")) == 0


@pytest.mark.asyncio
async def test_search_matches_name_and_description(db_session):
    await _price(db_session, "elevenlabs", 0.10)
    await _entry(db_session, voice_id="v1", name="Aria", description="Calm narrator")

    assert len(await list_client_catalog(search="calm")) == 1
    assert len(await list_client_catalog(search="ARIA")) == 1
    assert len(await list_client_catalog(search="nonexistent")) == 0


@pytest.mark.asyncio
async def test_facets_are_derived_from_the_active_entries(db_session):
    await _price(db_session, "elevenlabs", 0.10)
    await _entry(
        db_session,
        voice_id="v1",
        language="en",
        accent="american",
        gender="female",
        use_cases=["receptionist", "sales"],
    )
    await _entry(
        db_session,
        voice_id="v2",
        language="hi",
        accent="hindi",
        gender="male",
        use_cases=["sales"],
    )

    facets = await catalog_facets()

    assert facets["languages"] == ["en", "hi"]
    assert facets["genders"] == ["female", "male"]
    assert facets["use_cases"] == ["receptionist", "sales"]
    assert facets["tiers"] == list(TIER_VALUES)


# ---------------------------------------------------------------------------
# Persistence
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_pricing_upsert_is_idempotent(db_session):
    await _price(db_session, "elevenlabs", 0.10)
    await _price(db_session, "elevenlabs", 0.20)

    rows = await db_session.list_provider_pricing(active_only=False)
    assert len(rows) == 1
    assert rows[0].base_rate_per_minute_usd == 0.20


@pytest.mark.asyncio
async def test_duplicate_provider_voice_id_is_rejected(db_session):
    from sqlalchemy.exc import IntegrityError

    await _entry(db_session, voice_id="dup")
    with pytest.raises(IntegrityError):
        await _entry(db_session, voice_id="dup")


@pytest.mark.asyncio
async def test_update_bumps_revision(db_session):
    entry = await _entry(db_session)
    original = entry.revision
    updated = await db_session.update_voice_catalog_entry(
        entry.uuid, changes={"tier": "premium"}
    )
    assert updated.revision == original + 1
    assert updated.tier == "premium"


@pytest.mark.asyncio
async def test_update_rejects_a_stale_revision(db_session):
    entry = await _entry(db_session)
    with pytest.raises(ValueError):
        await db_session.update_voice_catalog_entry(
            entry.uuid, changes={"name": "New"}, expected_revision=entry.revision + 5
        )


@pytest.mark.asyncio
async def test_create_rejects_an_unknown_tier(db_session):
    with pytest.raises(UnknownTier):
        await _entry(db_session, tier="ultra")


@pytest.mark.asyncio
async def test_delete_removes_the_entry(db_session):
    entry = await _entry(db_session)
    assert await db_session.delete_voice_catalog_entry(entry.uuid) is True
    assert await db_session.get_voice_catalog_entry(entry.uuid) is None
    assert await db_session.delete_voice_catalog_entry(entry.uuid) is False


@pytest.mark.asyncio
async def test_import_platform_voices_skips_existing_and_creates_new(
    db_session, monkeypatch
):
    import uuid
    from types import SimpleNamespace

    from api.routes.voice_catalog import (
        VoiceCatalogImportRequest,
        import_platform_voices,
    )
    from api.schemas.voices import VoiceInfo, VoicesResponse

    existing_id = f"imp-existing-{uuid.uuid4().hex[:6]}"
    new_id = f"imp-new-{uuid.uuid4().hex[:6]}"
    await _price(db_session, "elevenlabs", 0.10)
    await _entry(db_session, voice_id=existing_id, name="Existing")

    async def fake_voices(provider: str, **_kwargs):
        return VoicesResponse(
            provider=provider,
            voices=[
                VoiceInfo(voice_id=existing_id, name="Existing"),
                VoiceInfo(
                    voice_id=new_id,
                    name="Imported Voice",
                    description="Warm",
                    language="en",
                    gender="female",
                ),
            ],
        )

    monkeypatch.setattr(
        "api.services.configuration.voice_catalog.get_platform_connection_voices",
        fake_voices,
    )

    result = await import_platform_voices(
        VoiceCatalogImportRequest(provider="elevenlabs", tier="standard"),
        _user=SimpleNamespace(id=1),
    )

    assert result["created_count"] == 1
    assert result["skipped_count"] == 1
    assert result["entries"][0]["voice_id"] == new_id
    assert result["entries"][0]["price_per_minute_usd"] == 0.15
