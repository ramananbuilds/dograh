"""Platform-owned provider connections and one-click provisioning (Phase 2).

Real database: the guarantees under test are "a platform connection's
credentials never leave through the summary" and "provisioning copies rather
than references", both of which are properties of the SQL and the transaction,
not of a mock.
"""

import pytest
from sqlalchemy import select

from api.db.models import ProviderConnectionModel
from api.services.configuration.platform_connections import (
    PlatformConnectionNotFound,
    materialize_org_connection,
    platform_connection_summary,
    resolve_platform_connection,
)
from api.services.organization_provisioning import (
    ProvisioningError,
    configure_org_provider_connection,
    is_organization_provisioned,
    list_pending_provisioning,
    list_provisioning_overview,
    provision_organization,
    provisioning_status,
    remove_org_provider_connection,
)


async def _make_org(db_session, suffix: str):
    user, _ = await db_session.get_or_create_user_by_provider_id(f"prov-{suffix}")
    org, _ = await db_session.get_or_create_organization_by_provider_id(
        org_provider_id=f"prov-org-{suffix}", user_id=user.id
    )
    return user, org


async def _platform_connection(db_session, *, provider="elevenlabs", credentials=None):
    return await db_session.create_platform_provider_connection(
        name=f"Platform {provider}",
        provider=provider,
        credentials=credentials
        if credentials is not None
        else {"api_key": "sk-platform-secret"},
    )


# ---------------------------------------------------------------------------
# Redaction
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_summary_never_includes_credential_values(db_session):
    row = await _platform_connection(
        db_session, credentials={"api_key": "sk-live-123", "secret": "shh"}
    )

    summary = platform_connection_summary(row)

    assert "sk-live-123" not in str(summary)
    assert "shh" not in str(summary)
    assert summary["configured_credentials"] == ["api_key", "secret"]


@pytest.mark.asyncio
async def test_summary_hides_secret_like_connection_settings(db_session):
    row = await db_session.create_platform_provider_connection(
        name="With settings",
        provider="elevenlabs",
        credentials={"api_key": "sk-1"},
        connection_settings={
            "base_url": "https://api.example.com",
            "proxy_token": "leak-me",
            "api_key_header": "leak-me-too",
        },
    )

    summary = platform_connection_summary(row)

    assert summary["connection_settings"] == {"base_url": "https://api.example.com"}


@pytest.mark.asyncio
async def test_summary_reports_only_populated_credentials(db_session):
    row = await _platform_connection(
        db_session, credentials={"api_key": "sk-1", "empty": "", "none": None}
    )
    assert platform_connection_summary(row)["configured_credentials"] == ["api_key"]


# ---------------------------------------------------------------------------
# Platform connection CRUD
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_resolve_returns_credentials_internally(db_session):
    await _platform_connection(db_session, provider="deepgram")
    resolved = await resolve_platform_connection("deepgram")
    assert resolved.credentials["api_key"] == "sk-platform-secret"


@pytest.mark.asyncio
async def test_resolve_raises_when_provider_missing(db_session):
    with pytest.raises(PlatformConnectionNotFound):
        await resolve_platform_connection("no-such-provider")


@pytest.mark.asyncio
async def test_resolve_skips_inactive_connections(db_session):
    row = await _platform_connection(db_session, provider="cartesia")
    await db_session.update_platform_provider_connection(row.uuid, is_active=False)

    with pytest.raises(PlatformConnectionNotFound):
        await resolve_platform_connection("cartesia")


@pytest.mark.asyncio
async def test_update_bumps_revision(db_session):
    row = await _platform_connection(db_session)
    original_revision = row.revision
    updated = await db_session.update_platform_provider_connection(
        row.uuid, name="Renamed"
    )
    assert updated.revision == original_revision + 1
    assert updated.name == "Renamed"


@pytest.mark.asyncio
async def test_delete_removes_the_row(db_session):
    row = await _platform_connection(db_session)
    assert await db_session.delete_platform_provider_connection(row.uuid) is True
    assert await db_session.get_platform_provider_connection(row.uuid) is None
    assert await db_session.delete_platform_provider_connection(row.uuid) is False


# ---------------------------------------------------------------------------
# Materialisation
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_materialize_creates_an_org_scoped_copy(db_session):
    _, org = await _make_org(db_session, "materialize")
    await _platform_connection(
        db_session, provider="elevenlabs", credentials={"api_key": "sk-copy"}
    )

    uuid = await materialize_org_connection(org.id, provider="elevenlabs")

    row = await db_session.get_provider_connection(org.id, uuid)
    assert row is not None
    assert row.organization_id == org.id
    assert row.credentials == {"api_key": "sk-copy"}


