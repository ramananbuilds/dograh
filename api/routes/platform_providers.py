"""Platform-owned provider connections and one-click provisioning.

Admin-only (staff ``superadmin``). Every route here is platform-scoped, not
org-scoped: the resources belong to the operator, and the only cross-tenant
operation is provisioning, which names an organization explicitly.

Credentials are never returned. ``_connection_response`` reports which
credential fields are populated, mirroring
``api/routes/model_connections.py`` so the two admin surfaces behave the same.
"""

from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from api import constants
from api.db import db_client
from api.db.model_connection_client import ModelCatalogConflict, ModelCatalogNotFound
from api.db.models import UserModel
from api.schemas.model_connections import ProviderConnectionCreate
from api.services.auth.depends import require_platform_admin
from api.services.auth.effective_roles import is_client_workspace
from api.services.configuration.model_connections import (
    connection_provider,
    model_connection_catalog,
)
from api.services.configuration.platform_connections import (
    AGENT_BUILDER_PROVIDER,
    PlatformConnectionNotFound,
    platform_connection_summary,
)
from api.services.organization_provisioning import (
    ProvisioningError,
    configure_org_provider_connection,
    list_pending_provisioning,
    list_provisioning_overview,
    provision_organization,
    provisioning_status,
    remove_org_provider_connection,
)

router = APIRouter(prefix="/platform", tags=["platform-providers"])
Admin = Depends(require_platform_admin)


class PlatformConnectionCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    provider: str = Field(min_length=1, max_length=64)
    credentials: dict = Field(default_factory=dict)
    connection_settings: dict = Field(default_factory=dict)


class PlatformConnectionUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    credentials: dict | None = None
    connection_settings: dict | None = None
    is_active: bool | None = None
    revision: int | None = None


class ProvisionRequest(BaseModel):
    organization_id: int
    provider: str | None = None
    connection_uuids: list[str] | None = None
    sync_exact: bool = False
    force: bool = False


class BuilderConfigUpdate(BaseModel):
    base_url: str = Field(default="", max_length=512)
    model: str = Field(default="", max_length=256)
    api_key: str | None = Field(default=None, max_length=1024)
    clear_api_key: bool = False
    is_active: bool = True


def _validate_builder_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise HTTPException(
            status_code=422,
            detail="Builder base URL must be a valid http:// or https:// URL.",
        )


def _format_builder_config(row) -> dict:
    env_url = (getattr(constants, "BUILDER_BASE_URL", "") or "").strip()
    env_model = (getattr(constants, "BUILDER_MODEL", "") or "").strip()
    env_key = (getattr(constants, "BUILDER_API_KEY", "") or "").strip()

    if row is not None:
        settings = dict(row.connection_settings or {})
        creds = dict(row.credentials or {})
        effective_source = (
            "database"
            if row.is_active and str(settings.get("base_url") or "").strip()
            else ("env" if env_url else "mps")
        )
        return {
            "effective_source": effective_source,
            "is_active": bool(row.is_active),
            "base_url": str(settings.get("base_url") or ""),
            "model": str(settings.get("model") or ""),
            "has_api_key": bool(creds.get("api_key")),
            "updated_at": row.updated_at.isoformat() if row.updated_at else None,
        }

    return {
        "effective_source": "env" if env_url else "mps",
        "is_active": False,
        "base_url": env_url,
        "model": env_model,
        "has_api_key": bool(env_key),
        "updated_at": None,
    }


def _connection_response(row) -> dict:
    return platform_connection_summary(row)


@router.get("/provider-connections")
async def list_provider_connections(
    provider: str | None = None,
    include_inactive: bool = True,
    _user: UserModel = Admin,
) -> list[dict]:
    rows = await db_client.list_platform_provider_connections(
        provider=provider, active_only=not include_inactive
    )
    if provider is None:
        rows = [row for row in rows if row.provider != AGENT_BUILDER_PROVIDER]
    return [_connection_response(row) for row in rows]


@router.post("/provider-connections", status_code=201)
async def create_provider_connection(
    payload: PlatformConnectionCreate, _user: UserModel = Admin
) -> dict:
    if payload.provider.strip().lower() == AGENT_BUILDER_PROVIDER:
        raise HTTPException(
            status_code=422,
            detail="Use /platform/builder-config to configure the Agent Builder LLM.",
        )
    row = await db_client.create_platform_provider_connection(
        name=payload.name,
        provider=payload.provider,
        credentials=payload.credentials,
        connection_settings=payload.connection_settings,
    )
    return _connection_response(row)


