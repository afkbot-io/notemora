"""Динамический доступ персональных токенов ко всем проектам владельца."""

import sqlalchemy as sa
from alembic import op

revision = "a6b84a28d411"
down_revision = "72d1e8c906a4"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "credentials",
        sa.Column("project_access", sa.String(8), server_default="selected", nullable=False),
    )
    op.create_check_constraint(
        "ck_credentials_project_access",
        "credentials",
        "project_access = 'selected' OR "
        "(project_access = 'all' AND kind = 'pat' AND project_ids = '[]'::jsonb)",
    )


def downgrade() -> None:
    op.execute("UPDATE credentials SET revoked = TRUE WHERE project_access = 'all'")
    op.drop_constraint("ck_credentials_project_access", "credentials", type_="check")
    op.drop_column("credentials", "project_access")
