"""Voice catalog and provider pricing persistence (client portal, Phase 3).

New, local-only data access. Upstream discovers voices live from the provider
and has no catalog table and no price book; see
``api/services/voice_catalog/pricing.py`` for the formula and
``api/services/voice_catalog/catalog.py`` for the client/admin shapes.
"""

from typing import Optional

from sqlalchemy import select

from api.db.base_client import BaseDBClient
from api.db.models import ProviderPricingModel, VoiceCatalogEntryModel
from api.services.voice_catalog.pricing import UnknownTier, parse_tier


class VoiceCatalogClient(BaseDBClient):
    # -- provider pricing ---------------------------------------------------

    async def get_provider_pricing(
        self, provider: str
    ) -> Optional[ProviderPricingModel]:
        async with self.async_session() as session:
            result = await session.execute(
                select(ProviderPricingModel).where(
                    ProviderPricingModel.provider == provider
                )
            )
            return result.scalars().first()

    async def list_provider_pricing(
        self, *, active_only: bool = True
    ) -> list[ProviderPricingModel]:
        stmt = select(ProviderPricingModel)
        if active_only:
            stmt = stmt.where(ProviderPricingModel.is_active.is_(True))
        stmt = stmt.order_by(ProviderPricingModel.provider)
        async with self.async_session() as session:
            result = await session.execute(stmt)
            return list(result.scalars().all())

    async def upsert_provider_pricing(
        self,
        provider: str,
        *,
        base_rate_per_minute_usd: float,
        notes: str | None = None,
        is_active: bool = True,
    ) -> ProviderPricingModel:
        async with self.async_session() as session:
            row = await session.scalar(
                select(ProviderPricingModel)
                .where(ProviderPricingModel.provider == provider)
                .with_for_update()
            )
            if row is None:
                row = ProviderPricingModel(
                    provider=provider,
                    base_rate_per_minute_usd=base_rate_per_minute_usd,
                    notes=notes,
                    is_active=is_active,
                )
                session.add(row)
            else:
                row.base_rate_per_minute_usd = base_rate_per_minute_usd
                row.notes = notes
                row.is_active = is_active
            await session.commit()
            await session.refresh(row)
            return row

    async def delete_provider_pricing(self, provider: str) -> bool:
        async with self.async_session() as session:
            row = await session.scalar(
                select(ProviderPricingModel).where(
                    ProviderPricingModel.provider == provider
                )
            )
            if row is None:
                return False
            await session.delete(row)
            await session.commit()
            return True

    # -- catalog entries ----------------------------------------------------

    async def get_voice_catalog_entry(
        self, entry_uuid: str, *, active_only: bool = False
    ) -> Optional[VoiceCatalogEntryModel]:
        stmt = select(VoiceCatalogEntryModel).where(
            VoiceCatalogEntryModel.uuid == str(entry_uuid)
        )
        if active_only:
            stmt = stmt.where(VoiceCatalogEntryModel.is_active.is_(True))
        async with self.async_session() as session:
            result = await session.execute(stmt)
            return result.scalars().first()

    async def get_voice_catalog_entry_by_voice_id(
        self, provider: str, voice_id: str
    ) -> Optional[VoiceCatalogEntryModel]:
        async with self.async_session() as session:
            result = await session.execute(
                select(VoiceCatalogEntryModel).where(
                    VoiceCatalogEntryModel.provider == provider,
                    VoiceCatalogEntryModel.voice_id == voice_id,
                )
            )
            return result.scalars().first()

    async def list_voice_catalog_entries(
        self, *, provider: str | None = None, active_only: bool = False
    ) -> list[VoiceCatalogEntryModel]:
        stmt = select(VoiceCatalogEntryModel)
        if provider:
            stmt = stmt.where(VoiceCatalogEntryModel.provider == provider)
        if active_only:
            stmt = stmt.where(VoiceCatalogEntryModel.is_active.is_(True))
        stmt = stmt.order_by(VoiceCatalogEntryModel.name, VoiceCatalogEntryModel.id)
        async with self.async_session() as session:
            result = await session.execute(stmt)
            return list(result.scalars().all())

    async def create_voice_catalog_entry(
        self,
        *,
        provider: str,
        voice_id: str,
        name: str,
        tier: str,
        description: str | None = None,
        language: str | None = None,
        accent: str | None = None,
        gender: str | None = None,
        age: str | None = None,
        use_cases: list | None = None,
        preview_url: str | None = None,
        is_active: bool = True,
    ) -> VoiceCatalogEntryModel:
        # Validate before the write so a bad tier is a 422, not a stored row
        # that silently prices at the default tier.
        parse_tier(tier)
        row = VoiceCatalogEntryModel(
            provider=provider,
            voice_id=voice_id,
            name=name,
            tier=tier,
            description=description,
            language=language,
            accent=accent,
            gender=gender,
            age=age,
            use_cases=list(use_cases or []),
            preview_url=preview_url,
            is_active=is_active,
        )
        async with self.async_session() as session:
            session.add(row)
            await session.commit()
            await session.refresh(row)
            return row

    async def update_voice_catalog_entry(
        self,
        entry_uuid: str,
        *,
        changes: dict,
        expected_revision: int | None = None,
    ) -> Optional[VoiceCatalogEntryModel]:
        if "tier" in changes:
            parse_tier(changes["tier"])

        async with self.async_session() as session:
            row = await session.scalar(
                select(VoiceCatalogEntryModel)
                .where(VoiceCatalogEntryModel.uuid == str(entry_uuid))
                .with_for_update()
            )
            if row is None:
                return None
            if expected_revision is not None and row.revision != expected_revision:
                raise ValueError("Voice catalog entry changed; refresh and retry")

            for key in (
                "name",
                "tier",
                "description",
                "language",
                "accent",
                "gender",
                "age",
                "preview_url",
                "is_active",
            ):
                if key in changes:
                    setattr(row, key, changes[key])
            if "use_cases" in changes:
                row.use_cases = list(changes["use_cases"] or [])

            row.revision = (row.revision or 1) + 1
            await session.commit()
            await session.refresh(row)
            return row

    async def delete_voice_catalog_entry(self, entry_uuid: str) -> bool:
        async with self.async_session() as session:
            row = await session.scalar(
                select(VoiceCatalogEntryModel).where(
                    VoiceCatalogEntryModel.uuid == str(entry_uuid)
                )
            )
            if row is None:
                return False
            await session.delete(row)
            await session.commit()
            return True