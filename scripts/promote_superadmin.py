"""Promote an existing Dograh user to platform superadmin.

Run from the repo root with api/.env sourced:

    python -m scripts.promote_superadmin --email admin@example.com
"""

import argparse
import asyncio
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(REPO_ROOT / "api" / ".env")

from sqlalchemy import update  # noqa: E402

from api.db import db_client  # noqa: E402
from api.db.models import UserModel  # noqa: E402
from api.services.auth.staff_roles import StaffRole  # noqa: E402


async def promote_superadmin(email: str) -> None:
    """Set ``is_superuser=True`` and grant ``StaffRole.SUPERADMIN`` to ``email``."""
    normalized = email.strip().lower()
    user = await db_client.get_user_by_email(normalized)
    if user is None:
        raise ValueError(f"No user found with email {normalized}")

    async with db_client.async_session() as session:
        await session.execute(
            update(UserModel).where(UserModel.id == user.id).values(is_superuser=True)
        )
        await session.commit()

    await db_client.set_staff_role(user.id, StaffRole.SUPERADMIN)
    print(f"Promoted user {user.id} ({normalized}) to superadmin.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Promote a user to superadmin")
    parser.add_argument("--email", required=True, help="Email address of existing user")
    args = parser.parse_args()
    try:
        asyncio.run(promote_superadmin(args.email))
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
