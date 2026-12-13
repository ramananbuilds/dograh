"""merge upstream and client portal heads

Revision ID: bbda88ad7265
Revises: c41e7a905b3d, e58c1f9a7b34
Create Date: 2026-12-13 18:48:55.340104

"""

from typing import Sequence, Union

# revision identifiers, used by Alembic.
revision: str = "bbda88ad7265"
down_revision: Union[str, None] = ("c41e7a905b3d", "e58c1f9a7b34")
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
