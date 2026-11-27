"""add local billing: wallets, usage ledger, top-ups, invoices

Four new tables, no changes to upstream tables
(REBRAND-AND-UPSTREAM-STRATEGY.md §11.4). Phase 4 of the client portal.

Amounts are **integer micro-USD** (1 USD = 1_000_000) — see
``api/services/billing/money.py``. Floats cannot represent the per-second rates
this ledger records, and the drift is always in the platform's disfavour.

No backfill. Wallets are created with the signup grant at provisioning time;
an organization that predates this migration gets one on its next
authenticated request through ``ensure_wallet``, and until then reads a zero
balance — which is the same as the flat-rate behaviour it replaces, since
nothing was billing locally before.

Revision ID: e58c1f9a7b34
Revises: d41e8b7a5c26
Create Date: 2026-11-27 00:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e58c1f9a7b34"
down_revision: Union[str, Sequence[str], None] = "d41e8b7a5c26"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "wallets",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("organization_id", sa.Integer(), nullable=False),
        sa.Column("balance_micros", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["organization_id"], ["organizations.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("organization_id"),
    )
    op.create_index(op.f("ix_wallets_id"), "wallets", ["id"], unique=False)
    op.create_index(
        op.f("ix_wallets_organization_id"),
        "wallets",
        ["organization_id"],
        unique=True,
    )

    op.create_table(
        "usage_events",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("organization_id", sa.Integer(), nullable=False),
        # No foreign key to workflow_runs, deliberately. The ledger is
        # append-only and is the record of work already done and already paid
        # for; a run row that is later deleted must not take the charge with it.
        sa.Column("workflow_run_id", sa.Integer(), nullable=True),
        sa.Column("workflow_id", sa.Integer(), nullable=True),
        sa.Column("voice_catalog_entry_uuid", sa.String(length=36), nullable=True),
        sa.Column("voice_name", sa.String(length=128), nullable=True),
        sa.Column("provider", sa.String(length=64), nullable=True),
        sa.Column("tier", sa.String(length=16), nullable=True),
        sa.Column("duration_seconds", sa.Integer(), nullable=False),
        sa.Column("price_per_minute_usd", sa.Float(), nullable=False),
        sa.Column("cost_micros", sa.BigInteger(), nullable=False),
        sa.Column("kind", sa.String(length=16), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["organization_id"], ["organizations.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("workflow_run_id"),
    )
    op.create_index(
        op.f("ix_usage_events_id"), "usage_events", ["id"], unique=False
    )
    op.create_index(
        op.f("ix_usage_events_organization_id"),
        "usage_events",
        ["organization_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_usage_events_workflow_run_id"),
        "usage_events",
        ["workflow_run_id"],
        unique=True,
    )
    op.create_index(
        op.f("ix_usage_events_workflow_id"),
        "usage_events",
        ["workflow_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_usage_events_created_at"),
        "usage_events",
        ["created_at"],
        unique=False,
    )

    op.create_table(
        "top_up_requests",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("organization_id", sa.Integer(), nullable=False),
        sa.Column("amount_micros", sa.BigInteger(), nullable=False),
        sa.Column("method", sa.String(length=16), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("reference", sa.String(length=128), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("requested_by", sa.Integer(), nullable=True),
        sa.Column("decided_by", sa.Integer(), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["organization_id"], ["organizations.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(["requested_by"], ["users.id"]),
        sa.ForeignKeyConstraint(["decided_by"], ["users.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "organization_id", "reference", name="_top_up_request_uc"
        ),
    )
    op.create_index(
        op.f("ix_top_up_requests_id"), "top_up_requests", ["id"], unique=False
    )
    op.create_index(
        op.f("ix_top_up_requests_organization_id"),
        "top_up_requests",
        ["organization_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_top_up_requests_status"),
        "top_up_requests",
        ["status"],
        unique=False,
    )

    op.create_table(
        "invoices",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("organization_id", sa.Integer(), nullable=False),
        sa.Column("invoice_number", sa.String(length=64), nullable=False),
        sa.Column("period_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("period_end", sa.DateTime(timezone=True), nullable=False),
        sa.Column("subtotal_micros", sa.BigInteger(), nullable=False),
        sa.Column("tax_micros", sa.BigInteger(), nullable=False),
        sa.Column("total_micros", sa.BigInteger(), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False),
        sa.Column("erpnext_status", sa.String(length=16), nullable=False),
        sa.Column("erpnext_id", sa.String(length=128), nullable=True),
        sa.Column("erpnext_error", sa.Text(), nullable=True),
        sa.Column("pushed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["organization_id"], ["organizations.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("invoice_number"),
    )
    op.create_index(op.f("ix_invoices_id"), "invoices", ["id"], unique=False)
    op.create_index(
        op.f("ix_invoices_organization_id"),
        "invoices",
        ["organization_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_invoices_invoice_number"),
        "invoices",
        ["invoice_number"],
        unique=True,
    )
    op.create_index(
        op.f("ix_invoices_status"), "invoices", ["status"], unique=False
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_invoices_status"), table_name="invoices")
    op.drop_index(op.f("ix_invoices_invoice_number"), table_name="invoices")
    op.drop_index(op.f("ix_invoices_organization_id"), table_name="invoices")
    op.drop_index(op.f("ix_invoices_id"), table_name="invoices")
    op.drop_table("invoices")

    op.drop_index(op.f("ix_top_up_requests_status"), table_name="top_up_requests")
    op.drop_index(
        op.f("ix_top_up_requests_organization_id"), table_name="top_up_requests"
    )
    op.drop_index(op.f("ix_top_up_requests_id"), table_name="top_up_requests")
    op.drop_table("top_up_requests")

    op.drop_index(op.f("ix_usage_events_created_at"), table_name="usage_events")
    op.drop_index(op.f("ix_usage_events_workflow_id"), table_name="usage_events")
    op.drop_index(
        op.f("ix_usage_events_workflow_run_id"), table_name="usage_events"
    )
    op.drop_index(
        op.f("ix_usage_events_organization_id"), table_name="usage_events"
    )
    op.drop_index(op.f("ix_usage_events_id"), table_name="usage_events")
    op.drop_table("usage_events")

    op.drop_index(op.f("ix_wallets_organization_id"), table_name="wallets")
    op.drop_index(op.f("ix_wallets_id"), table_name="wallets")
    op.drop_table("wallets")