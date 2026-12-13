"""Tests for billing_local endpoints enriched for client UX and admin queue."""

from unittest.mock import AsyncMock, patch

import pytest

from api.routes.billing_local import admin_list_top_ups, get_wallet
from api.services.billing.topups import create_top_up_request


@pytest.mark.asyncio
async def test_wallet_endpoint_reports_provisioning_status_and_client_flag(db_session):
    user, _ = await db_session.get_or_create_user_by_provider_id("wallet-route-u1")
    org, _ = await db_session.get_or_create_organization_by_provider_id(
        org_provider_id="wallet-route-org1", user_id=user.id
    )
    user.selected_organization_id = org.id

    with (
        patch(
            "api.routes.billing_local.db_client.get_provisioning_status",
            new=AsyncMock(return_value="pending"),
        ),
        patch(
            "api.routes.billing_local.is_client_workspace",
            new=AsyncMock(return_value=True),
        ),
    ):
        payload = await get_wallet(user=user)

    assert payload["provisioning_status"] == "pending"
    assert payload["is_client_org"] is True


@pytest.mark.asyncio
async def test_admin_top_ups_include_owner_email(db_session):
    from sqlalchemy import update

    from api.db.models import OrganizationMemberModel, UserModel

    user, _ = await db_session.get_or_create_user_by_provider_id("topup-route-owner")
    org, _ = await db_session.get_or_create_organization_by_provider_id(
        org_provider_id="topup-route-org", user_id=user.id
    )
    async with db_session.async_session() as session:
        await session.execute(
            update(UserModel)
            .where(UserModel.id == user.id)
            .values(email="topup-owner@example.com")
        )
        session.add(
            OrganizationMemberModel(
                organization_id=org.id,
                user_id=user.id,
                role="owner",
            )
        )
        await session.commit()
    await create_top_up_request(
        org.id, amount_micros=500_000, method="upi", reference="UTR-ROUTE-1"
    )

    items = await admin_list_top_ups(status="pending", _user=user)
    match = next(row for row in items if row["reference"] == "UTR-ROUTE-1")
    assert match["organization_id"] == org.id
    assert match["owner_email"] == "topup-owner@example.com"
