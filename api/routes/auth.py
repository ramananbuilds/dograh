from fastapi import APIRouter, Depends, HTTPException
from loguru import logger

from api.constants import ENABLE_SIGNUP
from api.db import db_client
from api.db.models import UserModel
from api.enums import PostHogEvent
from api.schemas.auth import AuthResponse, LoginRequest, SignupRequest, UserResponse
from api.services.auth.depends import get_user, require_local_auth
from api.services.auth.effective_roles import (
    effective_org_role,
    effective_staff_role,
    is_client_workspace,
)
from api.services.auth.roles import OrgRole
from api.services.posthog_client import capture_event
from api.services.posthog_tenant import tenant_properties
from api.utils.auth import create_jwt_token, hash_password, verify_password

router = APIRouter(
    prefix="/auth",
    tags=["auth"],
)


@router.post(
    "/signup",
    response_model=AuthResponse,
    dependencies=[Depends(require_local_auth)],
)
async def signup(request: SignupRequest):
    if not ENABLE_SIGNUP:
        raise HTTPException(status_code=403, detail="Signup is disabled")

    # Check if email is already taken
    existing_user = await db_client.get_user_by_email(request.email)
    if existing_user:
        raise HTTPException(status_code=409, detail="Email already registered")

    # Hash password and create user
    hashed = hash_password(request.password)
    user = await db_client.create_user_with_email(
        email=request.email,
        password_hash=hashed,
        name=request.name,
    )

    # Create organization for the user
    org_provider_id = f"org_{user.provider_id}"
    organization, _ = await db_client.get_or_create_organization_by_provider_id(
        org_provider_id=org_provider_id, user_id=user.id
    )

    # Link user to organization
    await db_client.add_user_to_organization(user.id, organization.id)
    await db_client.update_user_selected_organization(user.id, organization.id)

    # The person who creates an organization owns it. Written explicitly rather
    # than left to the legacy fallback so the row exists from the first request.
    # Non-fatal: if this write fails the user still resolves to admin through the
    # legacy fallback, and failing the signup would strand a created user.
    try:
        await db_client.set_org_member_role(user.id, organization.id, OrgRole.OWNER)
    except Exception:
        logger.exception(
            f"Failed to record owner membership for user {user.id}, "
            f"org {organization.id}"
        )

    # A self-serve signup starts in pending provisioning state so the
    # workspace stays inert (no provider keys, no billable calls) until a
    # platform operator provisions it. Non-fatal only if the DB write itself
    # fails — though in normal operation it guarantees is_client_org=True.
    await db_client.record_provisioning_pending(organization.id)

    # Create JWT token
    token = create_jwt_token(user.id, request.email)

    capture_event(
        distinct_id=str(user.provider_id),
        event=PostHogEvent.SIGNED_UP,
        properties={
            **await tenant_properties(organization.id),
            "auth_provider": "local",
        },
    )

    return AuthResponse(
        token=token,
        user=UserResponse(
            id=user.id,
            email=user.email,
            name=request.name,
            organization_id=organization.id,
            provider_id=user.provider_id,
            role=OrgRole.OWNER.value,
            # A fresh signup is a client, never staff.
            staff_role=None,
            is_client_org=True,
        ),
    )


@router.post(
    "/login",
    response_model=AuthResponse,
    dependencies=[Depends(require_local_auth)],
)
async def login(request: LoginRequest):
    # Look up user by email
    user = await db_client.get_user_by_email(request.email)
    if not user or not user.password_hash:
        raise HTTPException(status_code=401, detail="Invalid email or password")

    # Verify password
    if not verify_password(request.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Invalid email or password")

    # Create JWT token
    token = create_jwt_token(user.id, user.email)

    capture_event(
        distinct_id=str(user.provider_id),
        event=PostHogEvent.SIGNED_IN,
        properties={
            **await tenant_properties(user.selected_organization_id),
            "auth_provider": "local",
        },
    )

    return AuthResponse(
        token=token,
        user=UserResponse(
            id=user.id,
            email=user.email,
            organization_id=user.selected_organization_id,
            provider_id=user.provider_id,
            role=await _effective_role(user),
            staff_role=await _effective_staff_role(user),
            is_client_org=await is_client_workspace(user.selected_organization_id),
        ),
    )


@router.get("/me", response_model=UserResponse)
async def get_current_user(user: UserModel = Depends(get_user)):
    return UserResponse(
        id=user.id,
        email=user.email,
        organization_id=user.selected_organization_id,
        provider_id=user.provider_id,
        role=await _effective_role(user),
        staff_role=await _effective_staff_role(user),
        is_client_org=await is_client_workspace(user.selected_organization_id),
    )


async def _effective_role(user: UserModel) -> str | None:
    """Role of ``user`` in their selected organization, as a string.

    Kept as a thin alias so existing call sites read the same; the derivation
    lives in ``api.services.auth.effective_roles`` and is shared with
    ``/user/auth/user``.
    """
    return await effective_org_role(user)


async def _effective_staff_role(user: UserModel) -> str | None:
    """Platform staff role of ``user``, as a string; ``None`` for clients."""
    return await effective_staff_role(user)
