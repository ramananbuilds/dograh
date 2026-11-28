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
from api.db.models import OrganizationModel, OrganizationProvisioningModel
from api.db.organization_provisioning_client import (
    STATUS_FAILED,
    STATUS_PROVISIONED,
)
from api.services.configuration.model_connections import (
    dograh_model_configuration_spec,
)
from api.services.configuration.platform_connections import (
    PlatformConnectionNotFound,
    available_platform_providers,
    resolve_platform_connection,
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
    except Exception:
        logger.opt(exception=True).warning(
            "Failed to read provisioning state for organization {}; allowing the "
            "run to reach the remaining quota checks",
            organization_id,
        )
        return True


async def provisioning_status(organization_id: int) -> dict[str, Any]:
    """Provisioning state of one organization, for the admin UI."""
    status = await db_client.get_provisioning_status(organization_id)
    row = await db_client.get_organization_provisioning(organization_id)
    return {
        "organization_id": organization_id,
        "status": status,
        "detail": row.detail if row else None,
        "provisioned_at": (
            row.provisioned_at.isoformat()
            if row and row.provisioned_at
            else None
        ),
        "available_providers": await available_platform_providers(),
    }


async def provision_organization(
    organization_id: int,
    *,
    provisioned_by: int | None = None,
    provider: str | None = None,
    force: bool = False,
) -> dict[str, Any]:
    """Provision one organization. Idempotent unless ``force``.

    ``provider`` selects which platform connection to materialise; when omitted
    the lowest-id active platform connection wins, which makes the platform
    operator's first-created connection the default without a settings surface.
    """
    existing = await db_client.get_provisioning_status(organization_id)
    if existing == STATUS_PROVISIONED and not force:
        return await provisioning_status(organization_id)

    providers = await available_platform_providers()
    if not providers:
        await db_client.record_provisioning_failed(
            organization_id,
            detail=(
                "The platform has no active provider connection. Add one under "
                "Platform providers, then retry."
            ),
        )
        raise ProvisioningError(
            "No active platform provider connection is configured."
        )

    chosen = provider or providers[0]
    if chosen not in providers:
        await db_client.record_provisioning_failed(
            organization_id,
            detail=f"Platform has no active connection for provider {chosen!r}.",
        )
        raise ProvisioningError(
            f"Platform has no active connection for provider {chosen!r}."
        )

    try:
        source = await resolve_platform_connection(chosen)
    except PlatformConnectionNotFound:
        # Lost the race with a concurrent delete; surface it as a retryable
        # provisioning failure rather than a 500.
        await db_client.record_provisioning_failed(
            organization_id,
            detail=f"Platform connection for {chosen!r} disappeared mid-provision.",
        )
        raise ProvisioningError(
            "Platform connection disappeared; retry provisioning."
        ) from None

    credentials = dict(source.credentials or {})
    if not credentials:
        await db_client.record_provisioning_failed(
            organization_id,
            detail=(
                f"Platform connection {source.name!r} has no credentials. "
                "Edit it under Platform providers, then retry."
            ),
        )
        raise ProvisioningError(
            f"Platform connection {source.name!r} has no credentials."
        )

    try:
        await db_client.bootstrap_default_model_configuration(
            organization_id,
            connection_name=source.name,
            provider=source.provider,
            credentials=credentials,
            configuration_name=DEFAULT_CONFIGURATION_NAME,
            configuration_for=dograh_model_configuration_spec,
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

    detail = f"Provider {source.provider} via {source.name}"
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


__all__ = [
    "DEFAULT_CONFIGURATION_NAME",
    "ProvisioningError",
    "STATUS_FAILED",
    "list_pending_provisioning",
    "provision_organization",
    "provisioning_status",
]