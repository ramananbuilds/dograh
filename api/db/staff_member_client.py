"""Platform staff grants (RBAC-1).

New, local-only data access. ``staff_role`` is a column on ``staff_members``,
never on ``users`` — upstream owns ``users`` (REBRAND-AND-UPSTREAM-STRATEGY.md
§11.4). See ``api/services/auth/staff_roles.py`` for the role axis itself.
"""

from typing import Optional

from sqlalchemy import select

from api.db.base_client import BaseDBClient
from api.db.models import StaffMemberModel, UserModel
from api.services.auth.staff_roles import StaffRole, parse_staff_role


class StaffMemberClient(BaseDBClient):
    async def get_staff_member(self, user_id: int) -> Optional[StaffMemberModel]:
        async with self.async_session() as session:
            result = await session.execute(
                select(StaffMemberModel).where(StaffMemberModel.user_id == user_id)
            )
            return result.scalars().first()

    async def get_staff_role(self, user_id: int) -> Optional[StaffRole]:
        """Staff role of ``user_id``, or ``None`` when they are not staff.

        A revoked grant reads as ``None``: revocation is a soft delete so the
        audit trail (who was staff, when, and when they stopped) survives.
        """
        member = await self.get_staff_member(user_id)
        if member is None or member.revoked_at is not None:
            return None
        return parse_staff_role(member.staff_role)

    async def list_staff_members(
        self, *, include_revoked: bool = False
    ) -> list[StaffMemberModel]:
        stmt = select(StaffMemberModel)
        if not include_revoked:
            stmt = stmt.where(StaffMemberModel.revoked_at.is_(None))
        stmt = stmt.order_by(StaffMemberModel.id)
        async with self.async_session() as session:
            result = await session.execute(stmt)
            return list(result.scalars().all())

    async def list_staff_members_with_users(
        self, *, include_revoked: bool = False
    ) -> list[dict]:
        """List staff grants joined with user email for the admin UI."""
        stmt = select(StaffMemberModel, UserModel).join(
            UserModel, UserModel.id == StaffMemberModel.user_id
        )
        if not include_revoked:
            stmt = stmt.where(StaffMemberModel.revoked_at.is_(None))
        stmt = stmt.order_by(StaffMemberModel.id)
        async with self.async_session() as session:
            rows = (await session.execute(stmt)).all()
            return [
                {
                    "user_id": user.id,
                    "email": user.email,
                    "staff_role": staff.staff_role,
                    "revoked_at": staff.revoked_at.isoformat()
                    if staff.revoked_at
                    else None,
                    "created_at": staff.created_at.isoformat()
                    if staff.created_at
                    else None,
                }
                for staff, user in rows
            ]

    async def set_staff_role(
        self, user_id: int, staff_role: StaffRole
    ) -> StaffMemberModel:
        """Grant (or change) a staff role, clearing any revocation."""
        async with self.async_session() as session:
            row = await session.scalar(
                select(StaffMemberModel)
                .where(StaffMemberModel.user_id == user_id)
                .with_for_update()
            )
            if row is None:
                row = StaffMemberModel(user_id=user_id, staff_role=staff_role.value)
                session.add(row)
            else:
                row.staff_role = staff_role.value
                row.revoked_at = None
            await session.commit()
            await session.refresh(row)
            return row

    async def revoke_staff_role(self, user_id: int) -> bool:
        """Revoke a staff grant. Returns whether a live grant existed."""
        from datetime import UTC, datetime

        async with self.async_session() as session:
            row = await session.scalar(
                select(StaffMemberModel)
                .where(
                    StaffMemberModel.user_id == user_id,
                    StaffMemberModel.revoked_at.is_(None),
                )
                .with_for_update()
            )
            if row is None:
                return False
            row.revoked_at = datetime.now(UTC)
            await session.commit()
            return True
