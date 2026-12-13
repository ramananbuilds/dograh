"""One-click organization provisioning (client portal, Phase 2).

A self-serve org is inert: it can sign in, browse the catalog and build agents,
but no billable path runs until an operator provisions it. Provisioning is what
turns a fresh org into a paying one, and it is deliberately a single explicit
operator action rather than something that happens on first request — the
platform's provider accounts are the scarce resource, and a signup endpoint that
silently handed them out would be an abuse vector.

What provisioning does, in order:

1. Materialise the platform's provider connection into the org (a normal
   org-scoped ``provider_connections`` row — see
   ``api/services/configuration/platform_connections.py`` for why it is copied
   rather than referenced).
2. Point the org's default model configuration at it.
3. Run the existing managed-services bootstrap for SIP connectivity.
4. Record ``provisioned`` (or ``failed`` with the reason).

Every step is idempotent: re-provisioning an already-provisioned org is a
no-op that returns the existing state, so a retried click cannot double-create
connections.
"""

from typing import Any

from loguru import logger
from sqlalchemy import select

from api.db import db_client
from api.db.model_connection_client import ModelCatalogConflict
from api.db.models import (
    OrganizationMemberModel,
    OrganizationModel,
    OrganizationProvisioningModel,
    ProviderConnectionModel,
    UserModel,
)
from api.db.organization_provisioning_client import (
    STATUS_FAILED,
    STATUS_PROVISIONED,
)
from api.services.configuration.defaults import DEFAULT_SERVICE_PROVIDERS
from api.services.configuration.model_connections import (
    connection_provider,
    validate_provider_connection_credentials,
)
from api.services.configuration.platform_connections import (
    AGENT_BUILDER_PROVIDER,
    PROVISIONED_CONNECTION_NAME,
    available_platform_connections,
    available_platform_providers,
    materialize_or_reuse_org_connection,
)
from api.services.configuration.registry import (
    ServiceType,
    get_service_configuration,
)
from api.services.organization_bootstrap import ensure_organization_bootstrapped

DEFAULT_CONFIGURATION_NAME = "Platform default"


class ProvisioningError(RuntimeError):
    """Provisioning could not complete; the message is operator-facing."""

    def __init__(self, message: str, *, status_code: int = 409):
        super().__init__(message)
        self.status_code = status_code


async def is_organization_provisioned(organization_id: int) -> bool:
    """Whether ``organization_id`` may run billable work.

    Read on the hot path (every run authorization), so it is a single indexed
    lookup and never raises: a database hiccup must not be reported to the user
    as "not provisioned", which would be a lie and would block a paying
    customer. On failure it returns ``True`` and lets the rest of the quota
    gate — which does fail closed — make the decision.

    **Only an explicit provisioning record can deny.** An organisation with no
    row at all predates the client portal (or is a plain self-hosted install
    that will never be provisioned), and treating "no row" as "pending" would
    block every existing deployment the moment this shipped. So the gate is
    opt-in: no record means allowed, ``pending``/``failed`` means blocked, and
    only ``provisioned`` is an explicit yes.
    """
    try:
        return await db_client.is_provisioning_gated(organization_id)
    except Exception:  # noqa: BLE001 - fails open onto remaining quota checks
        logger.opt(exception=True).warning(
            "Failed to read provisioning state for organization {}; allowing the "
            "run to reach the remaining quota checks",
            organization_id,
        )
        return True


def _is_backfilled_row(row: OrganizationProvisioningModel | None) -> bool:
    if row is None:
        return False
    raw_detail = getattr(row, "detail", None)
    detail = raw_detail.strip() if isinstance(raw_detail, str) else ""
    return getattr(row, "provisioned_by", None) is None and detail.startswith(
        "Backfilled:"
    )


def _serialize_org_provider(row: ProviderConnectionModel) -> dict[str, Any]:
    return {
        "uuid": str(row.uuid),
        "name": row.name,
        "provider": connection_provider(row.provider),
        "is_active": bool(row.is_active),
    }


async def _org_configured_providers(organization_id: int) -> list[dict[str, Any]]:
    """Redacted list of provider connections configured inside ``organization_id``."""
    connections = await db_client.list_provider_connections(
        organization_id, active_only=False
    )
    return [_serialize_org_provider(row) for row in connections]


async def provisioning_status(organization_id: int) -> dict[str, Any]:
    """Provisioning state of one organization, for the admin UI."""
    status = await db_client.get_provisioning_status(organization_id)
    row = await db_client.get_organization_provisioning(organization_id)
    return {
        "organization_id": organization_id,
        "status": status,
        "detail": row.detail if row else None,
        "provisioned_at": (
            row.provisioned_at.isoformat() if row and row.provisioned_at else None
        ),
        "is_backfilled": _is_backfilled_row(row),
        "configured_providers": await _org_configured_providers(organization_id),
        "available_providers": await available_platform_providers(),
    }


