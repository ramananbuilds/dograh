"""Per-workflow agent-stream signing secrets."""

from typing import Optional

from sqlalchemy import select

from api.db.base_client import BaseDBClient
from api.db.models import AgentStreamSecretModel


class AgentStreamSecretClient(BaseDBClient):
    """Reads and rotates ``agent_stream_secrets`` rows.

    One row per workflow. Rotation replaces the stored digest; tokens signed
    with the previous secret stop verifying immediately, which is the intended
    way to evict a telephony platform that should no longer be able to start
    calls.
    """

    async def get_agent_stream_secret(
        self, workflow_id: int
    ) -> Optional[AgentStreamSecretModel]:
        async with self.async_session() as session:
            result = await session.execute(
                select(AgentStreamSecretModel).where(
                    AgentStreamSecretModel.workflow_id == workflow_id
                )
            )
            return result.scalars().first()

    async def rotate_agent_stream_secret(
        self, workflow_id: int, secret_hash: str
    ) -> AgentStreamSecretModel:
        """Insert or replace the secret for ``workflow_id``."""
        async with self.async_session() as session:
            existing = (
                (
                    await session.execute(
                        select(AgentStreamSecretModel).where(
                            AgentStreamSecretModel.workflow_id == workflow_id
                        )
                    )
                )
                .scalars()
                .first()
            )

            if existing is None:
                existing = AgentStreamSecretModel(
                    workflow_id=workflow_id, secret_hash=secret_hash
                )
                session.add(existing)
            else:
                existing.secret_hash = secret_hash
                existing.revoked_at = None

            await session.commit()
            await session.refresh(existing)
            return existing
