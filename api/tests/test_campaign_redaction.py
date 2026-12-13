"""Client redaction of operator infrastructure (Phase 7).

The API is the boundary, not the UI: a client can call any endpoint directly, so
the redaction has to happen where the response is built.
"""

from types import SimpleNamespace

import pytest

from api.db.models import OrganizationMemberModel
from api.routes.campaign import (
    CLIENT_TELEPHONY_LABEL,
    _get_telephony_configuration_name,
    _is_org_admin,
)
from api.services.auth.roles import OrgRole


def _user(*, user_id: int = 1, is_superuser: bool = False, org_id: int = 1):
    return SimpleNamespace(
        id=user_id,
        is_superuser=is_superuser,
        selected_organization_id=org_id,
    )


async def _set_role(db_session, user_id: int, organization_id: int, role: str):
    async with db_session.async_session() as session:
        session.add(
            OrganizationMemberModel(
                user_id=user_id, organization_id=organization_id, role=role
            )
        )
        await session.commit()


async def _org(db_session, suffix: str):
    user, _ = await db_session.get_or_create_user_by_provider_id(f"redact-{suffix}")
    org, _ = await db_session.get_or_create_organization_by_provider_id(
        org_provider_id=f"redact-org-{suffix}", user_id=user.id
    )
    return user, org


@pytest.mark.asyncio
async def test_client_gets_a_neutral_label(db_session):
    """A member must not see the telephony configuration's name."""
    user, org = await _org(db_session, "member")
    await _set_role(db_session, user.id, org.id, OrgRole.MEMBER.value)

    name = await _get_telephony_configuration_name(
        42, org.id, _user(user_id=user.id, org_id=org.id)
    )

    assert name == CLIENT_TELEPHONY_LABEL
    assert name == "Phone number"


@pytest.mark.asyncio
async def test_admin_still_sees_the_real_name(db_session, monkeypatch):
    user, org = await _org(db_session, "admin")
    await _set_role(db_session, user.id, org.id, OrgRole.ADMIN.value)

    async def fake_lookup(config_id, organization_id, active_only=False):
        return SimpleNamespace(name="Twilio trunk 1")

    monkeypatch.setattr(
        "api.routes.campaign.db_client.get_telephony_configuration_for_org",
        fake_lookup,
    )

    name = await _get_telephony_configuration_name(
        42, org.id, _user(user_id=user.id, org_id=org.id)
    )

    assert name == "Twilio trunk 1"


@pytest.mark.asyncio
async def test_superuser_sees_the_real_name(db_session, monkeypatch):
    """The platform operator is not a member of every client org."""
    user, org = await _org(db_session, "superuser")

    async def fake_lookup(config_id, organization_id, active_only=False):
        return SimpleNamespace(name="Twilio trunk 1")

    monkeypatch.setattr(
        "api.routes.campaign.db_client.get_telephony_configuration_for_org",
        fake_lookup,
    )

    name = await _get_telephony_configuration_name(
        42, org.id, _user(user_id=user.id, is_superuser=True)
    )

    assert name == "Twilio trunk 1"


@pytest.mark.asyncio
async def test_no_config_id_is_none_regardless_of_role(db_session):
    user, org = await _org(db_session, "none")
    assert (
        await _get_telephony_configuration_name(None, org.id, _user(org_id=org.id))
    ) is None


@pytest.mark.asyncio
async def test_legacy_association_without_a_row_is_treated_as_admin(db_session):
    """Pre-RBAC users keep the access they had; the label is not a regression.

    A user who predates ``organization_members`` has only the legacy
    ``organization_users`` association, and the fallback resolves that to
    ``admin`` — exactly the access they had before roles existed.
    """
    user, org = await _org(db_session, "legacy")
    await db_session.add_user_to_organization(user.id, org.id)
    assert await _is_org_admin(_user(user_id=user.id, org_id=org.id)) is True


@pytest.mark.asyncio
async def test_user_with_no_membership_at_all_is_redacted(db_session):
    """Fails closed: no membership is not a reason to show operator detail."""
    user, org = await _org(db_session, "no-membership")
    assert await _is_org_admin(_user(user_id=user.id, org_id=org.id)) is False


@pytest.mark.asyncio
async def test_viewer_is_redacted(db_session):
    user, org = await _org(db_session, "viewer")
    await _set_role(db_session, user.id, org.id, OrgRole.VIEWER.value)
    assert await _is_org_admin(_user(user_id=user.id, org_id=org.id)) is False


def test_the_label_carries_no_provider_name():
    assert CLIENT_TELEPHONY_LABEL == "Phone number"
    for forbidden in ("twilio", "telnyx", "plivo", "vonage", "cloudonix"):
        assert forbidden not in CLIENT_TELEPHONY_LABEL.lower()
