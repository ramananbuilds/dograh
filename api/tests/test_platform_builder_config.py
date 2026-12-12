"""Platform superadmin Agent Builder LLM configuration tests."""

from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from api import constants
from api.routes.main import health
from api.routes.platform_providers import router
from api.services.auth.depends import require_platform_admin
from api.services.configuration.platform_connections import (
    AGENT_BUILDER_PROVIDER,
    available_platform_providers,
)
from api.services.workflow.builder_runtime import model as builder_model


def _make_admin_app() -> FastAPI:
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[require_platform_admin] = lambda: SimpleNamespace(
        id=1, is_superuser=True
    )
    return app


async def _clear_builder_rows(db_session) -> None:
    rows = await db_session.list_platform_provider_connections(
        provider=AGENT_BUILDER_PROVIDER, active_only=False
    )
    for row in rows:
        await db_session.delete_platform_provider_connection(row.uuid)


@pytest.mark.asyncio
async def test_builder_config_crud_and_secret_preservation(db_session, monkeypatch):
    await _clear_builder_rows(db_session)
    monkeypatch.setattr(constants, "BUILDER_BASE_URL", "")
    monkeypatch.setattr(constants, "BUILDER_API_KEY", "")
    monkeypatch.setattr(constants, "BUILDER_MODEL", "")

    app = _make_admin_app()
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        try:
            initial = await client.get("/platform/builder-config")
            assert initial.status_code == 200
            assert initial.json()["effective_source"] == "mps"
            assert initial.json()["has_api_key"] is False
            assert (await health()).builder_custom_endpoint is False

            saved = await client.put(
                "/platform/builder-config",
                json={
                    "base_url": "https://api.openai.com/v1",
                    "model": "gpt-4.1",
                    "api_key": "sk-builder-secret",
                    "is_active": True,
                },
            )
            assert saved.status_code == 200
            body = saved.json()
            assert body["effective_source"] == "database"
            assert body["is_active"] is True
            assert body["base_url"] == "https://api.openai.com/v1"
            assert body["model"] == "gpt-4.1"
            assert body["has_api_key"] is True
            assert "sk-builder-secret" not in saved.text

            # Health and runtime pick up the DB config immediately.
            assert (await health()).builder_custom_endpoint is True
            assert await builder_model.builder_service_key(1) == "sk-builder-secret"
            resolved = await builder_model._custom_builder_config()
            assert resolved == (
                "https://api.openai.com/v1/chat/completions",
                "sk-builder-secret",
                "gpt-4.1",
            )

            # Reserved provider must not leak into provisioning or connections list.
            listed = await client.get("/platform/provider-connections")
            assert listed.status_code == 200
            assert all(
                item["provider"] != AGENT_BUILDER_PROVIDER for item in listed.json()
            )
            assert AGENT_BUILDER_PROVIDER not in await available_platform_providers()

            rejected = await client.post(
                "/platform/provider-connections",
                json={"name": "Bad", "provider": "agent_builder", "credentials": {}},
            )
            assert rejected.status_code == 422

            # Updating URL/model without api_key preserves the stored secret.
            updated = await client.put(
                "/platform/builder-config",
                json={
                    "base_url": "http://localhost:11434/v1",
                    "model": "qwen2.5-coder:32b",
                    "is_active": True,
                },
            )
            assert updated.status_code == 200
            assert updated.json()["has_api_key"] is True
            assert await builder_model.builder_service_key(1) == "sk-builder-secret"

            # Explicit clear_api_key drops the secret (valid for local Ollama/vLLM).
            cleared = await client.put(
                "/platform/builder-config",
                json={
                    "base_url": "http://localhost:11434/v1",
                    "model": "qwen2.5-coder:32b",
                    "clear_api_key": True,
                    "is_active": True,
                },
            )
            assert cleared.status_code == 200
            assert cleared.json()["has_api_key"] is False
            assert await builder_model.builder_service_key(1) == "custom-builder"

            # Delete reverts to env/MPS.
            deleted = await client.delete("/platform/builder-config")
            assert deleted.status_code == 204
            after_delete = await client.get("/platform/builder-config")
            assert after_delete.json()["effective_source"] == "mps"
            assert (await health()).builder_custom_endpoint is False
        finally:
            await _clear_builder_rows(db_session)


