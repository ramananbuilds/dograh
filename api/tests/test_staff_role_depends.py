"""Authorization gates added in Phase 2.

Two gates, both tested at the dependency level rather than through HTTP: the
dependency *is* the boundary, and a TestClient would only re-assert FastAPI's
own plumbing.
"""

import pytest
from fastapi import HTTPException

from api.db.models import UserModel
from api.services.auth import depends as auth_depends
from api.services.auth.depends import require_billing_staff, require_platform_admin
from api.services.auth.staff_roles import StaffRole


def _user(*, user_id: int = 1, is_superuser: bool = False) -> UserModel:
    return UserModel(id=user_id, email="u@example.com", is_superuser=is_superuser)


def _stub_staff_role(monkeypatch, role: StaffRole | None) -> None:
    """Make the staff lookup return `role`, without a database."""

    async def _get_staff_role(_user_id: int) -> StaffRole | None:
        return role

    monkeypatch.setattr(auth_depends.db_client, "get_staff_role", _get_staff_role)


async def _run(dependency, user: UserModel):
    return await dependency(user=user)


@pytest.mark.asyncio
async def test_platform_admin_allows_superadmin(monkeypatch):
    _stub_staff_role(monkeypatch, StaffRole.SUPERADMIN)
    user = _user()
    assert await _run(require_platform_admin, user) is user


@pytest.mark.asyncio
async def test_platform_admin_rejects_support(monkeypatch):
    """A support agent can impersonate but must not touch provider config."""
    _stub_staff_role(monkeypatch, StaffRole.SUPPORT)
    with pytest.raises(HTTPException) as excinfo:
        await _run(require_platform_admin, _user())
    assert excinfo.value.status_code == 403


@pytest.mark.asyncio
async def test_platform_admin_rejects_billing(monkeypatch):
    _stub_staff_role(monkeypatch, StaffRole.BILLING)
    with pytest.raises(HTTPException) as excinfo:
        await _run(require_platform_admin, _user())
    assert excinfo.value.status_code == 403


@pytest.mark.asyncio
async def test_platform_admin_rejects_analyst(monkeypatch):
    _stub_staff_role(monkeypatch, StaffRole.ANALYST)
    with pytest.raises(HTTPException) as excinfo:
        await _run(require_platform_admin, _user())
    assert excinfo.value.status_code == 403


@pytest.mark.asyncio
async def test_billing_gate_allows_billing_role(monkeypatch):
    _stub_staff_role(monkeypatch, StaffRole.BILLING)
    user = _user()
    assert await _run(require_billing_staff, user) is user


@pytest.mark.asyncio
async def test_billing_gate_allows_superadmin(monkeypatch):
    _stub_staff_role(monkeypatch, StaffRole.SUPERADMIN)
    user = _user()
    assert await _run(require_billing_staff, user) is user


@pytest.mark.asyncio
async def test_billing_gate_rejects_analyst(monkeypatch):
    _stub_staff_role(monkeypatch, StaffRole.ANALYST)
    with pytest.raises(HTTPException) as excinfo:
        await _run(require_billing_staff, _user())
    assert excinfo.value.status_code == 403


@pytest.mark.asyncio
async def test_client_user_with_no_staff_row_is_denied(monkeypatch):
    _stub_staff_role(monkeypatch, None)
    with pytest.raises(HTTPException) as excinfo:
        await _run(require_platform_admin, _user())
    assert excinfo.value.status_code == 403


@pytest.mark.asyncio
async def test_superuser_without_a_staff_row_is_treated_as_superadmin(monkeypatch):
    """An operator promoted before the staff table existed must not be locked out."""
    _stub_staff_role(monkeypatch, None)
    user = _user(is_superuser=True)
    assert await _run(require_platform_admin, user) is user


@pytest.mark.asyncio
async def test_explicit_staff_row_is_authoritative_even_below_superadmin(monkeypatch):
    """A demoted superuser loses access: the row, not the boolean, decides."""
    _stub_staff_role(monkeypatch, StaffRole.ANALYST)
    with pytest.raises(HTTPException) as excinfo:
        await _run(require_platform_admin, _user(is_superuser=True))
    assert excinfo.value.status_code == 403


@pytest.mark.asyncio
async def test_denial_message_names_the_required_roles(monkeypatch):
    _stub_staff_role(monkeypatch, None)
    with pytest.raises(HTTPException) as excinfo:
        await _run(require_billing_staff, _user())
    # The message is what an operator sees; it has to say which role is missing.
    assert "billing" in excinfo.value.detail
    assert "superadmin" in excinfo.value.detail
