"""Проверки опубликованных сайтов и версии комментариев."""

import sqlalchemy as sa
from alembic import op

revision = "f5120d109abe"
down_revision = "f14c807b21bd"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "site_reviews",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "site_id",
            sa.String(36),
            sa.ForeignKey("published_sites.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(160), nullable=False),
        sa.Column("started_version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("closed_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_site_reviews_site_id", "site_reviews", ["site_id"])
    op.create_index(
        "ix_site_reviews_active",
        "site_reviews",
        ["site_id"],
        unique=True,
        postgresql_where=sa.text("closed_at IS NULL"),
    )
    op.add_column(
        "threads",
        sa.Column(
            "review_id", sa.String(36), sa.ForeignKey("site_reviews.id", ondelete="SET NULL")
        ),
    )
    op.create_index("ix_threads_review_id", "threads", ["review_id"])
    op.add_column("credentials", sa.Column("site_version", sa.Integer()))
    op.add_column("comments", sa.Column("site_version", sa.Integer()))
    op.create_table(
        "review_notifications",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column(
            "thread_id",
            sa.String(36),
            sa.ForeignKey("threads.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("comment_id", sa.String(36), sa.ForeignKey("comments.id", ondelete="CASCADE")),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True)),
    )
    op.create_index(
        "ix_review_notifications_user_created",
        "review_notifications",
        ["user_id", "created_at", "id"],
    )
    op.create_index("ix_review_notifications_thread_id", "review_notifications", ["thread_id"])
    op.create_index("ix_review_notifications_comment_id", "review_notifications", ["comment_id"])
    op.execute(
        """
        INSERT INTO site_reviews (id, site_id, name, started_version, created_at)
        SELECT gen_random_uuid()::text, s.id, s.name, COALESCE(
            MIN(CASE WHEN t.context->>'build' ~ '^v[0-9]{1,9}$'
                THEN SUBSTRING(t.context->>'build' FROM 2)::integer END), s.version
        ), MIN(t.created_at)
        FROM published_sites AS s
        JOIN threads AS t ON t.project_id = s.project_id AND t.context->>'siteId' = s.id
        WHERE t.surface = 'site'
          AND EXISTS (SELECT 1 FROM comments AS c WHERE c.thread_id = t.id AND c.expires_at > now())
        GROUP BY s.id
        """
    )
    op.execute(
        """
        UPDATE threads AS t SET review_id = r.id
        FROM published_sites AS s JOIN site_reviews AS r ON r.site_id = s.id
        WHERE t.project_id = s.project_id AND t.surface = 'site' AND t.context->>'siteId' = s.id
        """
    )


def downgrade():
    op.drop_table("review_notifications")
    op.drop_column("comments", "site_version")
    op.drop_column("credentials", "site_version")
    op.drop_index("ix_threads_review_id", table_name="threads")
    op.drop_column("threads", "review_id")
    op.drop_table("site_reviews")
