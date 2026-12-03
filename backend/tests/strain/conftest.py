"""Strain runs on a test database: I1, an indexing run whose results are the synthetic ``output.h5``
(``tests.viz_support``: four frames, the third without a pattern, so ``best`` fits 3 patterns and ``all`` 4), and
strain runs over it, queued or finished with a ``strain.h5`` refined from those results."""

from __future__ import annotations

import shutil
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from laueportal.app import create_app
from laueportal.core.db import make_sessionmaker
from laueportal.core.settings import Settings
from laueportal.indexing.models import IndexingRun
from laueportal.jobs.models import Job
from laueportal.jobs.schemas import CreatedRun
from laueportal.jobs.state import JobStatus, RunPhase
from laueportal.science import strain as science
from laueportal.strain import service
from laueportal.strain.models import StrainRun
from laueportal.strain.params import StrainParamsV1
from tests.api_support import PORTAL_HEADERS
from tests.indexing.test_viewer import add_run
from tests.settings_support import make_database
from tests.viz_support import CRYSTAL

INDEXING_ID = 1


@pytest.fixture(scope="session")
def strain_h5(synthetic_results, tmp_path_factory) -> Path:
    """A ``strain.h5`` refined from the synthetic results (``best``: 3 fits, each converged)."""
    output = tmp_path_factory.mktemp("strain") / "strain.h5"
    refiner = science.make_refiner({"crystal_path": str(CRYSTAL)}, {"patterns": "best"})
    refiner.refine_scan(str(synthetic_results[0]), output=str(output), patterns="best", workers=1)
    return output


def add_parent(
    engine: Engine,
    results: Path,
    indexing_id: int = INDEXING_ID,
    *,
    crystal: Path | None = CRYSTAL,
    method: str = "lauego",
) -> None:
    """Indexing run ``I<indexing_id>`` (job ``indexing_id``, Finished) with its results file ``results`` and its
    crystal file ``crystal`` (None: a path that does not exist)."""
    add_run(engine, indexing_id, results.parent)
    with Session(engine) as session:
        run = session.get(IndexingRun, indexing_id)
        assert run is not None and run.lauego_parameters is not None
        run.results_path = str(results)
        run.method = method
        run.lauego_parameters.crystal_file = str(crystal) if crystal else str(results.parent / "no-crystal.xml")
        session.commit()


def queue_strain_run(engine: Engine, settings: Settings, indexing_id: int = INDEXING_ID, **form: Any) -> CreatedRun:
    """A strain run over ``I<indexing_id>`` with the form ``form``, created and queued as its endpoint does."""
    created = service.submit(
        engine,
        make_sessionmaker(engine),
        settings,
        indexing_id,
        StrainParamsV1.model_validate(form),
        key=uuid.uuid4().hex,
    )
    assert created.failure is None, created.failure
    return created


@dataclass
class Portal:
    client: TestClient
    engine: Engine
    settings: Settings
    data: Path
    """The root ``data`` (the form's files must be inside it)."""
    results: Path
    """I1's ``output.h5`` (a copy of the synthetic results under ``data``)."""

    def parent(
        self,
        indexing_id: int = INDEXING_ID,
        *,
        results: Path | None = None,
        crystal: Path | None = CRYSTAL,
        method: str = "lauego",
    ) -> None:
        """Indexing run ``I<indexing_id>`` with its results ``results`` (I1's by default) and its crystal file."""
        add_parent(self.engine, results or self.results, indexing_id, crystal=crystal, method=method)

    def strain_run(
        self,
        strain_id: int,
        output: Path | None,
        *,
        status: JobStatus = JobStatus.FINISHED,
        indexing_id: int = INDEXING_ID,
    ) -> None:
        """Strain run ``S<strain_id>`` (job ``100 + strain_id``) over ``I<indexing_id>``, its output ``output``."""
        with Session(self.engine) as session:
            job_id = 100 + strain_id
            session.add(
                Job(
                    job_id=job_id,
                    computer_name="h",
                    status=int(status),
                    phase=str(RunPhase.QUEUED) if status == JobStatus.QUEUED else None,
                    priority=0,
                    n_inputs=1,
                    submit_time=datetime(2026, 1, 1, tzinfo=UTC),
                )
            )
            session.add(
                StrainRun(
                    strain_id=strain_id,
                    job_id=job_id,
                    indexing_id=indexing_id,
                    output_path=str(output) if output is not None else None,
                    parameters={"schema_id": "strain/v1", "patterns": "best"},
                )
            )
            session.commit()


@pytest.fixture
def portal(tmp_path: Path, synthetic_results) -> Iterator[Portal]:
    data = tmp_path / "data"
    (data / "index_1").mkdir(parents=True)
    results = data / "index_1" / "output.h5"
    shutil.copy(synthetic_results[0], results)
    settings, engine = make_database(tmp_path, files={"roots": {"data": data}})
    with TestClient(create_app(settings), headers=PORTAL_HEADERS) as client:
        yield Portal(client, engine, settings, data, results)
    engine.dispose()
