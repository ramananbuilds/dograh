"""Money primitives for local billing (client portal, Phase 4).

Amounts are **integer micro-USD** (1 USD = 1_000_000), never floats.

Why: the ledger is the platform's book of record. Floats cannot represent
0.0000125 exactly, so a per-second debit accumulated over a few thousand calls
drifts, and the drift is always in the platform's disfavour — it is the kind of
bug that is invisible for months and then unrecoverable, because the ledger has
no way to say which row was wrong. Integers make every row exactly what it says.

Every function here is total: it never raises on bad input, because these are
called while a call is being finalised and a crash there loses the record.
"""

import os
from decimal import ROUND_HALF_UP, Decimal

from api.constants import BILLING_CURRENCY

MICROS_PER_USD = 1_000_000

_CURRENCY_SYMBOLS = {
    "INR": "₹",
    "USD": "$",
}

_DEFAULT_SIGNUP_GRANT_MICROS = (
    100 * MICROS_PER_USD if BILLING_CURRENCY == "INR" else 1 * MICROS_PER_USD
)
# Default trial balance for a new workspace wallet (₹100 in INR, $1 in USD).
SIGNUP_GRANT_MICROS = int(
    os.getenv("BILLING_SIGNUP_GRANT_MICROS") or _DEFAULT_SIGNUP_GRANT_MICROS
)

# Below this the wallet is treated as empty: a call that would cost less than
# this cannot be meaningfully billed, and blocking on it would strand a user
# with a fraction of a cent and no way to spend it.
ZERO_THRESHOLD_MICROS = 1


def to_micros(amount_usd: float | int | None) -> int:
    """USD (float/int) → integer micro-USD, rounded half-up.

    Half-up rather than banker's rounding: the platform is the one holding the
    fractional cent, and consistently rounding in its favour is both defensible
    and predictable. ``None`` and negatives clamp to zero.
    """
    if amount_usd is None:
        return 0
    try:
        value = Decimal(str(amount_usd))
    except Exception:
        return 0
    if value <= 0:
        return 0
    return int((value * MICROS_PER_USD).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def from_micros(micros: int | None) -> float:
    """Integer micro-USD → USD float, for display and API responses."""
    try:
        value = int(micros or 0)
    except (TypeError, ValueError):
        return 0.0
    return value / MICROS_PER_USD


def format_currency(micros: int | None, currency: str | None = None) -> str:
    """Format integer micros in the configured currency (e.g. ``₹100.00`` or ``$1.50``)."""
    code = (currency or BILLING_CURRENCY or "INR").strip().upper()
    symbol = _CURRENCY_SYMBOLS.get(code, f"{code} ")
    return f"{symbol}{from_micros(micros):,.2f}"


def format_usd(micros: int | None) -> str:
    """Human-readable USD string, e.g. ``$1.500000`` → ``$1.50``."""
    return f"${from_micros(micros):,.2f}"


def cost_micros(
    price_per_minute_usd: float | None, duration_seconds: float | None
) -> int:
    """Cost of a call: per-minute price prorated by whole seconds.

    Prorated by **whole seconds**, not fractional ones: call durations are
    recorded as an integer, so billing a fraction of a second the record does
    not contain would be inventing precision. Sub-second calls therefore cost
    nothing, which is the right way to be wrong.
    """
    try:
        seconds = int(duration_seconds or 0)
    except (TypeError, ValueError):
        return 0
    if seconds <= 0:
        return 0
    per_minute = to_micros(price_per_minute_usd)
    if per_minute <= 0:
        return 0
    return per_minute * seconds // 60
