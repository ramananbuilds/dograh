"""Local billing: wallets, the usage ledger, top-ups and invoices.

Money code. The rules that matter, and where each one lives:

* **A balance can never go negative** — ``wallet.py`` debits under a Postgres
  row lock, so two concurrent debits serialise instead of both seeing the same
  balance.
* **The ledger is append-only** — ``usage_events`` rows are never updated or
  deleted; a mistake is corrected by a compensating row.
* **A debit is idempotent** — one row per workflow run, enforced by a unique
  constraint, so a retried completion job cannot bill twice.
* **A top-up is idempotent** — ``(organization_id, reference)`` is unique, so a
  double-clicked "mark paid" credits once.

Phase 4 of CLIENT-PORTAL-IMPLEMENTATION-PLAN.md.
"""

from api.services.billing.money import (
    MICROS_PER_USD,
    SIGNUP_GRANT_MICROS,
    ZERO_THRESHOLD_MICROS,
    cost_micros,
    format_usd,
    from_micros,
    to_micros,
)

__all__ = [
    "MICROS_PER_USD",
    "SIGNUP_GRANT_MICROS",
    "ZERO_THRESHOLD_MICROS",
    "cost_micros",
    "format_usd",
    "from_micros",
    "to_micros",
]
