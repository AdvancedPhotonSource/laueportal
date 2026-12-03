"""``strain_run``: the strain runs (``S<strain_id>``), one row per run, each the child of its job and of the indexing
run whose results it refines (``strain.models``).

The upgrade refuses a database that already has the table. The downgrade refuses, changing nothing, while the table
holds a run: its job and its strain-results file would lose their record.

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-02
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from alembic.util import CommandError

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

TABLE = "strain_run"


def _has_table() -> bool:
    return bool(
        op.get_bind()
        .exec_driver_sql("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (TABLE,))
        .fetchone()
    )


def upgrade() -> None:
    if _has_table():
        raise CommandError(f"revision {revision}: the database already has {TABLE}. Nothing was changed.")
    op.create_table(
        TABLE,
        sa.Column("strain_id", sa.Integer(), nullable=False),
        sa.Column("job_id", sa.Integer(), nullable=False),
        sa.Column("indexing_id", sa.Integer(), nullable=False),
        sa.Column("scan_number", sa.Integer(), nullable=True),
        sa.Column("label", sa.String(), nullable=True),
        sa.Column("output_path", sa.String(), nullable=True),
        sa.Column("parameters", sa.JSON(none_as_null=True), nullable=True),
        sa.PrimaryKeyConstraint("strain_id"),
        sa.UniqueConstraint("job_id"),
        sa.ForeignKeyConstraint(["job_id"], ["job.job_id"]),
        sa.ForeignKeyConstraint(["indexing_id"], ["indexing_run.id"]),
        sa.ForeignKeyConstraint(["scan_number"], ["metadata.scan_number"]),
    )
    op.create_index("ix_strain_run_indexing_id", TABLE, ["indexing_id"])


def downgrade() -> None:
    if not _has_table():
        raise CommandError(f"revision {revision}'s downgrade: the database has no {TABLE}. Nothing was changed.")
    count = op.get_bind().exec_driver_sql(f"SELECT COUNT(*) FROM {TABLE}").scalar()
    if count:
        raise CommandError(
            f"revision {revision}'s downgrade: {TABLE} holds {count} strain run(s). Nothing was changed."
        )
    op.drop_index("ix_strain_run_indexing_id", table_name=TABLE)
    op.drop_table(TABLE)
