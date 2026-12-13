"""Client dashboard endpoint (client portal, Phase 6).

One org-scoped read. The client's own numbers only: what they were charged, how
long their calls lasted, and whether they succeeded. No provider names, no
platform cost, no margin.
"""

from typing import Any

from fastapi import APIRouter, Depends

from api.db import db_client
from api.db.models import UserModel
from api.services.auth.depends import get_user_with_selected_organization
from api.services.auth.effective_roles import is_client_workspace
from api.services.dashboard.summary import build_summary

router = APIRouter(tags=["dashboard"])


@router.get("/organizations/dashboard/summary")
async def get_dashboard_summary(
    user: UserModel = Depends(get_user_with_selected_organization),
) -> dict[str, Any]:
    """Calls, cost, success rate, p95 duration, concurrency and spend by voice."""
    summary = await build_summary(user.selected_organization_id)
    return {
        **summary,
        "provisioning_status": await db_client.get_provisioning_status(
            user.selected_organization_id
        ),
        "is_client_org": await is_client_workspace(user.selected_organization_id),
    }