@pytest.mark.asyncio
async def test_materialize_raises_when_platform_has_no_such_provider(db_session):
    _, org = await _make_org(db_session, "materialize-missing")
    with pytest.raises(PlatformConnectionNotFound):
        await materialize_org_connection(org.id, provider="twilio")


# ---------------------------------------------------------------------------
# Provisioning
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_new_organization_is_pending(db_session):
    _, org = await _make_org(db_session, "pending")
    # Gate is opt-in: no provisioning row keeps legacy/self-hosted orgs allowed,
    # while an explicit pending record blocks until provisioned.
    assert await is_organization_provisioned(org.id) is True
    assert (await provisioning_status(org.id))["status"] == "pending"
    await db_session.record_provisioning_pending(org.id)
    assert await is_organization_provisioned(org.id) is False


@pytest.mark.asyncio
async def test_organization_appears_in_the_pending_list(db_session):
    _, org = await _make_org(db_session, "listed")
    pending = await list_pending_provisioning()
    assert org.id in [row["organization_id"] for row in pending]


@pytest.mark.asyncio
async def test_provisioning_without_a_platform_connection_fails_with_a_reason(
    db_session,
):
    _, org = await _make_org(db_session, "no-provider")

    with pytest.raises(ProvisioningError) as excinfo:
        await provision_organization(org.id)

    assert "no active platform provider connection" in str(excinfo.value).lower()
    status = await provisioning_status(org.id)
    assert status["status"] == "failed"
    assert "platform provider" in status["detail"].lower()
    assert await is_organization_provisioned(org.id) is False


@pytest.mark.asyncio
async def test_provisioning_with_credentials_is_idempotent(db_session):
    user, org = await _make_org(db_session, "idempotent")
    await _platform_connection(db_session, provider="elevenlabs")

    first = await provision_organization(org.id, provisioned_by=user.id)
    assert first["status"] == "provisioned"
    assert await is_organization_provisioned(org.id) is True

    async def org_connection_count() -> int:
        async with db_session.async_session() as session:
            rows = (
                (
                    await session.execute(
                        select(ProviderConnectionModel).where(
                            ProviderConnectionModel.organization_id == org.id
                        )
                    )
                )
                .scalars()
                .all()
            )
            return len(rows)

    assert await org_connection_count() == 1

    # A second click must not create a second connection.
    second = await provision_organization(org.id, provisioned_by=user.id)
    assert second["status"] == "provisioned"
    assert await org_connection_count() == 1


@pytest.mark.asyncio
async def test_provisioned_organization_leaves_the_pending_list(db_session):
    user, org = await _make_org(db_session, "leaves-pending")
    await _platform_connection(db_session)

    await provision_organization(org.id, provisioned_by=user.id)

    pending = await list_pending_provisioning()
    assert org.id not in [row["organization_id"] for row in pending]


@pytest.mark.asyncio
async def test_provisioning_with_empty_credentials_fails_and_says_why(db_session):
    _, org = await _make_org(db_session, "empty-creds")
    await db_session.create_platform_provider_connection(
        name="Empty", provider="elevenlabs", credentials={}
    )

    with pytest.raises(ProvisioningError) as excinfo:
        await provision_organization(org.id)

    assert "no credentials" in str(excinfo.value).lower()
    assert (await provisioning_status(org.id))["status"] == "failed"


@pytest.mark.asyncio
async def test_force_reprovision_is_allowed(db_session):
    user, org = await _make_org(db_session, "force")
    await _platform_connection(db_session, provider="elevenlabs")
    await provision_organization(org.id, provisioned_by=user.id)

    # A forced re-run must not raise even though the org is already provisioned.
    result = await provision_organization(org.id, provisioned_by=user.id, force=True)
    assert result["status"] == "provisioned"


@pytest.mark.asyncio
async def test_provisioning_records_who_and_when(db_session):
    user, org = await _make_org(db_session, "recorded-by")
    await _platform_connection(db_session)

    await provision_organization(org.id, provisioned_by=user.id)

    row = await db_session.get_organization_provisioning(org.id)
    assert row.provisioned_by == user.id
    assert row.provisioned_at is not None
    assert "elevenlabs" in (row.detail or "")


