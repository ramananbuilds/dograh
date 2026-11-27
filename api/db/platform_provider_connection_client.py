"""Platform-owned provider connection persistence (client portal).

New, local-only data access. Upstream has no platform-owned connection table
and no reason to grow one; see
``api/services/configuration/platform_connections.py`` for the resolver that
consumes these rows and never returns their credentials.

The read methods return ORM rows so a caller inside the process can hand one to
the existing connection-consuming code path. The *route* layer is responsible
for redaction; nothing here strips credentials, because the resolver needs
them and the resolver is the only caller that gets an unredacted row.
"""

from typing import Optional

from sqlalchemy import select

from api.db.base_client import BaseDBClient
from api.db.models import PlatformProviderConnectionModel


class PlatformProviderConnectionClient(BaseDBClient):
    async def get_platform_provider_connection(
        self, connection_uuid: str, *, active_only: bool = True
    ) -> Optional[PlatformProviderConnectionModel]:
        stmt = select(PlatformProviderConnectionModel).where(
            PlatformProviderConnectionModel.uuid == str(connection_uuid)
        )
        if active_only:
            stmt = stmt.where(PlatformProviderConnectionModel.is_active.is_(True))
        async with self.async_session() as session:
            result = await session.execute(stmt)
            return result.scalars().first()

    async def get_platform_provider_connection_by_id(
        self, connection_id: int
    ) -> Optional[PlatformProviderConnectionModel]:
        async with self.async_session() as session:
            return await session.get(PlatformProviderConnectionModel, connection_id)

    async def list_platform_provider_connections(
        self, *, provider: str | None = None, active_only: bool = True
    ) -> list[PlatformProviderConnectionModel]:
        stmt = select(PlatformProviderConnectionModel)
        if provider:
            stmt = stmt.where(PlatformProviderConnectionModel.provider == provider)
        if active_only:
            stmt = stmt.where(PlatformProviderConnectionModel.is_active.is_(True))
        stmt = stmt.order_by(PlatformProviderConnectionModel.id)
        async with self.async_session() as session:
            result = await session.execute(stmt)
            return list(result.scalars().all())

    async def create_platform_provider_connection(
        self,
        *,
        name: str,
        provider: str,
        credentials: dict,
        connection_settings: dict | None = None,
    ) -> PlatformProviderConnectionModel:
        row = PlatformProviderConnectionModel(
            name=name,
            provider=provider,
            credentials=dict(credentials or {}),
            connection_settings=dict(connection_settings or {}),
        )
        async with self.async_session() as session:
            session.add(row)
            await session.commit()
            await session.refresh(row)
            return row

    async def update_platform_provider_connection(
        self,
        connection_uuid: str,
        *,
        name: str | None = None,
        credentials: dict | None = None,
        connection_settings: dict | None = None,
        is_active: bool | None = None,
    ) -> Optional[PlatformProviderConnectionModel]:
        async with self.async_session() as session:
            row = await session.scalar(
                select(PlatformProviderConnectionModel)
                .where(PlatformProviderConnectionModel.uuid == str(connection_uuid))
                .with_for_update()
            )
            if row is None:
                return None
            if name is not None:
                row.name = name
            if credentials is not None:
                row.credentials = dict(credentials)
            if connection_settings is not None:
                row.connection_settings = dict(connection_settings)
            if is_active is not None:
                row.is_active = is_active
            row.revision = (row.revision or 1) + 1
            await session.commit()
            await session.refresh(row)
            return row

    async def delete_platform_provider_connection(
        self, connection_uuid: str
    ) -> bool:
        """Hard-delete a platform connection.

        Platform connections are operator-owned configuration with no
        historical reporting value (usage is attributed to the org, not to the
        connection), so unlike ``provider_connections`` there is nothing to
        preserve by archiving.
        """
        async with self.async_session() as session:
            row = await session.scalar(
                select(PlatformProviderConnectionModel).where(
                    PlatformProviderConnectionModel.uuid == str(connection_uuid)
                )
            )
            if row is None:
                return False
            await session.delete(row)
            await session.commit()
            return True