def _provider_role_count(provider: str) -> int:
    return sum(
        1
        for role_name in ("llm", "stt", "tts", "embeddings")
        if get_service_configuration(ServiceType[role_name.upper()], provider)
        is not None
    )


def _build_multi_provider_spec(
    materialized: list[tuple[str, str]],
    *,
    preferred_uuid: str | None = None,
) -> dict[str, Any]:
    """Build a pipeline spec assigning each service role to a supporting provider.

    ``materialized`` is a list of ``(provider, connection_uuid)`` pairs. For each
    role (``llm``, ``stt``, ``tts``, ``embeddings``), prefers:
    1. ``preferred_uuid`` when supplied and its provider supports ``role``;
    2. ``DEFAULT_SERVICE_PROVIDERS[role]`` if provisioned;
    3. the most specialised supporting provider (fewest supported roles, so e.g.
       ``deepgram`` wins STT and ``cartesia`` wins TTS over multi-role ``openai``);
    4. the primary connection if no provisioned provider covers that role.
    """
    primary_uuid = preferred_uuid or materialized[0][1]
    by_provider = dict(materialized)
    preferred_provider = next(
        (provider for provider, uuid in materialized if uuid == preferred_uuid),
        None,
    )
    spec: dict[str, Any] = {"version": 3, "mode": "pipeline"}
    for role in ("llm", "stt", "tts", "embeddings"):
        service_type = ServiceType[role.upper()]
        default_provider = DEFAULT_SERVICE_PROVIDERS.get(role)
        default_id = (
            default_provider.value
            if hasattr(default_provider, "value")
            else str(default_provider)
        )
        if (
            preferred_uuid is not None
            and preferred_provider is not None
            and get_service_configuration(service_type, preferred_provider) is not None
        ):
            chosen_uuid = preferred_uuid
        elif default_id in by_provider and (
            get_service_configuration(service_type, default_id) is not None
        ):
            chosen_uuid = by_provider[default_id]
        else:
            candidates = [
                (provider, uuid)
                for provider, uuid in materialized
                if get_service_configuration(service_type, provider) is not None
            ]
            if candidates:
                candidates.sort(key=lambda item: _provider_role_count(item[0]))
                chosen_uuid = candidates[0][1]
            else:
                chosen_uuid = primary_uuid
        spec[role] = {"provider_connection_uuid": str(chosen_uuid), "settings": {}}
    return spec


async def _upsert_default_configuration(
    organization_id: int, spec: dict[str, Any]
) -> None:
    existing = await db_client.list_named_model_configurations(
        organization_id, active_only=False
    )
    match = next(
        (row for row in existing if row.name == DEFAULT_CONFIGURATION_NAME),
        None,
    )
    if match is None:
        created = await db_client.create_named_model_configuration(
            organization_id,
            name=DEFAULT_CONFIGURATION_NAME,
            configuration=spec,
        )
        config_uuid = created.uuid
    else:
        if getattr(match, "archived_at", None) is not None:
            await db_client.restore_named_model_configuration(
                organization_id, match.uuid
            )
        await db_client.update_named_model_configuration(
            organization_id,
            match.uuid,
            changes={"configuration": spec},
        )
        config_uuid = match.uuid
    await db_client.set_default_named_model_configuration(organization_id, config_uuid)


