"""Organization membership roles (client portal).

New, local-only data access. Upstream has no membership-role table and no
reason to grow one; see ``api/services/auth/roles.py`` for why the enum lives
outside ``api/enums.py``.
"""

from typing import Optional

from sqlalchemy import delete, exists, select, update
from sqlalchemy.dialects.postgresql import insert

from api.db.base_client import BaseDBClient
from api.db.models import (
    OrganizationMemberModel,
    UserModel,
    organization_users_association,
)
from api.services.auth.roles import OrgRole, parse_role


class OrganizationMemberClient(BaseDBClient):
    """Reads and writes ``organization_members`` rows.

    Also owns the legacy fallback: every user who predates this table is
    treated as an ``admin`` of the organizations they already belong to. That
    is exactly what the pre-RBAC behaviour was (any authenticated member of an
    org could configure it), so turning roles on changes nothing for existing
    deployments — it only creates a place to put a *less* privileged role for
    clients added later.
    """

    async def get_organization_member(
        self, user_id: int, organization_id: int
    ) -> Optional[OrganizationMemberModel]:
        async with self.async_session() as session:
            result = await session.execute(
                select(OrganizationMemberModel).where(
                    OrganizationMemberModel.user_id == user_id,
                    OrganizationMemberModel.organization_id == organization_id,
                )
            )
            return result.scalars().first()

    async def get_effective_org_role(
        self, user_id: int, organization_id: int
    ) -> Optional[OrgRole]:
        """Role of ``user_id`` in ``organization_id``, or ``None`` if outside it.

        Resolution order:
        1. an explicit ``organization_members`` row;
        2. legacy ``organization_users`` membership → ``admin`` (see class
           docstring — this preserves pre-RBAC behaviour);
        3. ``None``.
        """
        member = await self.get_organization_member(user_id, organization_id)
        if member is not None:
            return parse_role(member.role)

        async with self.async_session() as session:
            result = await session.execute(
                select(
                    exists().where(
                        (organization_users_association.c.user_id == user_id)
                        & (
                            organization_users_association.c.organization_id
                            == organization_id
                        )
                    )
                )
            )
            if bool(result.scalar()):
                return OrgRole.ADMIN

        return None

    async def set_org_member_role(
        self, user_id: int, organization_id: int, role: OrgRole
    ) -> OrganizationMemberModel:
        """Create or update the membership row for one user in one org."""
        async with self.async_session() as session:
            stmt = (
                insert(OrganizationMemberModel)
                .values(
                    user_id=user_id,
                    organization_id=organization_id,
                    role=role.value,
                )
                .on_conflict_do_update(
                    constraint="_organization_member_uc",
                    set_={"role": role.value},
                )
            )
            await session.execute(stmt)
            await session.commit()

        member = await self.get_organization_member(user_id, organization_id)
        # The upsert above always produces a row; a None here means the write
        # was rolled back or the row was deleted concurrently.
        if member is None:  # pragma: no cover - defensive
            raise RuntimeError(
                f"membership row vanished after upsert (user={user_id}, org={organization_id})"
            )
        return member

    async def list_organization_members(
        self, organization_id: int
    ) -> list[OrganizationMemberModel]:
        async with self.async_session() as session:
            result = await session.execute(
                select(OrganizationMemberModel)
                .where(OrganizationMemberModel.organization_id == organization_id)
                .order_by(OrganizationMemberModel.id)
            )
            return list(result.scalars().all())

    async def list_organization_members_with_users(
        self, organization_id: int
    ) -> list[dict]:
        """List all members of ``organization_id`` with email and effective role."""
        async with self.async_session() as session:
            explicit_rows = (
                await session.execute(
                    select(OrganizationMemberModel, UserModel)
                    .join(UserModel, UserModel.id == OrganizationMemberModel.user_id)
                    .where(OrganizationMemberModel.organization_id == organization_id)
                    .order_by(OrganizationMemberModel.id)
                )
            ).all()

            seen_ids: set[int] = set()
            members: list[dict] = []
            for member, user in explicit_rows:
                seen_ids.add(user.id)
                members.append(
                    {
                        "user_id": user.id,
                        "email": user.email,
                        "role": member.role,
                        "created_at": member.created_at.isoformat()
                        if member.created_at
                        else None,
                    }
                )

            legacy_users = (
                (
                    await session.execute(
                        select(UserModel)
                        .join(
                            organization_users_association,
                            organization_users_association.c.user_id == UserModel.id,
                        )
                        .where(
                            organization_users_association.c.organization_id
                            == organization_id
                        )
                        .order_by(UserModel.id)
                    )
                )
                .scalars()
                .all()
            )
            for user in legacy_users:
                if user.id in seen_ids:
                    continue
                members.append(
                    {
                        "user_id": user.id,
                        "email": user.email,
                        "role": OrgRole.ADMIN.value,
                        "created_at": user.created_at.isoformat()
                        if user.created_at
                        else None,
                    }
                )
            return members

    async def remove_user_from_organization(
        self, user_id: int, organization_id: int
    ) -> bool:
        """Remove ``user_id`` from ``organization_id`` and return whether any row existed."""
        async with self.async_session() as session:
            del_member = await session.execute(
                delete(OrganizationMemberModel).where(
                    OrganizationMemberModel.user_id == user_id,
                    OrganizationMemberModel.organization_id == organization_id,
                )
            )
            del_assoc = await session.execute(
                delete(organization_users_association).where(
                    organization_users_association.c.user_id == user_id,
                    organization_users_association.c.organization_id
                    == organization_id,
                )
            )
            await session.execute(
                update(UserModel)
                .where(
                    UserModel.id == user_id,
                    UserModel.selected_organization_id == organization_id,
                )
                .values(selected_organization_id=None)
            )
            await session.commit()
            return (del_member.rowcount or 0) > 0 or (del_assoc.rowcount or 0) > 0