@pytest.mark.asyncio
async def test_builder_config_validation_rejects_bad_urls_and_missing_model():
    app = _make_admin_app()
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        bad_url = await client.put(
            "/platform/builder-config",
            json={"base_url": "ftp://invalid", "model": "gpt-4.1", "is_active": True},
        )
        assert bad_url.status_code == 422

        missing_model = await client.put(
            "/platform/builder-config",
            json={
                "base_url": "https://api.openai.com/v1",
                "model": "",
                "is_active": True,
            },
        )
        assert missing_model.status_code == 422


@pytest.mark.asyncio
async def test_builder_config_requires_platform_admin():
    app = FastAPI()
    app.include_router(router)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/platform/builder-config")
    assert response.status_code == 401


@pytest.mark.asyncio
async def test_promote_org_provider_connection_creates_updates_and_guards_client_org(
    db_session, monkeypatch
):
    user, _ = await db_session.get_or_create_user_by_provider_id("promote-test-user")
    operator_org, _ = await db_session.get_or_create_organization_by_provider_id(
        org_provider_id="promote-test-org", user_id=user.id
    )
    org_conn = await db_session.create_provider_connection(
        operator_org.id,
        name="Operator ElevenLabs",
        provider="elevenlabs",
        credentials={"api_key": "el-secret-key-1"},
        connection_settings={"region": "us"},
    )

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[require_platform_admin] = lambda: SimpleNamespace(
        id=user.id,
        is_superuser=True,
        selected_organization_id=operator_org.id,
    )

    monkeypatch.setattr(
        "api.routes.platform_providers.is_client_workspace",
        lambda org_id: _async_bool(org_id != operator_org.id),
    )

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        try:
            promoted = await client.post(
                f"/platform/provider-connections/from-org/{org_conn.uuid}"
            )
            assert promoted.status_code == 200
            body = promoted.json()
            assert body["name"] == "Operator ElevenLabs"
            assert body["provider"] == "elevenlabs"
            assert body["is_active"] is True
            assert body["configured_credentials"] == ["api_key"]
            assert body["connection_settings"] == {
                "region": "us",
                "source_org_connection_uuid": str(org_conn.uuid),
            }
            assert "el-secret-key-1" not in promoted.text

            # Re-promoting after rotating credentials updates the existing platform row.
            await db_session.update_provider_connection(
                operator_org.id,
                org_conn.uuid,
                changes={
                    "name": "Renamed ElevenLabs",
                    "credentials": {"api_key": "el-secret-key-2"},
                },
            )
            synced = await client.post(
                f"/platform/provider-connections/from-org/{org_conn.uuid}"
            )
            assert synced.status_code == 200
            assert synced.json()["uuid"] == body["uuid"]
            assert synced.json()["name"] == "Renamed ElevenLabs"

            stored = await db_session.get_platform_provider_connection(body["uuid"])
            assert stored is not None
            assert stored.credentials == {"api_key": "el-secret-key-2"}

            # Promoting a second workspace account for the same provider preserves both rows.
            second_org_conn = await db_session.create_provider_connection(
                operator_org.id,
                name="Dedicated ElevenLabs",
                provider="elevenlabs",
                credentials={"api_key": "el-secret-dedicated"},
                connection_settings={},
            )
            promoted_second = await client.post(
                f"/platform/provider-connections/from-org/{second_org_conn.uuid}"
            )
            assert promoted_second.status_code == 200
            assert promoted_second.json()["uuid"] != body["uuid"]
            assert promoted_second.json()["name"] == "Dedicated ElevenLabs"

            # Reject when impersonating a client workspace.
            app.dependency_overrides[require_platform_admin] = lambda: SimpleNamespace(
                id=user.id,
                is_superuser=True,
                selected_organization_id=operator_org.id + 999,
            )
            blocked = await client.post(
                f"/platform/provider-connections/from-org/{org_conn.uuid}"
            )
            assert blocked.status_code == 403
        finally:
            rows = await db_session.list_platform_provider_connections(
                provider="elevenlabs", active_only=False
            )
            for row in rows:
                await db_session.delete_platform_provider_connection(row.uuid)


async def _async_bool(value: bool) -> bool:
    return value
