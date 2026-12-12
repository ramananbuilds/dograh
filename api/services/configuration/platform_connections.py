"""Platform-owned provider connections (client portal, Phase 2).

Clients never configure providers. The platform operator owns the provider
accounts; a client organization gets connectivity by being *provisioned*,
which materialises an org-scoped ``provider_connections`` row from a platform
one.

Why materialise instead of resolving platform rows inside the call path:

* ``api/services/pipecat/**`` and ``api/services/workflow/**`` are upstream
  territory and must not be forked (REBRAND-AND-UPSTREAM-STRATEGY.md §10,
  §13.4). Every consumer of a connection today resolves it through
  ``organization_id``; teaching all of them about a second owner is exactly the
  fork the strategy forbids.
* Copying at provisioning time means the pipeline is unchanged, and the client
  still cannot see the provider: the copy is an ordinary org row that the
  client UI simply never names.

This module is the only place that reads a platform connection's credentials.
Nothing here returns them to a caller that serialises a response; use
``platform_connection_summary`` for anything that crosses the API boundary.
"""

from typing import Any

from loguru import logger

from api.db import db_client
from api.db.models import PlatformProviderConnectionModel

# Reserved provider key for the platform-wide custom Agent Builder LLM config
# stored in ``platform_provider_connections``. Never offered for org provisioning.
AGENT_BUILDER_PROVIDER = "agent_builder"

# Provider connections are copied into the client org under this name. The
# client UI never shows it (Phase 5/7 own the client surface); it exists so an
# operator looking at the org's model configuration can see where connectivity
# came from.
PROVISIONED_CONNECTION_NAME = "Platform connection"


class PlatformConnectionNotFound(ValueError):
    """No active platform connection for the requested provider."""


def platform_connection_summary(
    row: PlatformProviderConnectionModel,
) -> dict[str, Any]:
    """Redacted, serialisable view of a platform connection.

    Reports *which* credential fields are populated, never their values — the
    same contract ``api/routes/model_connections.py`` uses for org connections.
    """
    credentials = row.credentials or {}
    return {
        "uuid": row.uuid,
        "name": row.name,
        "provider": row.provider,
        "is_active": row.is_active,
        "revision": row.revision,
        "configured_credentials": sorted(
            key for key, value in credentials.items() if value
        ),
        "connection_settings": {
            key: value
            for key, value in (row.connection_settings or {}).items()
            if not _is_secret_setting(key)
        },
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


# Connection settings can carry a base URL with an embedded credential, or a
# proxy URL with userinfo. Both are operator detail a client must not see.
_SECRET_SETTING_MARKERS = ("key", "secret", "token", "password", "credential")


def _is_secret_setting(key: str) -> bool:
    lowered = str(key).lower()
    return any(marker in lowered for marker in _SECRET_SETTING_MARKERS)


async def resolve_platform_connection(provider: str):
    """Active platform connection for ``provider`` — **credentials included**.

    Internal only. Callers must not serialise the result; use
    :func:`platform_connection_summary` for that.
    """
    connections = await db_client.list_platform_provider_connections(
        provider=provider, active_only=True
    )
    if not connections:
        raise PlatformConnectionNotFound(provider)
    return connections[0]


async def platform_connection_credentials(provider: str) -> dict[str, Any]:
    """Credentials of the active platform connection for ``provider``."""
    connection = await resolve_platform_connection(provider)
    return dict(connection.credentials or {})


async def materialize_org_connection(organization_id: int, *, provider: str) -> str:
    """Copy the platform's connection for ``provider`` into ``organization_id``.

    Returns the new org-scoped connection uuid. Raises
    :class:`PlatformConnectionNotFound` when the platform has no active
    connection for that provider — which is the signal the provisioning route
    turns into a 409 with an operator-facing message.
    """
    source = await resolve_platform_connection(provider)
    row = await db_client.create_provider_connection(
        organization_id,
        name=PROVISIONED_CONNECTION_NAME,
        provider=source.provider,
        credentials=dict(source.credentials or {}),
        connection_settings=dict(source.connection_settings or {}),
    )
    return row.uuid


async def resolve_agent_builder_connection() -> PlatformProviderConnectionModel | None:
    """Active platform config for a custom Agent Builder LLM, if any."""
    try:
        rows = await db_client.list_platform_provider_connections(
            provider=AGENT_BUILDER_PROVIDER, active_only=True
        )
    except Exception:  # noqa: BLE001 - falls back cleanly to env/MPS
        logger.opt(exception=True).warning(
            "Could not load platform agent_builder config; falling back to env/MPS"
        )
        return None
    return rows[0] if rows else None


def _client_connection_settings(settings: dict[str, Any] | None) -> dict[str, Any]:
    return {
        key: value
        for key, value in dict(settings or {}).items()
        if key != "source_org_connection_uuid"
    }


async def available_platform_connections() -> list[dict[str, Any]]:
    """Redacted list of active platform connections available for provisioning."""
    rows = await db_client.list_platform_provider_connections(active_only=True)
    return [
        platform_connection_summary(row)
        for row in rows
        if row.provider != AGENT_BUILDER_PROVIDER
    ]


async def available_platform_providers() -> list[str]:
    """Providers the platform can currently provision, sorted, deduplicated."""
    connections = await db_client.list_platform_provider_connections(active_only=True)
    return sorted(
        {row.provider for row in connections if row.provider != AGENT_BUILDER_PROVIDER}
    )


async def materialize_or_reuse_org_connection(
    organization_id: int,
    source: PlatformProviderConnectionModel,
    *,
    force: bool = False,
) -> str:
    """Copy ``source`` into ``organization_id`` idempotently, returning its uuid."""
    existing = await db_client.list_provider_connections(
        organization_id, active_only=False
    )
    match = next(
        (
            row
            for row in existing
            if row.provider == source.provider
            and row.name in {source.name, PROVISIONED_CONNECTION_NAME}
        ),
        None,
    )
    if match is not None:
        if force:
            if getattr(match, "archived_at", None) is not None:
                await db_client.restore_provider_connection(organization_id, match.uuid)
            await db_client.update_provider_connection(
                organization_id,
                match.uuid,
                changes={
                    "name": source.name,
                    "credentials": dict(source.credentials or {}),
                    "connection_settings": _client_connection_settings(
                        source.connection_settings
                    ),
                },
            )
        return match.uuid

    row = await db_client.create_provider_connection(
        organization_id,
        name=source.name,
        provider=source.provider,
        credentials=dict(source.credentials or {}),
        connection_settings=_client_connection_settings(source.connection_settings),
    )
    return row.uuid