async def provision_organization(
    organization_id: int,
    *,
    provisioned_by: int | None = None,
    provider: str | None = None,
    connection_uuids: list[str] | None = None,
    sync_exact: bool = False,
    force: bool = False,
) -> dict[str, Any]:
    """Provision one organization. Idempotent unless ``force``.

    When ``connection_uuids`` is supplied, only those active platform
    connections are materialized and wired into the org's default model
    configuration. Otherwise, when ``provider`` is supplied, only that provider
    is used; when omitted, every active platform connection with credentials is
    materialized and mapped by capability (``llm``, ``stt``, ``tts``,
    ``embeddings``).
    """
    existing = await db_client.get_provisioning_status(organization_id)
    if existing == STATUS_PROVISIONED and not force:
        return await provisioning_status(organization_id)
    if force:
        existing_row = await db_client.get_organization_provisioning(organization_id)
        if _is_backfilled_row(existing_row):
            raise ProvisioningError(
                "Backfilled operator workspace cannot be re-provisioned as a client organization.",
                status_code=409,
            )

    active_connections = [
        row
        for row in await db_client.list_platform_provider_connections(active_only=True)
        if row.provider != AGENT_BUILDER_PROVIDER
    ]
    if not active_connections:
        await db_client.record_provisioning_failed(
            organization_id,
            detail=(
                "The platform has no active provider connection. Add one under "
                "Platform providers, then retry."
            ),
        )
        raise ProvisioningError("No active platform provider connection is configured.")

    if connection_uuids:
        requested = [str(uid) for uid in dict.fromkeys(connection_uuids)]
        by_uuid = {str(row.uuid): row for row in active_connections}
        missing = [uid for uid in requested if uid not in by_uuid]
        if missing:
            raise ProvisioningError(
                f"Selected platform provider connection(s) not found or inactive: {', '.join(missing)}.",
                status_code=409,
            )
        sources = [by_uuid[uid] for uid in requested]
    elif provider is not None:
        sources = [row for row in active_connections if row.provider == provider]
        if not sources:
            await db_client.record_provisioning_failed(
                organization_id,
                detail=f"Platform has no active connection for provider {provider!r}.",
            )
            raise ProvisioningError(
                f"Platform has no active connection for provider {provider!r}."
            )
        sources = [sources[0]]
    else:
        # One connection per distinct provider (lowest id wins), matching
        # resolve_platform_connection's ordering.
        seen_providers: set[str] = set()
        sources = []
        for row in active_connections:
            if row.provider in seen_providers:
                continue
            seen_providers.add(row.provider)
            sources.append(row)

    valid_sources = [row for row in sources if dict(row.credentials or {})]
    if not valid_sources:
        first = sources[0]
        await db_client.record_provisioning_failed(
            organization_id,
            detail=(
                f"Platform connection {first.name!r} has no credentials. "
                "Edit it under Platform providers, then retry."
            ),
        )
        raise ProvisioningError(
            f"Platform connection {first.name!r} has no credentials."
        )

    try:
        materialized: list[tuple[str, str]] = []
        for source in valid_sources:
            conn_uuid = await materialize_or_reuse_org_connection(
                organization_id, source, force=force
            )
            materialized.append((source.provider, conn_uuid))
        all_active = await db_client.list_provider_connections(
            organization_id, active_only=True
        )
        seen_uuids = {uuid for _, uuid in materialized}
        platform_signatures = {
            (connection_provider(row.provider), row.name) for row in active_connections
        }
        to_archive: list[ProviderConnectionModel] = []
        if sync_exact and connection_uuids:
            for conn in all_active:
                if str(conn.uuid) in seen_uuids:
                    continue
                sig = (connection_provider(conn.provider), conn.name)
                if (
                    sig in platform_signatures
                    or conn.name == PROVISIONED_CONNECTION_NAME
                ):
                    to_archive.append(conn)
        archive_uuids = {str(conn.uuid) for conn in to_archive}
        active_pairs = [
            (connection_provider(conn.provider), str(conn.uuid))
            for conn in all_active
            if str(conn.uuid) not in archive_uuids
        ]
        # Prefer the explicitly provisioned connections first when building the default spec,
        # while retaining any custom org connections already present on the workspace.
        combined_pairs = materialized + [
            pair for pair in active_pairs if pair[1] not in seen_uuids
        ]
        spec = _build_multi_provider_spec(
            combined_pairs,
            preferred_uuid=materialized[0][1] if connection_uuids or provider else None,
        )
        await _upsert_default_configuration(organization_id, spec)
        for conn in to_archive:
            try:
                await db_client.archive_provider_connection(
                    organization_id, str(conn.uuid)
                )
            except ModelCatalogConflict:
                logger.warning(
                    "Kept connection {} on org {} because it is still referenced",
                    conn.uuid,
                    organization_id,
                )
    except Exception as exc:  # noqa: BLE001 - reported to the operator
        logger.opt(exception=True).warning(
            "Failed to write default model configuration for org {}",
            organization_id,
        )
        await db_client.record_provisioning_failed(
            organization_id, detail=f"Model configuration failed: {exc}"
        )
        raise ProvisioningError(
            f"Could not write the organization's model configuration: {exc}"
        ) from None

    # SIP connectivity is best effort inside the bootstrap and never raises; a
    # telephony outage must not leave the org unable to run.
    sip_ok = await ensure_organization_bootstrapped(
        organization_id,
        created_by=str(provisioned_by) if provisioned_by is not None else "platform",
    )

    # The wallet is created with the signup grant, once, at provisioning time.
    # Idempotent: a re-provision returns the existing wallet untouched, so a
    # forced retry cannot grant twice.
    from api.services.billing.wallet import ensure_wallet

    await ensure_wallet(organization_id)

    summary_parts = [f"{src.provider} ({src.name})" for src in valid_sources]
    detail = f"Providers: {', '.join(summary_parts)}"
    if not sip_ok:
        detail = f"{detail}; managed SIP connectivity is still pending"

    await db_client.record_provisioned(
        organization_id,
        detail=detail,
        provisioned_by=provisioned_by,
    )
    return await provisioning_status(organization_id)


