"""Money primitives: integer micro-USD, never floats (Phase 4).

The properties here are the ones that make the ledger auditable after the fact.
"""

from api.constants import BILLING_CURRENCY
from api.services.billing.money import (
    MICROS_PER_USD,
    SIGNUP_GRANT_MICROS,
    cost_micros,
    format_currency,
    format_usd,
    from_micros,
    to_micros,
)


def test_round_trip_is_exact():
    assert from_micros(to_micros(1.5)) == 1.5
    assert to_micros(from_micros(1_234_567)) == 1_234_567


def test_signup_grant_matches_configured_currency():
    if BILLING_CURRENCY == "INR":
        assert SIGNUP_GRANT_MICROS == 100_000_000
        assert from_micros(SIGNUP_GRANT_MICROS) == 100.0
    else:
        assert SIGNUP_GRANT_MICROS == 1_000_000
        assert from_micros(SIGNUP_GRANT_MICROS) == 1.0


def test_rate_below_a_cent_survives():
    """A per-second rate of $0.0000125 must not collapse to zero."""
    assert to_micros(0.0000125) == 13
    # 13 half-up, because 12.5 rounds away from zero in the platform's favour.
    assert to_micros(0.0000124) == 12


def test_none_and_negative_clamp_to_zero():
    assert to_micros(None) == 0
    assert to_micros(-1.0) == 0
    assert to_micros(0) == 0


def test_unparseable_input_is_zero_not_an_exception():
    assert to_micros("not a number") == 0
    assert to_micros(object()) == 0


def test_from_micros_tolerates_junk():
    assert from_micros(None) == 0.0
    assert from_micros("x") == 0.0


def test_format_usd_is_two_decimals():
    assert format_usd(1_500_000) == "$1.50"
    assert format_usd(0) == "$0.00"
    assert format_usd(1_234_567) == "$1.23"


def test_format_currency_supports_inr_and_usd():
    assert format_currency(100_000_000, "INR") == "₹100.00"
    assert format_currency(1_500_000, "INR") == "₹1.50"
    assert format_currency(1_500_000, "USD") == "$1.50"


def test_cost_prorates_by_whole_seconds():
    # $0.15/min for 60s is $0.15.
    assert cost_micros(0.15, 60) == 150_000
    # 30s is half.
    assert cost_micros(0.15, 30) == 75_000


def test_sub_second_calls_are_free_rather_than_invented():
    """Durations are integers, so billing a fraction would invent precision."""
    assert cost_micros(0.15, 0) == 0
    assert cost_micros(0.15, None) == 0


def test_cost_truncates_fractional_micros():
    # $0.10/min for 1s = 1666.67 micros; truncation keeps the platform from
    # overcharging on a value it cannot represent.
    assert cost_micros(0.10, 1) == 1666


def test_zero_or_negative_price_is_free():
    assert cost_micros(0.0, 120) == 0
    assert cost_micros(None, 120) == 0
    assert cost_micros(-1.0, 120) == 0


def test_micros_per_usd_is_the_documented_scale():
    assert MICROS_PER_USD == 1_000_000
    assert to_micros(1) == MICROS_PER_USD
