"""Миниатюра хранится вместе с версией и удаляется при её очистке."""

import sqlalchemy as sa
from alembic import op

revision = "b2c93b868fd1"
down_revision = "f37b51cace02"
branch_labels = None
depends_on = None


def upgrade():
    """Не пересобирает обложки действующих сайтов в транзакции миграции."""
    op.add_column("published_site_versions", sa.Column("thumbnail", sa.LargeBinary()))


def downgrade():
    """Исходные файлы обложек остаются в сборках."""
    op.drop_column("published_site_versions", "thumbnail")
