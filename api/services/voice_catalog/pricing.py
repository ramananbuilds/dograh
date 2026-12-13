"""Voice catalog and pricing (client portal, Phase 3).

The product's core: a client picks a voice by price and quality, and the price
is computed, never typed in.

    price_per_minute = provider_base_rate_per_minute x tier_multiplier

The base rate is what the platform pays the provider — the operator's COGS, and
**never client-facing** (CLIENT-PORTAL-GAP-ANALYSIS.md §5: margins are not in
code and must not be built client-facing). The multiplier is the quality tier.
The difference between what the client pays and what the provider costs is the
margin, and no endpoint returns both halves to the same caller.

Three tiers, defined here rather than in a table: the tier set is a product
decision that ships with the code, and a table would let a typo create a fourth
tier with no multiplier. Adding a tier is a code change plus a migration for the
existing rows, which is the right amount of friction.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class QualityTier:
    """One quality tier and what it multiplies the provider base rate by."""

    value: str
    label: str
    multiplier: float
    description: str


TIERS: tuple[QualityTier, ...] = (
    QualityTier(
        value="economy",
        label="Economy",
        multiplier=1.0,
        description="Highest volume, lowest cost. Fine for IVR and simple prompts.",
    ),
    QualityTier(
        value="standard",
        label="Standard",
        multiplier=1.5,
        description="The default. Natural prosody for most customer-facing calls.",
    ),
    QualityTier(
        value="premium",
        label="Premium",
        multiplier=2.5,
        description="Most expressive voices. Sales, retention, anything sensitive.",
    ),
)

TIER_VALUES: tuple[str, ...] = tuple(tier.value for tier in TIERS)
DEFAULT_TIER = "standard"

_BY_VALUE: dict[str, QualityTier] = {tier.value: tier for tier in TIERS}


class UnknownTier(ValueError):
    """A tier that is not one of the three the pricing model defines."""


def get_tier(value: object) -> QualityTier:
    """The tier named ``value``, or ``DEFAULT_TIER`` when it is missing/unknown.

    Defaults rather than raises on read: a row written before a tier was
    renamed must still produce a price, and the admin surface is where the bad
    value gets fixed.
    """
    if isinstance(value, str):
        tier = _BY_VALUE.get(value)
        if tier is not None:
            return tier
    return _BY_VALUE[DEFAULT_TIER]


def parse_tier(value: object) -> QualityTier:
    """The tier named ``value``; raises :class:`UnknownTier` when it is not one."""
    if isinstance(value, str):
        tier = _BY_VALUE.get(value)
        if tier is not None:
            return tier
    raise UnknownTier(
        f"Unknown quality tier {value!r}; expected one of {', '.join(TIER_VALUES)}"
    )


def tier_catalog() -> list[dict]:
    """The tiers, for the admin UI's selector."""
    return [
        {
            "value": tier.value,
            "label": tier.label,
            "multiplier": tier.multiplier,
            "description": tier.description,
        }
        for tier in TIERS
    ]


def compute_price_per_minute(base_rate_per_minute_usd: float, tier: object) -> float:
    """Client price per minute for ``tier`` on a provider base rate.

    Rounded to 6 decimal places: per-minute rates are small (fractions of a
    cent) and the ledger multiplies by seconds, so rounding to cents here would
    lose most of the precision the calculation exists to preserve.
    """
    rate = float(base_rate_per_minute_usd or 0.0)
    if rate < 0:
        rate = 0.0
    return round(rate * get_tier(tier).multiplier, 6)


def margin_per_minute(base_rate_per_minute_usd: float, tier: object) -> float:
    """What the platform keeps per minute. Operator-only; never client-facing."""
    return round(
        compute_price_per_minute(base_rate_per_minute_usd, tier)
        - float(base_rate_per_minute_usd or 0.0),
        6,
    )
