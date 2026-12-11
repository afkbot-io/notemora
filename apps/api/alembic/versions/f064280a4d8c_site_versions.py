"""Сохраняет сборки сайта и относит прежние обсуждения к первой версии."""

import sqlalchemy as sa
from alembic import op

revision = "f064280a4d8c"
down_revision = "a9bdd7852fd1"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "published_site_versions",
        sa.Column(
            "site_id",
            sa.String(36),
            sa.ForeignKey("published_sites.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("version", sa.Integer(), primary_key=True),
        sa.Column("spa", sa.Boolean(), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_published_site_versions_published_at", "published_site_versions", ["published_at"]
    )
    op.execute(
        """
        INSERT INTO published_site_versions (site_id, version, spa, published_at)
        SELECT id, 1, spa, published_at FROM published_sites AS s
        WHERE EXISTS (SELECT 1 FROM published_site_files WHERE site_id = s.id)
        """
    )
    op.add_column(
        "published_site_files",
        sa.Column("version", sa.Integer(), nullable=False, server_default="1"),
    )
    op.alter_column("published_site_files", "version", server_default=None)
    op.drop_constraint("published_site_files_pkey", "published_site_files", type_="primary")
    op.create_primary_key(
        "published_site_files_pkey", "published_site_files", ["site_id", "version", "path"]
    )
    op.drop_constraint(
        "published_site_files_site_id_fkey", "published_site_files", type_="foreignkey"
    )
    op.create_foreign_key(
        "published_site_files_version_fkey",
        "published_site_files",
        "published_site_versions",
        ["site_id", "version"],
        ["site_id", "version"],
        ondelete="CASCADE",
    )
    op.add_column("threads", sa.Column("site_version", sa.Integer()))
    op.create_index(
        "ix_threads_project_site_version",
        "threads",
        ["project_id", sa.text("(context->>'siteId')"), "site_version"],
        postgresql_where=sa.text("surface = 'site'"),
    )
    op.execute(
        """
        UPDATE threads
        SET site_version = 1, context = jsonb_set(context, '{build}', '"v1"'::jsonb)
        WHERE surface = 'site'
        """
    )
    op.execute(
        """
        UPDATE comments SET site_version = 1
        FROM threads WHERE threads.id = comments.thread_id AND threads.site_version = 1
        """
    )
    op.execute("UPDATE site_reviews SET started_version = 1")
    op.execute("UPDATE published_sites SET version = 1")
    op.execute("UPDATE credentials SET site_version = 1 WHERE site_id IS NOT NULL")
    op.execute(
        """
        UPDATE attachments SET context = jsonb_set(context, '{siteVersion}', '1'::jsonb)
        WHERE context ? 'siteId'
        """
    )


def downgrade():
    op.execute(
        """
        DELETE FROM published_site_files AS f USING published_sites AS s
        WHERE f.site_id = s.id AND f.version <> s.version
        """
    )
    op.drop_index("ix_threads_project_site_version", table_name="threads")
    op.drop_column("threads", "site_version")
    op.drop_constraint(
        "published_site_files_version_fkey", "published_site_files", type_="foreignkey"
    )
    op.drop_constraint("published_site_files_pkey", "published_site_files", type_="primary")
    op.drop_column("published_site_files", "version")
    op.create_primary_key("published_site_files_pkey", "published_site_files", ["site_id", "path"])
    op.create_foreign_key(
        "published_site_files_site_id_fkey",
        "published_site_files",
        "published_sites",
        ["site_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.drop_table("published_site_versions")
