"""The worker's strain slot (``jobs.dispatch``): a strain run starts beside a batch run, one at a time; a live run
stops both and starts once both job processes are gone; and a strain run's job process gets ``[strain] workers``
(``RunRequest.workers``). The job processes are stand-ins (``tests.jobs.test_dispatch.FakeJobs``)."""

from __future__ import annotations

import shutil
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from laueportal.core.settings import Settings
from laueportal.jobs import executor
from laueportal.jobs.dispatch import RUN, Dispatcher, claim_run
from laueportal.jobs.queue import RunPolicy
from laueportal.jobs.state import JobStatus
from laueportal.system.status import queue_counts
from tests.jobs.live_support import create_live_wire_run
from tests.jobs.test_dispatch import POLICY, FakeJobs, _queued
from tests.jobs.test_live_dispatch import RUNS_ON, _end, _kill
from tests.run_support import load_job
from tests.settings_support import make_database
from tests.strain.conftest import add_parent, queue_strain_run


@pytest.fixture
def setup(tmp_path: Path, synthetic_results) -> Iterator[tuple[Settings, Engine]]:
    data = tmp_path / "data"
    (data / "index_1").mkdir(parents=True)
    results = data / "index_1" / "output.h5"
    shutil.copy(synthetic_results[0], results)
    settings, engine = make_database(tmp_path, files={"roots": {"data": data}}, strain={"workers": 3})
    add_parent(engine, results)
    yield settings, engine
    engine.dispose()


def test_a_strain_run_starts_beside_a_batch_run_and_the_next_waits_for_the_strain_slot(setup, tmp_path) -> None:
    settings, engine = setup
    batch = _queued(engine, tmp_path, "batch")
    first, second = queue_strain_run(engine, settings).job_id, queue_strain_run(engine, settings).job_id
    fake = FakeJobs(tmp_path, RUNS_ON)
    dispatcher = Dispatcher(engine, POLICY, start=fake)
    try:
        started = dispatcher.cycle()
        later = [dispatcher.cycle() for _ in range(2)]
        with Session(engine) as session:
            counts = queue_counts(session)
        statuses = [load_job(engine, job_id).status for job_id in (batch, first, second)]
        _kill(fake.processes[1])  # the first strain run's job process exits
        _end(engine, first, JobStatus.FINISHED, "finished by the test")
        after = dispatcher.cycle()
    finally:
        fake.cleanup()

    assert (started, later) == (RUN, [None, None])
    assert statuses == [JobStatus.RUNNING, JobStatus.RUNNING, JobStatus.QUEUED]
    assert (counts.strain_slots_in_use, counts.strain_slots, counts.queued_runs) == (1, 1, 1)
    assert after == RUN and fake.started == [(RUN, batch), (RUN, first), (RUN, second)]


def test_a_live_run_stops_the_batch_and_the_strain_run_and_starts_once_both_are_gone(setup, tmp_path) -> None:
    settings, engine = setup
    batch = _queued(engine, tmp_path, "batch")
    strain = queue_strain_run(engine, settings).job_id
    fake = FakeJobs(tmp_path, RUNS_ON)
    dispatcher = Dispatcher(engine, POLICY, start=fake)
    try:
        assert dispatcher.cycle() == RUN
        live = create_live_wire_run(engine, tmp_path).job_id
        held = [dispatcher.cycle() for _ in range(2)]
        flagged = [load_job(engine, job_id) for job_id in (batch, strain)]
        _end(engine, batch, message="Cancelled by request; completed results kept")  # its executor's end
        _kill(fake.processes[0])
        still_held = dispatcher.cycle()  # the strain run's job process still lives
        _end(engine, strain, message="Cancelled by request; completed results kept")
        _kill(fake.processes[1])
        started = dispatcher.cycle()
    finally:
        fake.cleanup()

    assert held == [None, None] and still_held is None
    for job in flagged:
        assert (job.status, job.cancel_requested_at is not None) == (JobStatus.RUNNING, True)
        assert (job.messages or "").endswith("Cancellation requested: stopped for a live run")
    assert started == RUN and fake.started == [(RUN, batch), (RUN, strain), (RUN, live)]


def test_a_queued_strain_run_waits_while_a_live_run_is_open(setup, tmp_path) -> None:
    settings, engine = setup
    create_live_wire_run(engine, tmp_path)
    strain = queue_strain_run(engine, settings).job_id

    assert claim_run(engine, strain) is False
    assert load_job(engine, strain).status == JobStatus.QUEUED


def test_a_strain_runs_job_process_gets_the_strain_workers(setup, tmp_path) -> None:
    settings, engine = setup
    strain = queue_strain_run(engine, settings).job_id
    wire = _queued(engine, tmp_path, "batch")
    policy = RunPolicy.from_settings(settings.execution, settings.strain)
    assert claim_run(engine, strain) and claim_run(engine, wire)

    strain_request, _ = executor._start(engine, strain, policy)
    wire_request, _ = executor._start(engine, wire, policy)

    assert strain_request is not None and wire_request is not None
    assert (strain_request.kind, strain_request.workers, strain_request.display_id) == ("strain", 3, "Strain S1")
    assert wire_request.workers == settings.execution.workers != 3
