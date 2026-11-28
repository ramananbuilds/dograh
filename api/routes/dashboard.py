"""Client dashboard endpoint (client portal, Phase 6).

One org-scoped read. The client's own numbers only: what they were charged, how
long their calls lasted, and whether they succeeded. No provider names, no
platform cost, no margin.
"""

from typing import Any

from fastapi import APIRouter, Depends

from api.db.models import UserModel
from api.services.auth.depends import get_user_with_selected_organization
from api.services.dashboard.summary import build_summary

router = APIRouter(tags=["dashboard"])


@router.get("/organizations/dashboard/summary")
async def get_dashboard_summary(
    user: UserModel = Depends(get_user_with_selected_organization),
) -> dict[str, Any]:
    """Calls, cost, success rate, p95 duration, concurrency and spend by voice."""
    return await build_summary(user.selected_organization_id)