@pytest.mark.asyncio
async def test_overview_lists_configured_providers_without_secrets_and_blocks_backfilled_force(
    db_session,
):
    user, client_org = await _make_org(db_session, "overview-client")
    _, operator_org = await _make_org(db_session, "overview-operator")
    await db_session.record_provisioned(
        operator_org.id,
        detail="Backfilled: organization predates provisioning",
        provisioned_by=None,
    )
    await _platform_connection(
        db_session,
        provider="elevenlabs",
        credentials={"api_key": "super-secret-never-return"},
    )
    await provision_organization(client_org.id, provisioned_by=user.id)

    overview = await list_provisioning_overview()
    assert "elevenlabs" in overview["available_providers"]
    assert "super-secret-never-return" not in str(overview)

    by_id = {row["organization_id"]: row for row in overview["organizations"]}
    client_row = by_id[client_org.id]
    assert client_row["status"] == "provisioned"
    assert client_row["is_backfilled"] is False
    assert any(
        conn["provider"] == "elevenlabs" and conn["is_active"] is True
        for conn in client_row["configured_providers"]
    )

    operator_row = by_id[operator_org.id]
    assert operator_row["is_backfilled"] is True

    with pytest.raises(ProvisioningError) as excinfo:
        await provision_organization(
            operator_org.id, provisioned_by=user.id, force=True
        )
    assert excinfo.value.status_code == 409


@pytest.mark.asyncio
async def test_provision_specific_connection_uuids_and_configure_remove_org_provider(
    db_session, monkeypatch
):
    user, org = await _make_org(db_session, "per-org-custom")
    p1 = await db_session.create_platform_provider_connection(
        name="ElevenLabs Pool",
        provider="elevenlabs",
        credentials={"api_key": "el-pool-secret"},
    )
    p2 = await db_session.create_platform_provider_connection(
        name="ElevenLabs Dedicated",
        provider="elevenlabs",
        credentials={"api_key": "el-dedicated-secret"},
    )

    result = await provision_organization(
        org.id,
        provisioned_by=user.id,
        connection_uuids=[str(p2.uuid)],
    )
    assert result["status"] == "provisioned"
    org_conns = await db_session.list_provider_connections(org.id, active_only=True)
    assert [conn.name for conn in org_conns] == ["ElevenLabs Dedicated"]
    assert org_conns[0].credentials == {"api_key": "el-dedicated-secret"}
    assert p1.uuid != p2.uuid

    async def _no_op_validate(*args, **kwargs):
        return None

    monkeypatch.setattr(
        "api.services.organization_provisioning.validate_provider_connection_credentials",
        _no_op_validate,
    )

    configured = await configure_org_provider_connection(
        org.id,
        name="Org Direct OpenAI",
        provider="openai",
        credentials={"api_key": "org-only-openai-key"},
        connection_settings={},
        provisioned_by=user.id,
    )
    assert configured["connection"]["name"] == "Org Direct OpenAI"
    assert configured["connection"]["provider"] == "openai"

    # Org-direct provider must NOT enter platform_provider_connections.
    plat_openai = await db_session.list_platform_provider_connections(
        provider="openai", active_only=False
    )
    assert plat_openai == []

    # Removing one of the two active connections succeeds and keeps the org provisioned.
    after_remove = await remove_org_provider_connection(
        org.id, str(org_conns[0].uuid), updated_by=user.id
    )
    assert after_remove["status"] == "provisioned"
    remaining = await db_session.list_provider_connections(org.id, active_only=True)
    assert [c.name for c in remaining] == ["Org Direct OpenAI"]

    # Replacing via sync_exact keeps only the newly selected platform connection.
    await db_session.restore_provider_connection(org.id, str(org_conns[0].uuid))
    replaced = await provision_organization(
        org.id,
        provisioned_by=user.id,
        connection_uuids=[str(p1.uuid)],
        sync_exact=True,
        force=True,
    )
    assert replaced["status"] == "provisioned"
    active_after_replace = await db_session.list_provider_connections(
        org.id, active_only=True
    )
    assert {c.name for c in active_after_replace} == {
        "ElevenLabs Pool",
        "Org Direct OpenAI",
    }

    # Remove ElevenLabs Pool so Org Direct OpenAI becomes the sole connection, then verify last-removal rejection.
    elevenlabs_pool = next(
        c for c in active_after_replace if c.name == "ElevenLabs Pool"
    )
    await remove_org_provider_connection(
        org.id, str(elevenlabs_pool.uuid), updated_by=user.id
    )
    remaining_final = await db_session.list_provider_connections(
        org.id, active_only=True
    )
    assert [c.name for c in remaining_final] == ["Org Direct OpenAI"]

    with pytest.raises(ProvisioningError) as excinfo:
        await remove_org_provider_connection(
            org.id, str(remaining_final[0].uuid), updated_by=user.id
        )
    assert excinfo.value.status_code == 409
