"""add voice catalog and provider pricing

Two new tables, no changes to upstream tables
(REBRAND-AND-UPSTREAM-STRATEGY.md §11.4):

* ``provider_pricing`` — what the platform pays a provider per minute. Operator
  COGS; never client-facing.
* ``voice_catalog_entries`` — the voices a client may choose, at a quality tier.
  The client price is derived (base rate x tier multiplier), never stored.

Neither table is backfilled: upstream discovers voices live from the provider
and has no price book, so an empty catalog is the correct starting state and the
client catalog page simply renders empty until an operator adds entries.

Revision ID: d41e8b7a5c26
Revises: c7f4a2d18e93
Create Date: 2026-11-27 00:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d41e8b7a5c26"
down_revision: Union[str, Sequence[str], None] = "c7f4a2d18e93"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "provider_pricing",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("provider", sa.String(length=64), nullable=False),
        sa.Column(
            "base_rate_per_minute_usd", sa.Float(), nullable=False
        ),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("provider"),
    )
    op.create_index(
        op.f("ix_provider_pricing_id"), "provider_pricing", ["id"], unique=False
    )
    op.create_index(
        op.f("ix_provider_pricing_provider"),
        "provider_pricing",
        ["provider"],
        unique=True,
    )

    op.create_table(
        "voice_catalog_entries",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("uuid", sa.String(length=36), nullable=False),
        sa.Column("provider", sa.String(length=64), nullable=False),
        sa.Column("voice_id", sa.String(length=128), nullable=False),
        sa.Column("name", sa.String(length=128), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("language", sa.String(length=32), nullable=True),
        sa.Column("accent", sa.String(length=64), nullable=True),
        sa.Column("gender", sa.String(length=32), nullable=True),
        sa.Column("age", sa.String(length=32), nullable=True),
        sa.Column("use_cases", sa.JSON(), nullable=False),
        sa.Column(
            "tier", sa.String(length=16), server_default="standard", nullable=False
        ),
        sa.Column("preview_url", sa.Text(), nullable=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("uuid"),
        sa.UniqueConstraint(
            "provider", "voice_id", name="_voice_catalog_entry_uc"
        ),
    )
    op.create_index(
        op.f("ix_voice_catalog_entries_id"),
        "voice_catalog_entries",
        ["id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_voice_catalog_entries_provider"),
        "voice_catalog_entries",
        ["provider"],
        unique=False,
    )
    op.create_index(
        op.f("ix_voice_catalog_entries_language"),
        "voice_catalog_entries",
        ["language"],
        unique=False,
    )
    op.create_index(
        op.f("ix_voice_catalog_entries_accent"),
        "voice_catalog_entries",
        ["accent"],
        unique=False,
    )
    op.create_index(
        op.f("ix_voice_catalog_entries_gender"),
        "voice_catalog_entries",
        ["gender"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        op.f("ix_voice_catalog_entries_gender"),
        table_name="voice_catalog_entries",
    )
    op.drop_index(
        op.f("ix_voice_catalog_entries_accent"),
        table_name="voice_catalog_entries",
    )
    op.drop_index(
        op.f("ix_voice_catalog_entries_language"),
        table_name="voice_catalog_entries",
    )
    op.drop_index(
        op.f("ix_voice_catalog_entries_provider"),
        table_name="voice_catalog_entries",
    )
    op.drop_index(
        op.f("ix_voice_catalog_entries_id"), table_name="voice_catalog_entries"
    )
    op.drop_table("voice_catalog_entries")

    op.drop_index(
        op.f("ix_provider_pricing_provider"), table_name="provider_pricing"
    )
    op.drop_index(op.f("ix_provider_pricing_id"), table_name="provider_pricing")
    op.drop_table("provider_pricing")