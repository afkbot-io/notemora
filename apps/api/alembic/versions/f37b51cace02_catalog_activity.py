"""Даты изменений в каталогах и путь обложки текущей сборки."""

import sqlalchemy as sa
from alembic import op

revision = "f37b51cace02"
down_revision = "d65ee15e9124"
branch_labels = None
depends_on = None

TABLES = (
    "users",
    "projects",
    "memberships",
    "participant_groups",
    "participant_group_members",
    "project_group_access",
    "site_folders",
    "published_sites",
    "site_reviews",
)


def upgrade():
    """Оставляет неизвестные даты пустыми, без фиктивной активности."""
    for table in TABLES:
        op.add_column(table, sa.Column("updated_at", sa.DateTime(timezone=True)))
    op.add_column("published_sites", sa.Column("cover_path", sa.String(32)))


def downgrade():
    """Сохраняет сами файлы в составе сборки."""
    op.drop_column("published_sites", "cover_path")
    for table in reversed(TABLES):
        op.drop_column(table, "updated_at")
