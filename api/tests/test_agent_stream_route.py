from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from api.services.auth.agent_stream_token import (
    generate_stream_secret,
    hash_stream_secret,
    issue_stream_token,
)
from api.services.call_concurrency import CallConcurrencyLimitError

WORKFLOW_UUID = "agent-uuid"


class _FakeWebSocket:
    def __init__(self, query_params: dict[str, str] | None = None):
        self.query_params = query_params or {}
        self.accept = AsyncMock()
        self.close = AsyncMock()


def _signed_query(secret: str, **extra: str) -> dict[str, str]:
    """A valid ``token`` query param for ``WORKFLOW_UUID``, signed with ``secret``."""
    token, _ = issue_stream_token(workflow_uuid=WORKFLOW_UUID, secret=secret)
    return {"token": token, **extra}


def _secret_row(secret: str) -> SimpleNamespace:
    return SimpleNamespace(secret_hash=hash_stream_secret(secret))


def _workflow() -> SimpleNamespace:
    return SimpleNamespace(
        id=11,
        user_id=22,
        organization_id=33,
        template_context_variables={"existing": "context"},
        released_definition=SimpleNamespace(id=55, template_context_variables={}),
        current_definition=None,
    )


@pytest.mark.asyncio
async def test_agent_stream_rejects_unsigned_request():
    """A socket with no token must be closed before it can start a billable run."""
    from api.routes.agent_stream import agent_stream_websocket

    websocket = _FakeWebSocket({"custom": "value"})
    secret = generate_stream_secret()

    with (
        patch("api.routes.agent_stream.telephony_registry") as registry,
        patch("api.routes.agent_stream.db_client") as db_client,
        patch("api.routes.agent_stream.call_concurrency") as mock_concurrency,
        patch(
            "api.routes.agent_stream.authorize_workflow_run_start",
            new=AsyncMock(),
        ) as authorize,
    ):
        registry.get_optional.return_value = SimpleNamespace(
            provider_cls=lambda _config: SimpleNamespace()
        )
        db_client.get_workflow_by_uuid_unscoped = AsyncMock(return_value=_workflow())
        db_client.get_agent_stream_secret = AsyncMock(
            return_value=_secret_row(secret)
        )
        db_client.get_user_by_id = AsyncMock(return_value=SimpleNamespace(id=22))
        mock_concurrency.acquire_org_slot = AsyncMock()
        db_client.create_workflow_run = AsyncMock()

        await agent_stream_websocket(websocket, "cloudonix", WORKFLOW_UUID)

    websocket.close.assert_awaited_once_with(
        code=1008, reason="Invalid or missing stream token"
    )
    # Nothing billable was touched.
    mock_concurrency.acquire_org_slot.assert_not_awaited()
    db_client.create_workflow_run.assert_not_awaited()
    authorize.assert_not_awaited()


@pytest.mark.asyncio
async def test_agent_stream_rejects_token_signed_with_wrong_secret():
    from api.routes.agent_stream import agent_stream_websocket

    secret = generate_stream_secret()
    websocket = _FakeWebSocket(_signed_query(secret))
    other_secret = generate_stream_secret()
    token, _ = issue_stream_token(workflow_uuid=WORKFLOW_UUID, secret=other_secret)
    websocket.query_params["token"] = token

    with (
        patch("api.routes.agent_stream.telephony_registry") as registry,
        patch("api.routes.agent_stream.db_client") as db_client,
        patch("api.routes.agent_stream.call_concurrency") as mock_concurrency,
    ):
        registry.get_optional.return_value = SimpleNamespace(
            provider_cls=lambda _config: SimpleNamespace()
        )
        db_client.get_workflow_by_uuid_unscoped = AsyncMock(return_value=_workflow())
        db_client.get_agent_stream_secret = AsyncMock(
            return_value=_secret_row(secret)
        )
        mock_concurrency.acquire_org_slot = AsyncMock()

        await agent_stream_websocket(websocket, "cloudonix", WORKFLOW_UUID)

    websocket.close.assert_awaited_once_with(
        code=1008, reason="Invalid or missing stream token"
    )
    mock_concurrency.acquire_org_slot.assert_not_awaited()


