"""add platform provider connections, staff roles and org provisioning

Three new tables, no changes to upstream tables
(REBRAND-AND-UPSTREAM-STRATEGY.md §11.4):

* ``platform_provider_connections`` — provider accounts owned by the platform
  operator, not by an organization. ``provider_connections`` is
  ``organization_id NOT NULL`` and every lookup filters by org, so a
  platform-owned connection cannot live there.
* ``staff_members`` — the platform staff role axis (RBAC-1): superadmin /
  support / billing / analyst. A separate table rather than a ``staff_role``
  column on ``users``, which upstream owns and extends regularly.
* ``organization_provisioning`` — whether an organization has been provisioned.
  A missing row means *pending*, so this migration backfills nothing and every
  existing organization keeps working exactly as it does today.

Revision ID: c7f4a2d18e93
Revises: 891c09d6e31b
Create Date: 2026-11-27 00:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c7f4a2d18e93"
down_revision: Union[str, Sequence[str], None] = "891c09d6e31b"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# Lightweight table proxy for the backfill. Declared here rather than imported
# from api.db.models so the migration keeps working after the model is renamed
# or removed — a migration must describe the schema at the moment it ran.
OrganizationProvisioningModelProxy = sa.table(
    "organization_provisioning",
    sa.column("organization_id", sa.Integer),
    sa.column("status", sa.String(length=16)),
    sa.column("detail", sa.Text),
    sa.column("created_at", sa.DateTime(timezone=True)),
    sa.column("updated_at", sa.DateTime(timezone=True)),
)


def upgrade() -> None:
    op.create_table(
        "platform_provider_connections",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("uuid", sa.String(length=36), nullable=False),
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("provider", sa.String(length=64), nullable=False),
        sa.Column("credentials", sa.JSON(), nullable=False),
        sa.Column("connection_settings", sa.JSON(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("uuid"),
    )
    op.create_index(
        op.f("ix_platform_provider_connections_id"),
        "platform_provider_connections",
        ["id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_platform_provider_connections_provider"),
        "platform_provider_connections",
        ["provider"],
        unique=False,
    )

    op.create_table(
        "staff_members",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("staff_role", sa.String(length=16), server_default="analyst",
                  nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id"),
    )
    op.create_index(
        op.f("ix_staff_members_id"), "staff_members", ["id"], unique=False
    )
    op.create_index(
        op.f("ix_staff_members_user_id"),
        "staff_members",
        ["user_id"],
        unique=True,
    )

    op.create_table(
        "organization_provisioning",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("organization_id", sa.Integer(), nullable=False),
        sa.Column("status", sa.String(length=16), server_default="pending",
                  nullable=False),
        sa.Column("detail", sa.Text(), nullable=True),
        sa.Column("provisioned_by", sa.Integer(), nullable=True),
        sa.Column("provisioned_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["organization_id"], ["organizations.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["provisioned_by"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("organization_id"),
    )
    op.create_index(
        op.f("ix_organization_provisioning_id"),
        "organization_provisioning",
        ["id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_organization_provisioning_organization_id"),
        "organization_provisioning",
        ["organization_id"],
        unique=True,
    )

    # Backfill every organization that already exists as provisioned.
    #
    # The gate this table feeds ("no run until provisioned") is new, so an org
    # created before it landed already has working connectivity and must keep
    # it — the same reasoning as the legacy-member fallback in
    # OrganizationMemberClient. Only organizations created *after* this
    # migration start out pending, which is exactly the self-serve signup case
    # the gate exists for.
    orgs = sa.table(
        "organizations",
        sa.column("id", sa.Integer),
        sa.column("created_at", sa.DateTime(timezone=True)),
    )
    now = sa.func.now()
    op.execute(
        sa.insert(OrganizationProvisioningModelProxy)
        .from_select(
            ["organization_id", "status", "detail", "created_at", "updated_at"],
            sa.select(
                orgs.c.id,
                sa.literal("provisioned"),
                sa.literal("Backfilled: organization predates provisioning"),
                now,
                now,
            ),
        )
    )


def downgrade() -> None:
    op.drop_index(
        op.f("ix_organization_provisioning_organization_id"),
        table_name="organization_provisioning",
    )
    op.drop_index(
        op.f("ix_organization_provisioning_id"),
        table_name="organization_provisioning",
    )
    op.drop_table("organization_provisioning")

    op.drop_index(op.f("ix_staff_members_user_id"), table_name="staff_members")
    op.drop_index(op.f("ix_staff_members_id"), table_name="staff_members")
    op.drop_table("staff_members")

    op.drop_index(
        op.f("ix_platform_provider_connections_provider"),
        table_name="platform_provider_connections",
    )
    op.drop_index(
        op.f("ix_platform_provider_connections_id"),
        table_name="platform_provider_connections",
    )
    op.drop_table("platform_provider_connections")