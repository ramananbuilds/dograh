"""Organization team management and platform staff role management."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, EmailStr, Field

from api.constants import AUTH_PROVIDER
from api.db import db_client
from api.db.models import UserModel
from api.services.auth.depends import (
    require_client_org_admin,
    require_platform_admin,
)
from api.services.auth.roles import OrgRole
from api.services.auth.staff_roles import StaffRole
from api.utils.auth import hash_password

router = APIRouter(tags=["team-and-staff"])

OrgTeamAdmin = Annotated[UserModel, Depends(require_client_org_admin)]
PlatformAdmin = Annotated[UserModel, Depends(require_platform_admin)]


class OrgMemberAddRequest(BaseModel):
    email: EmailStr
    role: OrgRole = OrgRole.MEMBER
    password: str | None = Field(default=None, min_length=8)


class OrgMemberRoleUpdateRequest(BaseModel):
    role: OrgRole


class OrgMemberResponse(BaseModel):
    user_id: int
    email: str | None
    role: str
    created_at: str | None = None


class StaffGrantRequest(BaseModel):
    email: EmailStr | None = None
    user_id: int | None = None
    staff_role: StaffRole


class StaffMemberResponse(BaseModel):
    user_id: int
    email: str | None
    staff_role: str
    revoked_at: str | None = None
    created_at: str | None = None


async def _ensure_can_assign_owner(
    actor: UserModel, organization_id: int, requested_role: OrgRole
) -> None:
    if requested_role != OrgRole.OWNER or getattr(actor, "is_superuser", False):
        return
    actor_role = await db_client.get_effective_org_role(actor.id, organization_id)
    if actor_role != OrgRole.OWNER:
        raise HTTPException(
            status_code=403,
            detail="Only an organization owner or superadmin can assign the owner role.",
        )


@router.get("/organizations/members", response_model=list[OrgMemberResponse])
async def list_org_members(user: OrgTeamAdmin) -> list[OrgMemberResponse]:
    rows = await db_client.list_organization_members_with_users(
        user.selected_organization_id
    )
    return [OrgMemberResponse(**row) for row in rows]


@router.post(
    "/organizations/members", response_model=OrgMemberResponse, status_code=201
)
async def add_org_member(
    payload: OrgMemberAddRequest, user: OrgTeamAdmin
) -> OrgMemberResponse:
    organization_id = user.selected_organization_id
    await _ensure_can_assign_owner(user, organization_id, payload.role)

    normalized_email = payload.email.strip().lower()
    target = await db_client.get_user_by_email(normalized_email)
    if target is None:
        if AUTH_PROVIDER != "local" or not payload.password:
            raise HTTPException(
                status_code=404,
                detail=(
                    "No user found with that email. Provide an initial password "
                    "(at least 8 characters) to create their account."
                ),
            )
        target = await db_client.create_user_with_email(
            email=normalized_email,
            password_hash=hash_password(payload.password),
        )

    await db_client.add_user_to_organization(target.id, organization_id)
    if target.selected_organization_id is None:
        await db_client.update_user_selected_organization(target.id, organization_id)
    member = await db_client.set_org_member_role(
        target.id, organization_id, payload.role
    )
    return OrgMemberResponse(
        user_id=target.id,
        email=target.email,
        role=member.role,
        created_at=member.created_at.isoformat() if member.created_at else None,
    )


@router.patch(
    "/organizations/members/{target_user_id}", response_model=OrgMemberResponse
)
async def update_org_member_role(
    target_user_id: int,
    payload: OrgMemberRoleUpdateRequest,
    user: OrgTeamAdmin,
) -> OrgMemberResponse:
    organization_id = user.selected_organization_id
    current_role = await db_client.get_effective_org_role(
        target_user_id, organization_id
    )
    if current_role is None:
        raise HTTPException(status_code=404, detail="Organization member not found")

    if current_role == OrgRole.OWNER or payload.role == OrgRole.OWNER:
        await _ensure_can_assign_owner(user, organization_id, OrgRole.OWNER)

    if current_role == OrgRole.OWNER and payload.role != OrgRole.OWNER:
        members = await db_client.list_organization_members_with_users(organization_id)
        owner_count = sum(1 for row in members if row["role"] == OrgRole.OWNER.value)
        if owner_count <= 1:
            raise HTTPException(
                status_code=409,
                detail="Cannot demote the last owner of an organization.",
            )

    member = await db_client.set_org_member_role(
        target_user_id, organization_id, payload.role
    )
    target = await db_client.get_user_by_id(target_user_id)
    return OrgMemberResponse(
        user_id=target_user_id,
        email=target.email if target else None,
        role=member.role,
        created_at=member.created_at.isoformat() if member.created_at else None,
    )


@router.delete("/organizations/members/{target_user_id}", status_code=204)
async def remove_org_member(target_user_id: int, user: OrgTeamAdmin) -> None:
    if target_user_id == user.id:
        raise HTTPException(
            status_code=400, detail="You cannot remove yourself from the workspace."
        )
    organization_id = user.selected_organization_id
    current_role = await db_client.get_effective_org_role(
        target_user_id, organization_id
    )
    if current_role is None:
        raise HTTPException(status_code=404, detail="Organization member not found")

    if current_role == OrgRole.OWNER:
        if not getattr(user, "is_superuser", False):
            actor_role = await db_client.get_effective_org_role(
                user.id, organization_id
            )
            if actor_role != OrgRole.OWNER:
                raise HTTPException(
                    status_code=403,
                    detail="Only an owner or superadmin can remove an owner.",
                )
        members = await db_client.list_organization_members_with_users(organization_id)
        owner_count = sum(1 for row in members if row["role"] == OrgRole.OWNER.value)
        if owner_count <= 1:
            raise HTTPException(
                status_code=409,
                detail="Cannot remove the last owner of an organization.",
            )

    await db_client.remove_user_from_organization(target_user_id, organization_id)


@router.get("/platform/staff", response_model=list[StaffMemberResponse])
async def list_platform_staff(
    _user: PlatformAdmin,
    include_revoked: bool = False,
) -> list[StaffMemberResponse]:
    rows = await db_client.list_staff_members_with_users(
        include_revoked=include_revoked
    )
    return [StaffMemberResponse(**row) for row in rows]


@router.post("/platform/staff", response_model=StaffMemberResponse, status_code=201)
async def grant_platform_staff(
    payload: StaffGrantRequest, _user: PlatformAdmin
) -> StaffMemberResponse:
    target: UserModel | None = None
    if payload.user_id is not None:
        target = await db_client.get_user_by_id(payload.user_id)
    elif payload.email:
        target = await db_client.get_user_by_email(payload.email.strip().lower())
    else:
        raise HTTPException(
            status_code=400, detail="Provide either email or user_id."
        )

    if target is None:
        raise HTTPException(status_code=404, detail="User not found")

    row = await db_client.set_staff_role(target.id, payload.staff_role)
    return StaffMemberResponse(
        user_id=target.id,
        email=target.email,
        staff_role=row.staff_role,
        revoked_at=row.revoked_at.isoformat() if row.revoked_at else None,
        created_at=row.created_at.isoformat() if row.created_at else None,
    )


@router.delete("/platform/staff/{target_user_id}", status_code=204)
async def revoke_platform_staff(target_user_id: int, user: PlatformAdmin) -> None:
    if target_user_id == user.id:
        raise HTTPException(
            status_code=400, detail="You cannot revoke your own staff role."
        )
    revoked = await db_client.revoke_staff_role(target_user_id)
    if not revoked:
        raise HTTPException(status_code=404, detail="Active staff grant not found")