async def list_pending_provisioning() -> list[dict[str, Any]]:
    """Organizations awaiting provisioning, newest first.

    An organization with no ``organization_provisioning`` row is pending (see
    the client docstring), so the pending list is "every org minus the
    provisioned ones" — which is exactly what an operator needs to see after a
    self-serve signup.
    """
    async with db_client.async_session() as session:
        provisioned = set(
            (
                await session.execute(
                    select(OrganizationProvisioningModel.organization_id).where(
                        OrganizationProvisioningModel.status == STATUS_PROVISIONED
                    )
                )
            )
            .scalars()
            .all()
        )
        orgs = (
            (
                await session.execute(
                    select(OrganizationModel).order_by(OrganizationModel.id)
                )
            )
            .scalars()
            .all()
        )

    rows: list[dict[str, Any]] = []
    for org in orgs:
        if org.id in provisioned:
            continue
        rows.append(
            {
                "organization_id": org.id,
                "provider_id": org.provider_id,
                "created_at": org.created_at.isoformat() if org.created_at else None,
                "status": "pending",
            }
        )
    rows.reverse()
    return rows


async def _resolve_org_owner_emails_in_session(
    session, organization_ids: set[int] | None = None
) -> dict[int, str]:
    member_stmt = (
        select(
            OrganizationMemberModel.organization_id,
            OrganizationMemberModel.role,
            UserModel.email,
        )
        .join(UserModel, UserModel.id == OrganizationMemberModel.user_id)
        .order_by(OrganizationMemberModel.id)
    )
    selected_stmt = (
        select(UserModel.selected_organization_id, UserModel.email)
        .where(
            UserModel.selected_organization_id.is_not(None),
            UserModel.email.is_not(None),
        )
        .order_by(UserModel.id)
    )
    if organization_ids is not None:
        if not organization_ids:
            return {}
        member_stmt = member_stmt.where(
            OrganizationMemberModel.organization_id.in_(organization_ids)
        )
        selected_stmt = selected_stmt.where(
            UserModel.selected_organization_id.in_(organization_ids)
        )

    member_rows = (await session.execute(member_stmt)).all()
    selected_users = (await session.execute(selected_stmt)).all()

    email_by_org: dict[int, str] = {}
    for org_id, role, email in member_rows:
        if not email:
            continue
        if org_id not in email_by_org or role == "owner":
            email_by_org[org_id] = email
    for org_id, email in selected_users:
        if org_id is not None and org_id not in email_by_org and email:
            email_by_org[org_id] = email
    return email_by_org


async def resolve_org_owner_emails(
    organization_ids: set[int] | None = None,
) -> dict[int, str]:
    """Return a best-effort org_id -> owner/member email map."""
    async with db_client.async_session() as session:
        return await _resolve_org_owner_emails_in_session(session, organization_ids)


async def list_provisioning_overview() -> dict[str, Any]:
    """All organizations (pending, failed, and provisioned) plus active platform providers."""
    available = await available_platform_providers()
    connections_list = await available_platform_connections()
    async with db_client.async_session() as session:
        orgs = (
            (
                await session.execute(
                    select(OrganizationModel).order_by(OrganizationModel.id.desc())
                )
            )
            .scalars()
            .all()
        )
        states = (
            (await session.execute(select(OrganizationProvisioningModel)))
            .scalars()
            .all()
        )
        connections = (
            (
                await session.execute(
                    select(ProviderConnectionModel).order_by(
                        ProviderConnectionModel.created_at,
                        ProviderConnectionModel.id,
                    )
                )
            )
            .scalars()
            .all()
        )
        email_by_org = await _resolve_org_owner_emails_in_session(session)

    state_by_org = {state.organization_id: state for state in states}
    connections_by_org: dict[int, list[dict[str, Any]]] = {}
    for conn in connections:
        connections_by_org.setdefault(conn.organization_id, []).append(
            _serialize_org_provider(conn)
        )

    items: list[dict[str, Any]] = []
    for org in orgs:
        state = state_by_org.get(org.id)
        items.append(
            {
                "organization_id": org.id,
                "provider_id": org.provider_id,
                "owner_email": email_by_org.get(org.id),
                "created_at": org.created_at.isoformat() if org.created_at else None,
                "status": state.status if state is not None else "pending",
                "detail": state.detail if state is not None else None,
                "provisioned_at": (
                    state.provisioned_at.isoformat()
                    if state and state.provisioned_at
                    else None
                ),
                "is_backfilled": _is_backfilled_row(state),
                "configured_providers": connections_by_org.get(org.id, []),
                "available_providers": available,
            }
        )
    return {
        "available_providers": available,
        "available_connections": connections_list,
        "organizations": items,
    }


