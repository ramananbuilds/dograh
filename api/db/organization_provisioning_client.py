"""Organization provisioning state (client portal).

Self-serve signup creates an organization row immediately. A fresh org has no
provider connectivity and no price book, so it is inert until an operator
provisions it. This client owns that state.

The absence of a row means "pending": every organization that predates this
table, and every one created by signup from now on, starts inert. That is what
makes the migration a no-op and the rollout safe.
"""

from datetime import UTC, datetime
from typing import Optional

from sqlalchemy import select

from api.db.base_client import BaseDBClient
from api.db.models import OrganizationProvisioningModel

STATUS_PENDING = "pending"
STATUS_PROVISIONED = "provisioned"
STATUS_FAILED = "failed"


class OrganizationProvisioningClient(BaseDBClient):
    async def get_organization_provisioning(
        self, organization_id: int
    ) -> Optional[OrganizationProvisioningModel]:
        async with self.async_session() as session:
            result = await session.execute(
                select(OrganizationProvisioningModel).where(
                    OrganizationProvisioningModel.organization_id == organization_id
                )
            )
            return result.scalars().first()

    async def get_provisioning_status(self, organization_id: int) -> str:
        """Provisioning status of an organization.

        A missing row is ``pending`` — see the module docstring.
        """
        row = await self.get_organization_provisioning(organization_id)
        return row.status if row is not None else STATUS_PENDING

    async def is_provisioned(self, organization_id: int) -> bool:
        return await self.get_provisioning_status(organization_id) == (
            STATUS_PROVISIONED
        )

    async def is_provisioning_gated(self, organization_id: int) -> bool:
        """Whether the provisioning gate applies to this organization.

        Opt-in: an organisation with **no** provisioning record is not gated,
        because orgs that predate the client portal — and plain self-hosted
        installs that will never be provisioned — must keep working. Only an
        explicit ``pending`` or ``failed`` record blocks; ``provisioned`` allows.
        """
        row = await self.get_organization_provisioning(organization_id)
        if row is None:
            return True
        return row.status == STATUS_PROVISIONED

    async def list_provisioning_states(self) -> list[OrganizationProvisioningModel]:
        async with self.async_session() as session:
            result = await session.execute(
                select(OrganizationProvisioningModel).order_by(
                    OrganizationProvisioningModel.id
                )
            )
            return list(result.scalars().all())

    async def record_provisioned(
        self,
        organization_id: int,
        *,
        detail: str | None = None,
        provisioned_by: int | None = None,
    ) -> OrganizationProvisioningModel:
        return await self._upsert(
            organization_id,
            status=STATUS_PROVISIONED,
            detail=detail,
            provisioned_by=provisioned_by,
            provisioned_at=datetime.now(UTC),
        )

    async def record_provisioning_failed(
        self, organization_id: int, *, detail: str
    ) -> OrganizationProvisioningModel:
        return await self._upsert(
            organization_id,
            status=STATUS_FAILED,
            detail=detail,
            provisioned_by=None,
            provisioned_at=None,
        )

    async def record_provisioning_pending(
        self, organization_id: int, *, detail: str | None = None
    ) -> OrganizationProvisioningModel:
        return await self._upsert(
            organization_id,
            status=STATUS_PENDING,
            detail=detail,
            provisioned_by=None,
            provisioned_at=None,
        )

    async def _upsert(
        self,
        organization_id: int,
        *,
        status: str,
        detail: str | None,
        provisioned_by: int | None,
        provisioned_at: datetime | None,
    ) -> OrganizationProvisioningModel:
        async with self.async_session() as session:
            row = await session.scalar(
                select(OrganizationProvisioningModel)
                .where(
                    OrganizationProvisioningModel.organization_id == organization_id
                )
                .with_for_update()
            )
            if row is None:
                row = OrganizationProvisioningModel(
                    organization_id=organization_id, status=status
                )
                session.add(row)
            row.status = status
            row.detail = detail
            row.provisioned_by = provisioned_by
            row.provisioned_at = provisioned_at
            await session.commit()
            await session.refresh(row)
            return row