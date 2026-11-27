"""Issuance of agent-stream signing tokens.

The agent-stream WebSocket requires ``?token=`` (see
``api/routes/agent_stream.py``). This router is where a caller gets one: it
rotates the workflow's signing secret and returns a freshly signed, expiring
token plus the URL path to hand to a telephony platform.

Admin-only and organization-scoped: the token starts billable calls, so it is
treated as operator-grade access even though the socket itself is called by a
telephony platform.

New file by design — zero upstream conflict surface
(REBRAND-AND-UPSTREAM-STRATEGY.md §11.2).
"""

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from api.db import db_client
from api.db.models import UserModel
from api.services.auth.agent_stream_token import (
    generate_stream_secret,
    hash_stream_secret,
    issue_stream_token,
)
from api.services.auth.depends import require_org_admin

router = APIRouter(prefix="/agent-stream", tags=["agent-stream"])


class AgentStreamTokenResponse(BaseModel):
    workflow_uuid: str
    token: str
    expires_at: int
    # ``{provider_name}`` is the telephony provider slug, e.g. ``cloudonix``.
    path_template: str


@router.post(
    "/{workflow_uuid}/token",
    response_model=AgentStreamTokenResponse,
    operation_id="create_agent_stream_token",
)
async def create_agent_stream_token(
    workflow_uuid: str,
    user: UserModel = Depends(require_org_admin),
) -> AgentStreamTokenResponse:
    """Rotate the workflow's secret and return a signed agent-stream token.

    Rotation is deliberate: there is no way to re-issue a token without the
    plaintext secret, and rotating invalidates any URL already handed out. That
    is the eviction mechanism when a telephony integration is removed.
    """
    workflow = await db_client.get_workflow_by_uuid(
        workflow_uuid, organization_id=user.selected_organization_id
    )
    if not workflow:
        raise HTTPException(status_code=404, detail="Workflow not found")

    secret = generate_stream_secret()
    await db_client.rotate_agent_stream_secret(
        workflow.id, hash_stream_secret(secret)
    )

    token, expires_at = issue_stream_token(
        workflow_uuid=workflow_uuid, secret=secret
    )

    return AgentStreamTokenResponse(
        workflow_uuid=workflow_uuid,
        token=token,
        expires_at=expires_at,
        path_template=(
            "/api/v1/agent-stream/{provider_name}/"
            f"{workflow_uuid}?token={token}"
        ),
    )