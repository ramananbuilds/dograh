"""Operator-only endpoints must reject a plain org member.

``organization.py``, ``user.py`` and ``service_keys.py`` each mix endpoints a
client portal needs with endpoints that configure providers, trunks, phone
numbers, observability or key material. A router-level dependency is therefore
not available to them, so the split is carried per endpoint by the ``OrgAdmin``
alias. That makes it easy to drop the gate off one endpoint during an unrelated
edit, which is what this file pins down.

Two halves, both free of the database:

* the gate is *wired* to the operator endpoints and absent from the client-safe
  ones, read straight off each route's dependency tree;
* the gate itself lets an admin or a superuser through and refuses a member,
  exercised on a throwaway route that carries the same alias.
"""

from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from api.routes import (
    billing_local,
    campaign,
    folder,
    organization,
    service_keys,
    superuser,
    user,
    workflow,
    workflow_builder,
)
from api.services.auth.depends import (
    get_user,
    get_user_with_selected_organization,
    require_client_org_admin,
    require_impersonation_staff,
    require_org_admin,
    require_org_writer,
)
from api.services.auth.roles import OrgRole

# Endpoints a client portal is allowed to reach.
CLIENT_SAFE = [
    (organization.router, "/organizations/context"),
    (organization.router, "/organizations/preferences"),
    (organization.router, "/organizations/disposition-codes"),
    (organization.router, "/organizations/campaign-defaults"),
    (user.router, "/user/auth/user"),
    (user.router, "/user/configurations/user"),
    (user.router, "/user/onboarding-state"),
    (user.router, "/user/configurations/defaults"),
]

# Endpoints that configure the platform or mint key material.
OPERATOR_ONLY = [
    (organization.router, "/organizations/telephony-configs"),
    (organization.router, "/organizations/telephony-providers/metadata"),
    (organization.router, "/organizations/telephony-config-warnings"),
    (organization.router, "/organizations/telephony-configs/{config_id}"),
    (organization.router, "/organizations/telephony-configs/{config_id}/trunks"),
    (organization.router, "/organizations/telephony-configs/{config_id}/phone-numbers"),
    (organization.router, "/organizations/langfuse-credentials"),
    (organization.router, "/organizations/call-events/test"),
    (user.router, "/user/api-keys"),
    (service_keys.router, "/user/service-keys"),
]


def _route(router, path, method: str | None = None):
    for candidate in router.routes:
        if getattr(candidate, "path", None) != path:
            continue
        if method is None or method in getattr(candidate, "methods", set()):
            return candidate
    raise AssertionError(f"{method or ''} {path} is not a route on this router".strip())


def _dependencies(dependant):
    """Every dependency in a route's tree, the route's own handler excluded."""
    found = [dependant.call]
    for sub in dependant.dependencies:
        found.extend(_dependencies(sub))
    return found


@pytest.mark.parametrize("router,path", OPERATOR_ONLY)
def test_operator_endpoints_carry_the_admin_gate(router, path):
    assert require_org_admin in _dependencies(_route(router, path).dependant)


@pytest.mark.parametrize("router,path", CLIENT_SAFE)
def test_client_safe_endpoints_do_not_carry_the_admin_gate(router, path):
    assert require_org_admin not in _dependencies(_route(router, path).dependant)


@pytest.fixture
def caller(monkeypatch):
    """Replace the identity lookup so no request reaches the database."""
    monkeypatch.setattr(
        "api.services.auth.depends.db_client.get_effective_org_role",
        AsyncMock(return_value=OrgRole.MEMBER),
    )
    monkeypatch.setattr(
        "api.services.auth.depends.db_client.get_organization_provisioning",
        AsyncMock(return_value=None),
    )
    user_model = MagicMock()
    user_model.id = 1
    user_model.is_superuser = False
    user_model.selected_organization_id = 7
    return user_model


def _probe_client(caller):
    """A one-route app carrying the same alias the real endpoints use."""
    app = FastAPI()

    @app.get("/probe")
    async def probe(user: organization.OrgAdmin):
        return {"ok": True}

    app.dependency_overrides[get_user] = lambda: caller
    app.dependency_overrides[get_user_with_selected_organization] = lambda: caller
    return TestClient(app)


def test_gate_refuses_a_member(caller):
    assert _probe_client(caller).get("/probe").status_code == 403


def test_gate_allows_an_admin(caller, monkeypatch):
    monkeypatch.setattr(
        "api.services.auth.depends.db_client.get_effective_org_role",
        AsyncMock(return_value=OrgRole.ADMIN),
    )
    assert _probe_client(caller).get("/probe").status_code == 200


def test_gate_allows_a_superuser(caller):
    """The operator is not a member of every client org and always passes."""
    caller.is_superuser = True
    assert _probe_client(caller).get("/probe").status_code == 200