@router.post("/provider-connections/from-org/{connection_uuid}")
async def promote_org_provider_connection(
    connection_uuid: str, user: UserModel = Admin
) -> dict:
    """Copy an operator workspace provider connection into platform provisioning."""
    if not user.selected_organization_id:
        raise HTTPException(
            status_code=400, detail="Select an operator organization first"
        )
    if await is_client_workspace(user.selected_organization_id):
        raise HTTPException(
            status_code=403,
            detail="Switch out of client workspace before promoting provider connections",
        )

    org_conn = await db_client.get_provider_connection(
        user.selected_organization_id, connection_uuid, active_only=False
    )
    if org_conn is None:
        raise HTTPException(status_code=404, detail="Provider connection not found")
    if not org_conn.is_active:
        raise HTTPException(
            status_code=422,
            detail="Restore archived provider connection before enabling it for platform provisioning",
        )

    provider_name = connection_provider(org_conn.provider)
    if provider_name.strip().lower() == AGENT_BUILDER_PROVIDER:
        raise HTTPException(
            status_code=422,
            detail="Use /platform/builder-config to configure the Agent Builder LLM.",
        )

    credentials = dict(org_conn.credentials or {})
    connection_settings = {
        **dict(org_conn.connection_settings or {}),
        "source_org_connection_uuid": str(org_conn.uuid),
    }
    existing_rows = await db_client.list_platform_provider_connections(
        provider=provider_name, active_only=False
    )
    matched = next(
        (
            item
            for item in existing_rows
            if (item.connection_settings or {}).get("source_org_connection_uuid")
            == str(org_conn.uuid)
            or item.name == org_conn.name
        ),
        None,
    )
    if matched is not None:
        row = await db_client.update_platform_provider_connection(
            matched.uuid,
            name=org_conn.name,
            credentials=credentials,
            connection_settings=connection_settings,
            is_active=True,
        )
    else:
        row = await db_client.create_platform_provider_connection(
            name=org_conn.name,
            provider=provider_name,
            credentials=credentials,
            connection_settings=connection_settings,
        )
    return _connection_response(row)


