"""Отдельный отзывной адрес и неизменяемый автор новой публикации."""

import sqlalchemy as sa
from alembic import op

revision = "d65ee15e9124"
down_revision = "a813ed76ac51"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "published_sites",
        sa.Column("creator_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL")),
    )
    op.add_column("published_sites", sa.Column("share_id", sa.String(36)))
    op.create_unique_constraint("uq_site_share", "published_sites", ["share_id"])


def downgrade():
    op.drop_constraint("uq_site_share", "published_sites", type_="unique")
    op.drop_column("published_sites", "share_id")
    op.drop_column("published_sites", "creator_id")
