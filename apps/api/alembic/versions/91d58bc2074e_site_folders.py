"""Папки и владельцы опубликованных сайтов."""

import sqlalchemy as sa
from alembic import op

revision = "91d58bc2074e"
down_revision = "f5120d109abe"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "site_folders",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "project_id",
            sa.String(36),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "parent_id", sa.String(36), sa.ForeignKey("site_folders.id", ondelete="SET NULL")
        ),
        sa.Column("name", sa.String(160), nullable=False),
    )
    op.create_index("ix_site_folders_project_id", "site_folders", ["project_id"])
    op.create_index("ix_site_folders_parent_id", "site_folders", ["parent_id"])
    op.add_column(
        "published_sites",
        sa.Column(
            "folder_id", sa.String(36), sa.ForeignKey("site_folders.id", ondelete="SET NULL")
        ),
    )
    op.create_index("ix_published_sites_folder_id", "published_sites", ["folder_id"])
    op.add_column(
        "published_sites",
        sa.Column("owner_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL")),
    )


def downgrade():
    op.drop_column("published_sites", "owner_id")
    op.drop_index("ix_published_sites_folder_id", table_name="published_sites")
    op.drop_column("published_sites", "folder_id")
    op.drop_table("site_folders")