@router.get("/provider-connections/{connection_uuid}")
async def get_provider_connection(
    connection_uuid: str, _user: UserModel = Admin
) -> dict:
    row = await db_client.get_platform_provider_connection(
        connection_uuid, active_only=False
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Platform connection not found")
    return _connection_response(row)


@router.patch("/provider-connections/{connection_uuid}")
async def update_provider_connection(
    connection_uuid: str, payload: PlatformConnectionUpdate, _user: UserModel = Admin
) -> dict:
    existing = await db_client.get_platform_provider_connection(
        connection_uuid, active_only=False
    )
    if existing is None:
        raise HTTPException(status_code=404, detail="Platform connection not found")
    if payload.revision is not None and payload.revision != existing.revision:
        raise HTTPException(
            status_code=409, detail="Platform connection changed; refresh and retry"
        )

    row = await db_client.update_platform_provider_connection(
        connection_uuid,
        name=payload.name,
        credentials=payload.credentials,
        connection_settings=payload.connection_settings,
        is_active=payload.is_active,
    )
    if row is None:  # pragma: no cover - deleted between the two reads
        raise HTTPException(status_code=404, detail="Platform connection not found")
    return _connection_response(row)


@router.delete("/provider-connections/{connection_uuid}", status_code=204)
async def delete_provider_connection(
    connection_uuid: str, _user: UserModel = Admin
) -> Response:
    deleted = await db_client.delete_platform_provider_connection(connection_uuid)
    if not deleted:
        raise HTTPException(status_code=404, detail="Platform connection not found")
    return Response(status_code=204)


@router.get("/provider-catalog")
async def get_platform_provider_catalog(_user: UserModel = Admin) -> dict:
    """Return every supported provider and its credential/setting schema."""
    return model_connection_catalog()


@router.get("/provisioning/pending")
async def pending_provisioning(_user: UserModel = Admin) -> list[dict]:
    return await list_pending_provisioning()


@router.get("/provisioning/organizations")
async def provisioning_organizations(_user: UserModel = Admin) -> dict:
    return await list_provisioning_overview()


@router.get("/provisioning/{organization_id}")
async def get_provisioning_status(
    organization_id: int, _user: UserModel = Admin
) -> dict:
    return await provisioning_status(organization_id)


@router.post("/provisioning/{organization_id}")
async def provision(
    organization_id: int, payload: ProvisionRequest, _user: UserModel = Admin
) -> dict:
    """Provision one organization. Idempotent unless ``force``."""
    try:
        return await provision_organization(
            organization_id,
            provisioned_by=_user.id,
            provider=payload.provider,
            connection_uuids=payload.connection_uuids,
            sync_exact=payload.sync_exact,
            force=payload.force,
        )
    except ProvisioningError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
    except PlatformConnectionNotFound:  # pragma: no cover - defensive
        raise HTTPException(
            status_code=409, detail="No active platform provider connection."
        ) from None


@router.post("/provisioning/{organization_id}/provider-connection", status_code=201)
async def create_org_provider_connection(
    organization_id: int,
    payload: ProviderConnectionCreate,
    _user: UserModel = Admin,
) -> dict:
    """Configure a dedicated provider connection directly inside one organization."""
    try:
        return await configure_org_provider_connection(
            organization_id,
            name=payload.name,
            provider=payload.provider,
            credentials=payload.credentials,
            connection_settings=payload.connection_settings,
            provisioned_by=_user.id,
            created_by=getattr(_user, "provider_id", None),
        )
    except ProvisioningError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None


@router.delete("/provisioning/{organization_id}/provider-connection/{connection_uuid}")
async def delete_org_provider_connection(
    organization_id: int,
    connection_uuid: str,
    _user: UserModel = Admin,
) -> dict:
    """Remove a provider connection from one organization and rebuild its default."""
    try:
        return await remove_org_provider_connection(
            organization_id,
            connection_uuid,
            updated_by=_user.id,
        )
    except ProvisioningError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
    except ModelCatalogNotFound as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from None
    except ModelCatalogConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None


@router.get("/builder-config")
async def get_builder_config(_user: UserModel = Admin) -> dict:
    rows = await db_client.list_platform_provider_connections(
        provider=AGENT_BUILDER_PROVIDER, active_only=False
    )
    return _format_builder_config(rows[0] if rows else None)


@router.put("/builder-config")
async def put_builder_config(
    payload: BuilderConfigUpdate, _user: UserModel = Admin
) -> dict:
    base_url = payload.base_url.strip()
    model = payload.model.strip()
    if payload.is_active:
        if not base_url:
            raise HTTPException(
                status_code=422,
                detail="Base URL is required when custom Agent Builder is active.",
            )
        _validate_builder_url(base_url)
        if not model:
            raise HTTPException(
                status_code=422,
                detail="Model is required when custom Agent Builder is active.",
            )
    elif base_url:
        _validate_builder_url(base_url)

    settings = {"base_url": base_url, "model": model}
    rows = await db_client.list_platform_provider_connections(
        provider=AGENT_BUILDER_PROVIDER, active_only=False
    )
    existing = rows[0] if rows else None

    if existing is None:
        creds = (
            {"api_key": payload.api_key.strip()}
            if payload.api_key and payload.api_key.strip() and not payload.clear_api_key
            else {}
        )
        row = await db_client.create_platform_provider_connection(
            name="Agent Builder LLM",
            provider=AGENT_BUILDER_PROVIDER,
            credentials=creds,
            connection_settings=settings,
        )
        if not payload.is_active:
            updated = await db_client.update_platform_provider_connection(
                row.uuid, is_active=False
            )
            if updated is not None:
                row = updated
    else:
        creds_arg: dict | None = None
        if payload.clear_api_key:
            creds_arg = {}
        elif payload.api_key is not None and payload.api_key.strip():
            creds_arg = {"api_key": payload.api_key.strip()}
        row = await db_client.update_platform_provider_connection(
            existing.uuid,
            credentials=creds_arg,
            connection_settings=settings,
            is_active=payload.is_active,
        )

    return _format_builder_config(row)


@router.delete("/builder-config", status_code=204)
async def delete_builder_config(_user: UserModel = Admin) -> Response:
    rows = await db_client.list_platform_provider_connections(
        provider=AGENT_BUILDER_PROVIDER, active_only=False
    )
    for row in rows:
        await db_client.delete_platform_provider_connection(row.uuid)
    return Response(status_code=204)
