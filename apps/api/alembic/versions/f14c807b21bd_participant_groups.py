"""Группы и выдача доступа к проектам."""

import sqlalchemy as sa
from alembic import op

revision = "f14c807b21bd"
down_revision = "a6b84a28d411"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "participant_groups",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "owner_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="RESTRICT"),
            nullable=False,
        ),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("normalized_name", sa.String(360), nullable=False),
        sa.UniqueConstraint("owner_id", "normalized_name"),
    )
    op.create_table(
        "participant_group_members",
        sa.Column(
            "group_id",
            sa.String(36),
            sa.ForeignKey("participant_groups.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "user_id",
            sa.String(36),
            sa.ForeignKey("users.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("role", sa.String(20), nullable=False),
        sa.CheckConstraint("role IN ('guest', 'member')"),
    )
    op.create_index(
        "ix_participant_group_members_user_id", "participant_group_members", ["user_id"]
    )
    op.create_table(
        "project_group_access",
        sa.Column(
            "project_id",
            sa.String(36),
            sa.ForeignKey("projects.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "group_id",
            sa.String(36),
            sa.ForeignKey("participant_groups.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("role", sa.String(20), nullable=False),
        sa.CheckConstraint("role IN ('guest', 'member')"),
    )
    op.create_index("ix_project_group_access_group_id", "project_group_access", ["group_id"])


def downgrade():
    op.drop_table("project_group_access")
    op.drop_table("participant_group_members")
    op.drop_table("participant_groups")
