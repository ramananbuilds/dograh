"""Platform staff roles (RBAC-1).

A second axis, deliberately separate from both ``is_superuser`` and
``OrgRole``:

* ``is_superuser`` is a boolean owned by the auth provider (Stack, or the local
  password login). It answers "is this person platform staff at all?".
* ``OrgRole`` answers "what may this person do inside *one* organization?".
* ``StaffRole`` answers "which parts of the platform may this staff member
  touch?" — impersonation, provider configuration, billing, read-only
  reporting.

Keeping it a third axis is what makes "a support agent who can impersonate but
not delete" expressible at all; a boolean cannot be scoped or audited.

Like :mod:`api.services.auth.roles`, this lives outside ``api/enums.py`` —
that module is high-churn upstream and every value added there is a merge
conflict waiting to happen.

Assignment lives in the ``staff_members`` table, **not** in a column on
``users``. Upstream owns ``users`` and adds columns to it regularly
(REBRAND-AND-UPSTREAM-STRATEGY.md §11.4: new tables, not new columns on their
tables); a separate table also means a staff grant can be revoked without
touching the user row, and reads cost one indexed lookup for the handful of
people who are staff.
"""

from enum import Enum


class StaffRole(str, Enum):
    """What a platform staff member may do.

    ``str`` mixin so the value serialises to JSON and binds to a ``String``
    column without a custom encoder.
    """

    SUPERADMIN = "superadmin"
    SUPPORT = "support"
    BILLING = "billing"
    ANALYST = "analyst"


# Numeric rank, higher is more privileged. Comparisons go through this rather
# than through the enum's declaration order, which is an implementation detail
# of ``Enum`` and reads as an accident to anyone who has not seen it.
_STAFF_ROLE_RANK: dict[StaffRole, int] = {
    StaffRole.ANALYST: 0,
    StaffRole.BILLING: 1,
    StaffRole.SUPPORT: 2,
    StaffRole.SUPERADMIN: 3,
}

# Staff roles allowed to reach platform configuration: provider connections,
# model/telephony configuration, credentials, keys.
PLATFORM_ADMIN_ROLES: frozenset[StaffRole] = frozenset({StaffRole.SUPERADMIN})

# Staff roles allowed to read cross-organization reporting.
REPORTING_ROLES: frozenset[StaffRole] = frozenset(
    {StaffRole.SUPERADMIN, StaffRole.ANALYST}
)

# Staff roles allowed to act inside a client organization (impersonation, and
# the per-org support tools built on top of it).
IMPERSONATION_ROLES: frozenset[StaffRole] = frozenset(
    {StaffRole.SUPERADMIN, StaffRole.SUPPORT}
)

# Staff roles allowed to move money: mark top-ups paid, adjust wallets, retry
# the ERPNext invoice push.
BILLING_ROLES: frozenset[StaffRole] = frozenset(
    {StaffRole.SUPERADMIN, StaffRole.BILLING}
)


def staff_role_rank(role: StaffRole | str) -> int:
    """Rank of ``role``, or ``-1`` when it is not a known staff role."""
    try:
        return _STAFF_ROLE_RANK[StaffRole(role)]
    except ValueError:
        return -1


def staff_role_at_least(role: StaffRole | str, minimum: StaffRole | str) -> bool:
    """Whether ``role`` is ``minimum`` or more privileged."""
    return staff_role_rank(role) >= staff_role_rank(minimum)


def parse_staff_role(value: object) -> StaffRole | None:
    """Coerce a stored/serialised value to a ``StaffRole``, or ``None``."""
    if isinstance(value, StaffRole):
        return value
    if not isinstance(value, str):
        return None
    try:
        return StaffRole(value)
    except ValueError:
        return None


def is_platform_admin(role: StaffRole | str | None) -> bool:
    """Whether ``role`` may configure platform-owned resources."""
    return role in PLATFORM_ADMIN_ROLES


def may_impersonate(role: StaffRole | str | None) -> bool:
    """Whether ``role`` may act inside a client organization."""
    return role in IMPERSONATION_ROLES


def may_manage_billing(role: StaffRole | str | None) -> bool:
    """Whether ``role`` may move money."""
    return role in BILLING_ROLES


def may_read_reporting(role: StaffRole | str | None) -> bool:
    """Whether ``role`` may read cross-organization reporting."""
    return role in REPORTING_ROLES
