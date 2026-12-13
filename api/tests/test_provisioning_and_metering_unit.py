"""Unit tests for multi-provider provisioning spec and metering price fallback."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from api.services.billing import metering
from api.services.organization_provisioning import _build_multi_provider_spec


def test_build_multi_provider_spec_maps_each_role_to_supporting_provider():
    spec = _build_multi_provider_spec(
        [
            ("openai", "conn-openai"),
            ("deepgram", "conn-deepgram"),
            ("elevenlabs", "conn-elevenlabs"),
        ]
    )

    assert spec["version"] == 3
    assert spec["mode"] == "pipeline"
    assert spec["llm"]["provider_connection_uuid"] == "conn-openai"
    assert spec["embeddings"]["provider_connection_uuid"] == "conn-openai"
    assert spec["stt"]["provider_connection_uuid"] == "conn-deepgram"
    assert spec["tts"]["provider_connection_uuid"] == "conn-elevenlabs"


def test_build_multi_provider_spec_falls_back_to_primary_for_single_provider():
    spec = _build_multi_provider_spec([("elevenlabs", "conn-only")])
    for role in ("llm", "stt", "tts", "embeddings"):
        assert spec[role]["provider_connection_uuid"] == "conn-only"


@pytest.mark.asyncio
async def test_resolve_price_falls_back_to_provider_base_rate_for_uncatalogued_voice(
    monkeypatch,
):
    monkeypatch.setattr(
        metering.db_client,
        "get_voice_catalog_entry_by_voice_id",
        AsyncMock(return_value=None),
    )

    async def get_pricing(provider: str):
        if provider == "elevenlabs":
            return SimpleNamespace(base_rate_per_minute_usd=0.08)
        return None

    monkeypatch.setattr(metering.db_client, "get_provider_pricing", get_pricing)

    run = SimpleNamespace(
        id=42,
        initial_context={},
        model_configuration_snapshot={
            "version": 3,
            "mode": "pipeline",
            "services": {
                "tts": {
                    "provider": "elevenlabs",
                    "settings": {"voice": "custom-voice-1"},
                }
            },
        },
    )

    resolved = await metering._resolve_price(run)

    # 0.08 base x standard tier (1.5) = 0.12/min
    assert resolved["price_per_minute_usd"] == 0.12
    assert resolved["provider"] == "elevenlabs"
    assert resolved["voice_name"] == "custom-voice-1"
    assert resolved["tier"] == "standard"


@pytest.mark.asyncio
async def test_resolve_price_uses_default_fallback_pricing_when_provider_unpriced(
    monkeypatch,
):
    monkeypatch.setattr(
        metering.db_client,
        "get_voice_catalog_entry_by_voice_id",
        AsyncMock(return_value=None),
    )

    async def get_pricing(provider: str):
        if provider == "default":
            return SimpleNamespace(base_rate_per_minute_usd=0.04)
        return None

    monkeypatch.setattr(metering.db_client, "get_provider_pricing", get_pricing)

    run = SimpleNamespace(
        id=43,
        initial_context={},
        model_configuration_snapshot={
            "version": 3,
            "mode": "pipeline",
            "services": {
                "tts": {
                    "provider": "cartesia",
                    "settings": {"voice": "uncatalogued"},
                }
            },
        },
    )

    resolved = await metering._resolve_price(run)

    # 0.04 base x standard tier (1.5) = 0.06/min
    assert resolved["price_per_minute_usd"] == 0.06
    assert resolved["provider"] == "cartesia"
    assert resolved["tier"] == "standard"
