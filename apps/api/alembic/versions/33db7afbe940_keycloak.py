"""Добавляет привязки и одноразовые попытки Keycloak."""

import sqlalchemy as sa
from alembic import op

revision = "33db7afbe940"
down_revision = "d08eab2ae772"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "keycloak_bindings",
        sa.Column("issuer", sa.Text(), primary_key=True),
        sa.Column("subject", sa.String(255), primary_key=True),
        sa.Column(
            "user_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False
        ),
        sa.UniqueConstraint("issuer", "user_id"),
    )
    op.create_table(
        "keycloak_flows",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("browser", sa.String(64), nullable=False),
        sa.Column("policy", sa.String(64), nullable=False),
        sa.Column("phase", sa.String(8), nullable=False),
        sa.Column("target", sa.Text(), nullable=False),
        sa.Column("nonce", sa.String(64), nullable=False),
        sa.Column("verifier", sa.String(64), nullable=False),
        sa.Column("subject", sa.String(255)),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_keycloak_flows_expires_at", "keycloak_flows", ["expires_at"])


def downgrade() -> None:
    op.drop_table("keycloak_flows")
    op.drop_table("keycloak_bindings")