@pytest.mark.asyncio
async def test_agent_stream_passes_actor_user_to_quota_check():
    """The workflow owner is the actor, so membership checks actually run."""
    from api.routes.agent_stream import agent_stream_websocket

    secret = generate_stream_secret()
    websocket = _FakeWebSocket(_signed_query(secret, custom="value"))
    owner = SimpleNamespace(id=22)
    workflow_run = SimpleNamespace(id=44)
    provider = SimpleNamespace(handle_external_websocket=AsyncMock())
    spec = SimpleNamespace(provider_cls=lambda _config: provider)

    with (
        patch("api.routes.agent_stream.telephony_registry") as registry,
        patch("api.routes.agent_stream.db_client") as db_client,
        patch("api.routes.agent_stream.call_concurrency") as mock_concurrency,
        patch(
            "api.routes.agent_stream.authorize_workflow_run_start",
            new=AsyncMock(
                return_value=SimpleNamespace(has_quota=True, error_message=None)
            ),
        ) as authorize,
    ):
        registry.get_optional.return_value = spec
        db_client.get_workflow_by_uuid_unscoped = AsyncMock(return_value=_workflow())
        db_client.get_agent_stream_secret = AsyncMock(
            return_value=_secret_row(secret)
        )
        db_client.get_user_by_id = AsyncMock(return_value=owner)
        db_client.create_workflow_run = AsyncMock(return_value=workflow_run)
        db_client.update_workflow_run = AsyncMock()
        mock_concurrency.acquire_org_slot = AsyncMock(return_value=object())
        mock_concurrency.bind_workflow_run = AsyncMock()
        mock_concurrency.unregister_active_call = AsyncMock()

        await agent_stream_websocket(websocket, "cloudonix", WORKFLOW_UUID)

    assert authorize.await_args.kwargs["actor_user"] is owner
    # The signing token is ours and must not leak into provider metadata.
    _, provider_kwargs = provider.handle_external_websocket.await_args
    assert provider_kwargs["params"] == {"custom": "value"}
    assert "token" not in provider_kwargs["params"]
    websocket.close.assert_not_awaited()


@pytest.mark.asyncio
async def test_agent_stream_uses_provider_path_param_not_query_param():
    from api.routes.agent_stream import agent_stream_websocket

    secret = generate_stream_secret()
    websocket = _FakeWebSocket(
        _signed_query(secret, provider="twilio", custom="value")
    )
    workflow = _workflow()
    workflow_run = SimpleNamespace(id=44)
    provider = SimpleNamespace(handle_external_websocket=AsyncMock())
    spec = SimpleNamespace(provider_cls=lambda _config: provider)

    with (
        patch("api.routes.agent_stream.telephony_registry") as registry,
        patch("api.routes.agent_stream.db_client") as db_client,
        patch("api.routes.agent_stream.call_concurrency") as mock_concurrency,
        patch(
            "api.routes.agent_stream.authorize_workflow_run_start",
            new=AsyncMock(
                return_value=SimpleNamespace(has_quota=True, error_message=None)
            ),
        ),
    ):
        slot = object()
        mock_concurrency.acquire_org_slot = AsyncMock(return_value=slot)
        mock_concurrency.bind_workflow_run = AsyncMock()
        mock_concurrency.release_slot = AsyncMock()
        mock_concurrency.release_workflow_run_slot = AsyncMock()
        mock_concurrency.unregister_active_call = AsyncMock()

        registry.get_optional.return_value = spec
        db_client.get_workflow_by_uuid_unscoped = AsyncMock(return_value=workflow)
        db_client.get_agent_stream_secret = AsyncMock(
            return_value=_secret_row(secret)
        )
        db_client.get_user_by_id = AsyncMock(return_value=SimpleNamespace(id=22))
        db_client.create_workflow_run = AsyncMock(return_value=workflow_run)
        db_client.update_workflow_run = AsyncMock()

        await agent_stream_websocket(websocket, "cloudonix", WORKFLOW_UUID)

    registry.get_optional.assert_called_once_with("cloudonix")
    db_client.create_workflow_run.assert_awaited_once()
    mock_concurrency.acquire_org_slot.assert_awaited_once_with(
        workflow.organization_id,
        source="agent_stream:cloudonix",
        timeout=0,
    )
    mock_concurrency.bind_workflow_run.assert_awaited_once_with(slot, workflow_run.id)
    mock_concurrency.unregister_active_call.assert_awaited_once_with(workflow_run.id)
    create_args = db_client.create_workflow_run.await_args.args
    create_kwargs = db_client.create_workflow_run.await_args.kwargs
    assert create_args[2] == "cloudonix"
    assert create_kwargs["organization_id"] == workflow.organization_id
    assert create_kwargs["initial_context"] == {
        "provider": "cloudonix",
        "direction": "inbound",
    }
    assert create_kwargs["definition_id"] == 55
    provider.handle_external_websocket.assert_awaited_once()
    _, provider_kwargs = provider.handle_external_websocket.await_args
    assert provider_kwargs["params"] == {"custom": "value"}
    websocket.close.assert_not_awaited()


