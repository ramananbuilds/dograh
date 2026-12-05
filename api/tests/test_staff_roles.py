"""Platform staff role axis (RBAC-1).

Runs against the real database: the point of the axis is that a grant is a row
an operator can revoke, so a mocked session would assert nothing.
"""

import pytest

from api.services.auth.staff_roles import (
    BILLING_ROLES,
    IMPERSONATION_ROLES,
    PLATFORM_ADMIN_ROLES,
    REPORTING_ROLES,
    StaffRole,
    is_platform_admin,
    may_impersonate,
    may_manage_billing,
    may_read_reporting,
    parse_staff_role,
    staff_role_at_least,
    staff_role_rank,
)


async def _make_user(db_session, suffix: str):
    user, _ = await db_session.get_or_create_user_by_provider_id(f"staff-{suffix}")
    return user


# ---------------------------------------------------------------------------
# Pure role logic
# ---------------------------------------------------------------------------


def test_parse_staff_role_accepts_every_role():
    for role in StaffRole:
        assert parse_staff_role(role.value) is role
        assert parse_staff_role(role) is role


def test_parse_staff_role_rejects_junk():
    assert parse_staff_role("superuser") is None
    assert parse_staff_role(None) is None
    assert parse_staff_role(7) is None


def test_rank_orders_least_to_most_privileged():
    assert staff_role_rank(StaffRole.SUPERADMIN) > staff_role_rank(StaffRole.SUPPORT)
    assert staff_role_rank(StaffRole.SUPPORT) > staff_role_rank(StaffRole.BILLING)
    assert staff_role_rank(StaffRole.BILLING) > staff_role_rank(StaffRole.ANALYST)


def test_unknown_role_ranks_below_everything():
    assert staff_role_rank("nonsense") == -1
    assert not staff_role_at_least("nonsense", StaffRole.ANALYST)


def test_at_least_is_inclusive():
    assert staff_role_at_least(StaffRole.SUPERADMIN, StaffRole.SUPERADMIN)
    assert staff_role_at_least(StaffRole.SUPPORT, StaffRole.BILLING)
    assert not staff_role_at_least(StaffRole.ANALYST, StaffRole.BILLING)


def test_capability_sets_match_the_decision_table():
    """superadmin only for platform config; support can impersonate; billing can move money."""
    assert is_platform_admin(StaffRole.SUPERADMIN)
    assert not is_platform_admin(StaffRole.SUPPORT)
    assert not is_platform_admin(StaffRole.BILLING)
    assert not is_platform_admin(StaffRole.ANALYST)
    assert not is_platform_admin(None)

    assert may_impersonate(StaffRole.SUPERADMIN)
    assert may_impersonate(StaffRole.SUPPORT)
    assert not may_impersonate(StaffRole.BILLING)
    assert not may_impersonate(StaffRole.ANALYST)

    assert may_manage_billing(StaffRole.BILLING)
    assert may_manage_billing(StaffRole.SUPERADMIN)
    assert not may_manage_billing(StaffRole.SUPPORT)

    assert may_read_reporting(StaffRole.ANALYST)
    assert may_read_reporting(StaffRole.SUPERADMIN)
    assert not may_read_reporting(StaffRole.SUPPORT)


def test_unknown_and_none_are_denied_everywhere():
    for role in (None, "root", ""):
        assert not is_platform_admin(role)
        assert not may_impersonate(role)
        assert not may_manage_billing(role)
        assert not may_read_reporting(role)


def test_superadmin_is_the_only_member_of_the_platform_admin_set():
    assert PLATFORM_ADMIN_ROLES == frozenset({StaffRole.SUPERADMIN})
    assert StaffRole.SUPPORT in IMPERSONATION_ROLES
    assert StaffRole.BILLING in BILLING_ROLES
    assert StaffRole.ANALYST in REPORTING_ROLES


# ---------------------------------------------------------------------------
# Persistence
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_no_row_means_not_staff(db_session):
    user = await _make_user(db_session, "no-row")
    assert await db_session.get_staff_role(user.id) is None


@pytest.mark.asyncio
async def test_grant_then_read_back(db_session):
    user = await _make_user(db_session, "grant")
    await db_session.set_staff_role(user.id, StaffRole.SUPPORT)
    assert await db_session.get_staff_role(user.id) is StaffRole.SUPPORT


@pytest.mark.asyncio
async def test_grant_is_upsert_not_duplicate(db_session):
    """A second grant changes the role rather than adding a row."""
    user = await _make_user(db_session, "upsert")
    await db_session.set_staff_role(user.id, StaffRole.ANALYST)
    await db_session.set_staff_role(user.id, StaffRole.BILLING)

    assert await db_session.get_staff_role(user.id) is StaffRole.BILLING
    members = await db_session.list_staff_members()
    assert [m.user_id for m in members].count(user.id) == 1


@pytest.mark.asyncio
async def test_revoked_grant_reads_as_not_staff(db_session):
    user = await _make_user(db_session, "revoke")
    await db_session.set_staff_role(user.id, StaffRole.SUPERADMIN)
    assert await db_session.revoke_staff_role(user.id) is True

    assert await db_session.get_staff_role(user.id) is None
    # The row survives so the audit trail does: revoked grants are hidden from
    # the default listing but still on disk.
    assert await db_session.list_staff_members() == []
    assert len(await db_session.list_staff_members(include_revoked=True)) == 1


@pytest.mark.asyncio
async def test_regrant_after_revoke_clears_revocation(db_session):
    user = await _make_user(db_session, "regrant")
    await db_session.set_staff_role(user.id, StaffRole.SUPPORT)
    await db_session.revoke_staff_role(user.id)
    await db_session.set_staff_role(user.id, StaffRole.SUPPORT)

    assert await db_session.get_staff_role(user.id) is StaffRole.SUPPORT
    assert len(await db_session.list_staff_members()) == 1


@pytest.mark.asyncio
async def test_revoke_without_a_grant_is_a_no_op(db_session):
    user = await _make_user(db_session, "revoke-none")
    assert await db_session.revoke_staff_role(user.id) is False


@pytest.mark.asyncio
async def test_revoking_a_revoked_grant_is_false(db_session):
    user = await _make_user(db_session, "revoke-twice")
    await db_session.set_staff_role(user.id, StaffRole.BILLING)
    await db_session.revoke_staff_role(user.id)
    assert await db_session.revoke_staff_role(user.id) is False
