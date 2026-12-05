"""Platform-owned provider connections and one-click provisioning.

Admin-only (staff ``superadmin``). Every route here is platform-scoped, not
org-scoped: the resources belong to the operator, and the only cross-tenant
operation is provisioning, which names an organization explicitly.

Credentials are never returned. ``_connection_response`` reports which
credential fields are populated, mirroring
``api/routes/model_connections.py`` so the two admin surfaces behave the same.
"""

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from api.db import db_client
from api.db.models import UserModel
from api.services.auth.depends import require_platform_admin
from api.services.configuration.platform_connections import (
    PlatformConnectionNotFound,
    platform_connection_summary,
)
from api.services.organization_provisioning import (
    ProvisioningError,
    list_pending_provisioning,
    provision_organization,
    provisioning_status,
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
    force: bool = False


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
    return [_connection_response(row) for row in rows]


@router.post("/provider-connections", status_code=201)
async def create_provider_connection(
    payload: PlatformConnectionCreate, _user: UserModel = Admin
) -> dict:
    row = await db_client.create_platform_provider_connection(
        name=payload.name,
        provider=payload.provider,
        credentials=payload.credentials,
        connection_settings=payload.connection_settings,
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


@router.get("/provisioning/pending")
async def pending_provisioning(_user: UserModel = Admin) -> list[dict]:
    return await list_pending_provisioning()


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
            force=payload.force,
        )
    except ProvisioningError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from None
    except PlatformConnectionNotFound:  # pragma: no cover - defensive
        raise HTTPException(
            status_code=409, detail="No active platform provider connection."
        ) from None
