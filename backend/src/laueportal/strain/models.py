"""Strain runs (``strain_run``, revision 0010): one row per run ``S<strain_id>``, which refines the deviatoric strain of
an indexing run's patterns from its results file (``indexing_run.results_path``). ``parameters`` holds the run's
``strain/v1`` form (``strain.params``); ``output_path`` is the strain-results file the run writes (``strain.h5``)."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from sqlalchemy import JSON, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from laueportal.core.db import Base

if TYPE_CHECKING:
    from laueportal.indexing.models import IndexingRun
    from laueportal.jobs.models import Job


class StrainRun(Base):
    __tablename__ = "strain_run"

    strain_id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("job.job_id"), unique=True)
    indexing_id: Mapped[int] = mapped_column(ForeignKey("indexing_run.id"), index=True)
    scan_number: Mapped[int | None] = mapped_column(ForeignKey("metadata.scan_number"), nullable=True)
    label: Mapped[str | None] = mapped_column(String, nullable=True)
    output_path: Mapped[str | None] = mapped_column(String, nullable=True)
    parameters: Mapped[dict[str, Any] | None] = mapped_column(JSON(none_as_null=True), nullable=True)

    job: Mapped[Job] = relationship(back_populates="strain_run")
    indexing: Mapped[IndexingRun] = relationship(back_populates="strain_runs")

    def __repr__(self) -> str:
        return f"Strain S{self.strain_id} (I{self.indexing_id})"


# As the other domains' model modules: importing any one registers every mapper.
import laueportal.indexing.models  # noqa: E402, F401
import laueportal.jobs.models  # noqa: E402, F401
