"""Organization roles for the client portal.

Deliberately **not** in ``api/enums.py``. That module is high-churn upstream
(14 commits in 200) and every role added there is a merge conflict waiting to
happen. This module is ours alone: upstream has no ``api/services/auth/roles``
and no reason to grow one.

Roles are ordered, lowest to highest: ``viewer < member < admin < owner``.
``owner`` is the person who created the organization; ``admin`` is a
configuration-level operator; ``member`` builds and runs agents; ``viewer`` is
read-only.

Membership rows live in the ``organization_members`` table. Users who predate
that table keep working through a legacy fallback in
``OrganizationMemberClient.get_effective_org_role`` (see there), so introducing
roles does not lock anybody out.
"""

from enum import Enum


class OrgRole(str, Enum):
    """Role of a user within one organization.

    ``str`` mixin so the value serialises to JSON and binds to a ``String``
    column without a custom encoder.
    """

    OWNER = "owner"
    ADMIN = "admin"
    MEMBER = "member"
    VIEWER = "viewer"


# Numeric rank, higher is more privileged. Comparisons go through this rather
# than through the enum's declaration order, which is an implementation detail
# of ``Enum`` and reads as an accident to anyone who has not seen it.
_ROLE_RANK: dict[OrgRole, int] = {
    OrgRole.VIEWER: 0,
    OrgRole.MEMBER: 1,
    OrgRole.ADMIN: 2,
    OrgRole.OWNER: 3,
}

# Roles allowed to configure the platform: providers, models, telephony,
# credentials, keys, settings.
ADMIN_ROLES: frozenset[OrgRole] = frozenset({OrgRole.OWNER, OrgRole.ADMIN})


def role_rank(role: OrgRole | str) -> int:
    """Rank of ``role``, or ``-1`` when it is not a known role."""
    try:
        return _ROLE_RANK[OrgRole(role)]
    except ValueError:
        return -1


def role_at_least(role: OrgRole | str, minimum: OrgRole | str) -> bool:
    """Whether ``role`` is ``minimum`` or more privileged."""
    return role_rank(role) >= role_rank(minimum)


def parse_role(value: object) -> OrgRole | None:
    """Coerce a stored/serialised value to an ``OrgRole``, or ``None``."""
    if isinstance(value, OrgRole):
        return value
    if not isinstance(value, str):
        return None
    try:
        return OrgRole(value)
    except ValueError:
        return None
