from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

import api.routes.auth as auth_routes
from api.routes.auth import router
from api.services.auth import depends as auth_depends
from api.services.auth.depends import get_user


def _make_test_app() -> FastAPI:
    app = FastAPI()
    app.include_router(router)
    return app


def test_stack_mode_hides_email_password_auth_routes(monkeypatch):
    monkeypatch.setattr(auth_depends, "AUTH_PROVIDER", "stack")
    client = TestClient(_make_test_app())

    signup_response = client.post(
        "/auth/signup",
        json={
            "email": "user@example.com",
            "password": "password123",
            "name": "User",
        },
    )
    login_response = client.post(
        "/auth/login",
        json={
            "email": "user@example.com",
            "password": "password123",
        },
    )

    assert signup_response.status_code == 404
    assert signup_response.json() == {"detail": "Not found"}
    assert login_response.status_code == 404
    assert login_response.json() == {"detail": "Not found"}


def test_signup_disabled_returns_403(monkeypatch):
    monkeypatch.setattr(auth_routes, "ENABLE_SIGNUP", False)
    client = TestClient(_make_test_app())

    response = client.post(
        "/auth/signup",
        json={
            "email": "user@example.com",
            "password": "password123",
            "name": "User",
        },
    )

    assert response.status_code == 403
    assert response.json() == {"detail": "Signup is disabled"}


def test_stack_mode_keeps_current_user_route_available(monkeypatch):
    monkeypatch.setattr(auth_depends, "AUTH_PROVIDER", "stack")
    app = _make_test_app()
    app.dependency_overrides[get_user] = lambda: SimpleNamespace(
        id=7,
        email="user@example.com",
        selected_organization_id=42,
        provider_id="stack-user-1",
    )
    client = TestClient(app)

    response = client.get("/auth/me")

    assert response.status_code == 200
    assert response.json() == {
        "id": 7,
        "email": "user@example.com",
        "name": None,
        "organization_id": 42,
        "provider_id": "stack-user-1",
        # No membership row and no reachable database in this test, so the role
        # resolves to None rather than a guess.
        "role": None,
        # Same for the staff axis: no row, and this user is not a superuser.
        "staff_role": None,
        "is_client_org": False,
    }


def test_signup_records_pending_provisioning_and_marks_client_org(monkeypatch):
    from unittest.mock import AsyncMock

    monkeypatch.setattr(auth_depends, "AUTH_PROVIDER", "local")
    monkeypatch.setattr(auth_routes, "ENABLE_SIGNUP", True)
    monkeypatch.setattr(
        auth_routes.db_client, "get_user_by_email", AsyncMock(return_value=None)
    )
    created_user = SimpleNamespace(
        id=9, email="client@example.com", provider_id="oss_9"
    )
    created_org = SimpleNamespace(id=55)
    monkeypatch.setattr(
        auth_routes.db_client,
        "create_user_with_email",
        AsyncMock(return_value=created_user),
    )
    monkeypatch.setattr(
        auth_routes.db_client,
        "get_or_create_organization_by_provider_id",
        AsyncMock(return_value=(created_org, True)),
    )
    monkeypatch.setattr(
        auth_routes.db_client, "add_user_to_organization", AsyncMock()
    )
    monkeypatch.setattr(
        auth_routes.db_client, "update_user_selected_organization", AsyncMock()
    )
    monkeypatch.setattr(
        auth_routes.db_client, "set_org_member_role", AsyncMock()
    )
    record_pending = AsyncMock()
    monkeypatch.setattr(
        auth_routes.db_client, "record_provisioning_pending", record_pending
    )
    monkeypatch.setattr(
        auth_routes, "tenant_properties", AsyncMock(return_value={})
    )
    monkeypatch.setattr(auth_routes, "capture_event", lambda *a, **kw: None)

    client = TestClient(_make_test_app())
    response = client.post(
        "/auth/signup",
        json={
            "email": "client@example.com",
            "password": "password123",
            "name": "Client",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["user"]["role"] == "owner"
    assert body["user"]["staff_role"] is None
    assert body["user"]["is_client_org"] is True
    record_pending.assert_awaited_once_with(55)
