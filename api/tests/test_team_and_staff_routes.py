"""Unit tests for org team management and platform staff role endpoints."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.routes import team_and_staff
from api.services.auth.depends import (
    get_user,
    get_user_with_selected_organization,
    require_client_org_admin,
    require_platform_admin,
)
from api.services.auth.roles import OrgRole
from api.services.auth.staff_roles import StaffRole


def _client_app(actor):
    app = FastAPI()
    app.include_router(team_and_staff.router)
    app.dependency_overrides[get_user] = lambda: actor
    app.dependency_overrides[get_user_with_selected_organization] = lambda: actor
    app.dependency_overrides[require_client_org_admin] = lambda: actor
    app.dependency_overrides[require_platform_admin] = lambda: actor
    return TestClient(app)


def test_list_org_members_returns_workspace_members(monkeypatch):
    actor = SimpleNamespace(id=1, selected_organization_id=10, is_superuser=False)
    monkeypatch.setattr(
        team_and_staff.db_client,
        "list_organization_members_with_users",
        AsyncMock(
            return_value=[
                {
                    "user_id": 1,
                    "email": "owner@example.com",
                    "role": "owner",
                    "created_at": None,
                },
                {
                    "user_id": 2,
                    "email": "viewer@example.com",
                    "role": "viewer",
                    "created_at": None,
                },
            ]
        ),
    )

    resp = _client_app(actor).get("/organizations/members")

    assert resp.status_code == 200
    assert [row["role"] for row in resp.json()] == ["owner", "viewer"]


def test_admin_cannot_assign_owner_role(monkeypatch):
    actor = SimpleNamespace(id=2, selected_organization_id=10, is_superuser=False)
    monkeypatch.setattr(
        team_and_staff.db_client,
        "get_effective_org_role",
        AsyncMock(return_value=OrgRole.ADMIN),
    )

    resp = _client_app(actor).post(
        "/organizations/members",
        json={"email": "new@example.com", "role": "owner"},
    )

    assert resp.status_code == 403


def test_cannot_demote_last_owner(monkeypatch):
    actor = SimpleNamespace(id=1, selected_organization_id=10, is_superuser=False)
    monkeypatch.setattr(
        team_and_staff.db_client,
        "get_effective_org_role",
        AsyncMock(return_value=OrgRole.OWNER),
    )
    monkeypatch.setattr(
        team_and_staff.db_client,
        "list_organization_members_with_users",
        AsyncMock(
            return_value=[
                {
                    "user_id": 1,
                    "email": "owner@example.com",
                    "role": "owner",
                    "created_at": None,
                }
            ]
        ),
    )

    resp = _client_app(actor).patch(
        "/organizations/members/1",
        json={"role": "member"},
    )

    assert resp.status_code == 409


def test_grant_and_revoke_platform_staff(monkeypatch):
    actor = SimpleNamespace(id=5, selected_organization_id=1, is_superuser=True)
    target = SimpleNamespace(id=12, email="billing@example.com")
    monkeypatch.setattr(
        team_and_staff.db_client, "get_user_by_email", AsyncMock(return_value=target)
    )
    monkeypatch.setattr(
        team_and_staff.db_client,
        "set_staff_role",
        AsyncMock(
            return_value=SimpleNamespace(
                staff_role=StaffRole.BILLING.value,
                revoked_at=None,
                created_at=datetime.now(UTC),
            )
        ),
    )
    revoke_mock = AsyncMock(return_value=True)
    monkeypatch.setattr(team_and_staff.db_client, "revoke_staff_role", revoke_mock)

    client = _client_app(actor)
    grant_resp = client.post(
        "/platform/staff",
        json={"email": "billing@example.com", "staff_role": "billing"},
    )
    assert grant_resp.status_code == 201
    assert grant_resp.json()["staff_role"] == "billing"

    self_revoke = client.delete("/platform/staff/5")
    assert self_revoke.status_code == 400

    revoke_resp = client.delete("/platform/staff/12")
    assert revoke_resp.status_code == 204
    revoke_mock.assert_awaited_once_with(12)