async def configure_org_provider_connection(
    organization_id: int,
    *,
    name: str,
    provider: str,
    credentials: dict[str, Any],
    connection_settings: dict[str, Any],
    provisioned_by: int | None = None,
    created_by: str | None = None,
) -> dict[str, Any]:
    """Create a dedicated provider connection on one organization and provision it."""
    existing_row = await db_client.get_organization_provisioning(organization_id)
    if _is_backfilled_row(existing_row):
        raise ProvisioningError(
            "Backfilled operator workspace should be managed under Providers directly.",
            status_code=409,
        )

    normalized_provider = connection_provider(provider)
    await validate_provider_connection_credentials(
        normalized_provider,
        credentials,
        connection_settings,
        organization_id=organization_id,
        created_by=created_by,
    )
    created = await db_client.create_provider_connection(
        organization_id,
        name=name,
        provider=normalized_provider,
        credentials=credentials,
        connection_settings=connection_settings,
    )
    all_active = await db_client.list_provider_connections(
        organization_id, active_only=True
    )
    pairs = [(connection_provider(row.provider), str(row.uuid)) for row in all_active]
    spec = _build_multi_provider_spec(pairs, preferred_uuid=str(created.uuid))
    await _upsert_default_configuration(organization_id, spec)

    sip_ok = await ensure_organization_bootstrapped(
        organization_id,
        created_by=str(provisioned_by) if provisioned_by is not None else "platform",
    )
    from api.services.billing.wallet import ensure_wallet

    await ensure_wallet(organization_id)

    summary_parts = [
        f"{p} ({n})"
        for p, n in ((connection_provider(r.provider), r.name) for r in all_active)
    ]
    detail = f"Providers: {', '.join(summary_parts)}"
    if not sip_ok:
        detail = f"{detail}; managed SIP connectivity is still pending"
    await db_client.record_provisioned(
        organization_id,
        detail=detail,
        provisioned_by=provisioned_by,
    )
    return {
        "connection": _serialize_org_provider(created),
        "provisioning": await provisioning_status(organization_id),
    }


async def remove_org_provider_connection(
    organization_id: int,
    connection_uuid: str,
    *,
    updated_by: int | None = None,
) -> dict[str, Any]:
    """Archive one provider connection from an organization and update its default config."""
    existing_row = await db_client.get_organization_provisioning(organization_id)
    if _is_backfilled_row(existing_row):
        raise ProvisioningError(
            "Backfilled operator workspace should be managed under Providers directly.",
            status_code=409,
        )
    all_active = await db_client.list_provider_connections(
        organization_id, active_only=True
    )
    remaining = [row for row in all_active if str(row.uuid) != str(connection_uuid)]
    if len(remaining) == len(all_active):
        raise ProvisioningError(
            "Provider connection not found on this organization.", status_code=404
        )
    if not remaining and existing_row and existing_row.status == STATUS_PROVISIONED:
        raise ProvisioningError(
            "Keep at least one active provider connection in a provisioned organization.",
            status_code=409,
        )

    if remaining:
        pairs = [
            (connection_provider(row.provider), str(row.uuid)) for row in remaining
        ]
        spec = _build_multi_provider_spec(pairs)
        await _upsert_default_configuration(organization_id, spec)

    await db_client.archive_provider_connection(organization_id, connection_uuid)

    if remaining and existing_row and existing_row.status == STATUS_PROVISIONED:
        summary_parts = [
            f"{connection_provider(row.provider)} ({row.name})" for row in remaining
        ]
        await db_client.record_provisioned(
            organization_id,
            detail=f"Providers: {', '.join(summary_parts)}",
            provisioned_by=updated_by,
        )
    return await provisioning_status(organization_id)


__all__ = [
    "DEFAULT_CONFIGURATION_NAME",
    "STATUS_FAILED",
    "ProvisioningError",
    "configure_org_provider_connection",
    "list_pending_provisioning",
    "list_provisioning_overview",
    "provision_organization",
    "provisioning_status",
    "remove_org_provider_connection",
]