@pytest.mark.asyncio
async def test_agent_stream_marks_run_failed_when_quota_exceeded():
    from api.routes.agent_stream import agent_stream_websocket

    secret = generate_stream_secret()
    websocket = _FakeWebSocket(_signed_query(secret))
    workflow = _workflow()
    workflow_run = SimpleNamespace(id=44)
    spec = SimpleNamespace(provider_cls=lambda _config: object())
    mark_failed_mock = AsyncMock()

    with (
        patch("api.routes.agent_stream.telephony_registry") as registry,
        patch("api.routes.agent_stream.db_client") as db_client,
        patch("api.routes.agent_stream.call_concurrency") as mock_concurrency,
        patch(
            "api.routes.agent_stream.authorize_workflow_run_start",
            new=AsyncMock(
                return_value=SimpleNamespace(
                    has_quota=False, error_message="Quota exceeded"
                )
            ),
        ),
        patch(
            "api.routes.agent_stream.mark_workflow_run_failed",
            new=mark_failed_mock,
        ),
    ):
        registry.get_optional.return_value = spec
        db_client.get_workflow_by_uuid_unscoped = AsyncMock(return_value=workflow)
        db_client.get_agent_stream_secret = AsyncMock(
            return_value=_secret_row(secret)
        )
        db_client.get_user_by_id = AsyncMock(return_value=SimpleNamespace(id=22))
        db_client.create_workflow_run = AsyncMock(return_value=workflow_run)
        db_client.update_workflow_run = AsyncMock()
        mock_concurrency.acquire_org_slot = AsyncMock(return_value=object())
        mock_concurrency.bind_workflow_run = AsyncMock()
        mock_concurrency.release_workflow_run_slot = AsyncMock()

        await agent_stream_websocket(websocket, "cloudonix", WORKFLOW_UUID)

    mark_failed_mock.assert_awaited_once_with(workflow_run.id, "Quota exceeded")
    mock_concurrency.release_workflow_run_slot.assert_awaited_once_with(workflow_run.id)
    websocket.close.assert_awaited_once_with(code=1008, reason="Quota exceeded")
    db_client.update_workflow_run.assert_not_awaited()


@pytest.mark.asyncio
async def test_agent_stream_rejects_when_concurrency_limit_reached():
    from api.routes.agent_stream import agent_stream_websocket

    secret = generate_stream_secret()
    websocket = _FakeWebSocket(_signed_query(secret))
    workflow = _workflow()
    spec = SimpleNamespace(provider_cls=lambda _config: object())

    with (
        patch("api.routes.agent_stream.telephony_registry") as registry,
        patch("api.routes.agent_stream.db_client") as db_client,
        patch("api.routes.agent_stream.call_concurrency") as mock_concurrency,
    ):
        registry.get_optional.return_value = spec
        db_client.get_workflow_by_uuid_unscoped = AsyncMock(return_value=workflow)
        db_client.get_agent_stream_secret = AsyncMock(
            return_value=_secret_row(secret)
        )
        db_client.get_user_by_id = AsyncMock(return_value=SimpleNamespace(id=22))
        db_client.create_workflow_run = AsyncMock()
        mock_concurrency.acquire_org_slot = AsyncMock(
            side_effect=CallConcurrencyLimitError(
                organization_id=workflow.organization_id,
                source="agent_stream:cloudonix",
                wait_time=0,
                max_concurrent=1,
            )
        )

        await agent_stream_websocket(websocket, "cloudonix", WORKFLOW_UUID)

    websocket.close.assert_awaited_once_with(
        code=1008,
        reason="Concurrent call limit reached",
    )
    db_client.create_workflow_run.assert_not_awaited()
