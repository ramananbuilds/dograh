"""The role pair the UI routes on after login.

Both roles are derived, never stored on the session: the org role comes from
``organization_members`` (with the legacy fallback) and the staff role from
``staff_members`` (with the superuser fallback). Keeping the derivation in one
place is what stops the login response, ``/auth/me``, ``/user/auth/user`` and
the API's own gates from disagreeing about the same user.

Both functions are deliberately non-raising. They are called while building a
*successful* auth response, and a failure to read a role must not turn that
into a 500 — the API re-checks authorization on every request, so the worst
case is a client-side routing hint that is temporarily wrong.
"""

from loguru import logger

from api.db import db_client
from api.db.models import UserModel
from api.services.auth.staff_roles import StaffRole


async def effective_org_role(user: UserModel) -> str | None:
    """Role of ``user`` in their selected organization, as a string."""
    if not user.selected_organization_id:
        return None
    try:
        role = await db_client.get_effective_org_role(
            user.id, user.selected_organization_id
        )
    except Exception:
        logger.exception(
            f"Failed to resolve org role for user {user.id}, "
            f"org {user.selected_organization_id}"
        )
        return None
    return role.value if role else None


async def effective_staff_role(user: UserModel) -> str | None:
    """Platform staff role of ``user``, as a string; ``None`` for clients.

    A superuser with no ``staff_members`` row reads as ``superadmin`` — the same
    fallback ``require_staff_role`` applies, so the UI's routing and the API's
    gate can never disagree about an operator who predates the staff table.
    """
    try:
        role = await db_client.get_staff_role(user.id)
        # getattr, not attribute access: a user object that predates the field
        # (a test double, or a future auth provider) must read as "not a
        # superuser" rather than raising into the handler below.
        if role is None and getattr(user, "is_superuser", False):
            return StaffRole.SUPERADMIN.value
    except Exception:
        logger.exception(f"Failed to resolve staff role for user {user.id}")
        return None
    return role.value if role else None


async def is_client_workspace(organization_id: int | None) -> bool:
    """Whether ``organization_id`` is a client-portal workspace.

    A workspace with an ``organization_provisioning`` row (pending,
    provisioned, or failed) belongs to a client organization rather than an
    operator/legacy standalone workspace — EXCEPT pre-existing operator
    workspaces backfilled by migration ``c7f4a2d18e93`` (``provisioned_by is
    None`` and ``detail`` starting with ``"Backfilled:"``). Non-raising by
    design so auth responses never 500 on a transient read error.
    """
    if not organization_id:
        return False
    try:
        row = await db_client.get_organization_provisioning(organization_id)
        if row is None:
            return False
        raw_detail = getattr(row, "detail", None)
        detail = raw_detail.strip() if isinstance(raw_detail, str) else ""
        if getattr(row, "provisioned_by", None) is None and detail.startswith(
            "Backfilled:"
        ):
            return False
        return True
    except Exception:
        logger.exception(
            f"Failed to resolve provisioning state for org {organization_id}"
        )
        return False