@pytest.mark.parametrize(
    "router,path",
    [
        (user.router, "/user/configurations/defaults"),
        (workflow.router, "/workflow/templates"),
    ],
)
def test_client_safe_routes_require_authenticated_user(router, path):
    assert get_user in _dependencies(_route(router, path).dependant)


@pytest.mark.parametrize(
    "router,path",
    [
        (workflow.router, "/workflow/create/definition"),
        (workflow.router, "/workflow/{workflow_id}"),
        (campaign.router, "/campaign/create"),
        (campaign.router, "/campaign/{campaign_id}/start"),
    ],
)
def test_mutating_workflow_and_campaign_routes_require_org_writer(router, path):
    assert require_org_writer in _dependencies(_route(router, path).dependant)


def test_writer_gate_refuses_viewer_and_allows_member(caller, monkeypatch):
    app = FastAPI()

    @app.post("/write")
    async def write_probe(_user=Depends(require_org_writer)):
        return {"ok": True}

    app.dependency_overrides[get_user] = lambda: caller
    app.dependency_overrides[get_user_with_selected_organization] = lambda: caller
    client = TestClient(app)

    monkeypatch.setattr(
        "api.services.auth.depends.db_client.get_effective_org_role",
        AsyncMock(return_value=OrgRole.VIEWER),
    )
    assert client.post("/write").status_code == 403

    monkeypatch.setattr(
        "api.services.auth.depends.db_client.get_effective_org_role",
        AsyncMock(return_value=OrgRole.MEMBER),
    )
    assert client.post("/write").status_code == 200


@pytest.mark.parametrize(
    "router,path,method,expected_dep",
    [
        (
            workflow_builder.router,
            "/workflow/builder/workflow/{workflow_id}/session",
            "POST",
            require_org_writer,
        ),
        (
            workflow_builder.router,
            "/workflow/builder/{session_id}/turn",
            "POST",
            require_org_writer,
        ),
        (
            workflow_builder.router,
            "/workflow/builder/{session_id}/runs/{run_id}/cancel",
            "POST",
            require_org_writer,
        ),
        (
            workflow_builder.router,
            "/workflow/builder/{session_id}/save",
            "POST",
            require_org_writer,
        ),
        (folder.router, "/folder/", "POST", require_org_writer),
        (folder.router, "/folder/{folder_id}", "PUT", require_org_writer),
        (folder.router, "/folder/{folder_id}", "DELETE", require_org_writer),
        (billing_local.router, "/billing/top-ups", "POST", require_client_org_admin),
        (billing_local.router, "/billing/invoices", "POST", require_client_org_admin),
        (
            superuser.router,
            "/superuser/impersonate",
            "POST",
            require_impersonation_staff,
        ),
        (
            superuser.router,
            "/superuser/workflow-runs",
            "GET",
            require_impersonation_staff,
        ),
    ],
)
def test_secondary_routes_carry_their_role_gates(router, path, method, expected_dep):
    assert expected_dep in _dependencies(_route(router, path, method).dependant)


def test_operator_gate_refuses_owner_of_client_provisioned_org(caller, monkeypatch):
    monkeypatch.setattr(
        "api.services.auth.depends.db_client.get_effective_org_role",
        AsyncMock(return_value=OrgRole.OWNER),
    )
    monkeypatch.setattr(
        "api.services.auth.depends.db_client.get_organization_provisioning",
        AsyncMock(return_value=MagicMock(status="pending")),
    )
    assert _probe_client(caller).get("/probe").status_code == 403

    app = FastAPI()

    @app.get("/client-admin-probe")
    async def client_admin_probe(_user=Depends(require_client_org_admin)):
        return {"ok": True}

    app.dependency_overrides[get_user] = lambda: caller
    app.dependency_overrides[get_user_with_selected_organization] = lambda: caller
    assert TestClient(app).get("/client-admin-probe").status_code == 200


def test_operator_gate_allows_backfilled_preexisting_org_owner(caller, monkeypatch):
    from types import SimpleNamespace

    from api.services.auth.effective_roles import is_client_workspace

    monkeypatch.setattr(
        "api.services.auth.depends.db_client.get_effective_org_role",
        AsyncMock(return_value=OrgRole.OWNER),
    )
    monkeypatch.setattr(
        "api.services.auth.depends.db_client.get_organization_provisioning",
        AsyncMock(
            return_value=SimpleNamespace(
                status="provisioned",
                provisioned_by=None,
                detail="Backfilled: organization predates provisioning",
            )
        ),
    )
    assert _probe_client(caller).get("/probe").status_code == 200
    import asyncio

    assert asyncio.run(is_client_workspace(7)) is False
