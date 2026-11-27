"""add client portal rbac tables

Two new tables, no changes to upstream tables (REBRAND-AND-UPSTREAM-STRATEGY.md
§11.4):

* ``organization_members`` — role of a user inside one organization. The legacy
  ``organization_users`` association keeps recording membership; this records
  what the member may do. Existing users get no row and resolve to ``admin``
  through the fallback in ``OrganizationMemberClient``, so this migration
  changes no permissions.
* ``agent_stream_secrets`` — per-workflow signing secret for the agent-stream
  WebSocket, which previously trusted the (publicly displayed) workflow UUID.

Revision ID: 891c09d6e31b
Revises: f3a9c21b7e40
Create Date: 2026-11-27 00:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "891c09d6e31b"
down_revision: Union[str, Sequence[str], None] = "f3a9c21b7e40"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "organization_members",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("organization_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column(
            "role", sa.String(length=16), server_default="member", nullable=False
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["organization_id"], ["organizations.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "organization_id", "user_id", name="_organization_member_uc"
        ),
    )
    op.create_index(
        op.f("ix_organization_members_id"),
        "organization_members",
        ["id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_organization_members_organization_id"),
        "organization_members",
        ["organization_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_organization_members_user_id"),
        "organization_members",
        ["user_id"],
        unique=False,
    )

    op.create_table(
        "agent_stream_secrets",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("workflow_id", sa.Integer(), nullable=False),
        sa.Column("secret_hash", sa.String(length=64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["workflow_id"], ["workflows.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        op.f("ix_agent_stream_secrets_id"),
        "agent_stream_secrets",
        ["id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_agent_stream_secrets_workflow_id"),
        "agent_stream_secrets",
        ["workflow_id"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index(
        op.f("ix_agent_stream_secrets_workflow_id"), table_name="agent_stream_secrets"
    )
    op.drop_index(
        op.f("ix_agent_stream_secrets_id"), table_name="agent_stream_secrets"
    )
    op.drop_table("agent_stream_secrets")

    op.drop_index(
        op.f("ix_organization_members_user_id"), table_name="organization_members"
    )
    op.drop_index(
        op.f("ix_organization_members_organization_id"),
        table_name="organization_members",
    )
    op.drop_index(
        op.f("ix_organization_members_id"), table_name="organization_members"
    )
    op.drop_table("organization_members")