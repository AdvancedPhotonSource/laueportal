"""A strain run end to end (slow: lauelab's refinement in a pool of two worker processes): created and queued as its
endpoint does, claimed as the dispatcher does and run by the executor (``strain.compute``), then read by the map and
fit endpoints."""

from __future__ import annotations

import dataclasses
import json
import os
import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest
from lauelab.strain import StrainDataset
from sqlalchemy.orm import Session

from laueportal.jobs import executor
from laueportal.jobs.dispatch import claim_run
from laueportal.jobs.state import JobStatus, RunPhase
from laueportal.strain import FIT_PROGRESS_FILENAME, compute
from laueportal.strain.models import StrainRun
from tests.run_support import FAST_POLICY, load_job
from tests.strain.conftest import Portal, queue_strain_run


@pytest.mark.slow
def test_a_strain_run_writes_its_strain_file_which_the_map_and_fit_endpoints_read(portal: Portal) -> None:
    portal.parent()
    created = queue_strain_run(portal.engine, portal.settings, patterns="all", coordinates="crystal")
    assert claim_run(portal.engine, created.job_id)

    result = executor.execute_run(
        created.job_id, engine=portal.engine, policy=dataclasses.replace(FAST_POLICY, strain_workers=2)
    )

    job = load_job(portal.engine, created.job_id)
    assert (job.status, job.phase) == (JobStatus.FINISHED, RunPhase.FINISHED), job.messages
    assert (job.n_inputs, job.n_succeeded, job.n_failed) == (1, 1, 0)
    assert result is not None and result["status"] == "Finished"
    with Session(portal.engine) as session:
        run = session.get(StrainRun, created.run.id)
        assert run is not None and run.output_path is not None
        output, directory = run.output_path, os.path.dirname(run.output_path)
    assert sorted(os.listdir(directory)) == [
        "inputs.jsonl",
        "request.json",
        "run.json",
        FIT_PROGRESS_FILENAME,
        "strain.h5",
    ]
    assert json.loads((Path(directory) / FIT_PROGRESS_FILENAME).read_text()) == {"completed": 4, "total": 4}
    summary = json.loads(open(os.path.join(directory, "run.json")).read())
    assert summary["status"] == "Finished"
    assert "4 patterns fitted, 4 converged" in json.dumps(summary)
    dataset = StrainDataset.open(output)
    assert dataset.success.shape[0] == 4

    detail = portal.client.get(f"/api/v1/strain-runs/{created.run.id}").json()
    mapped = portal.client.get(f"/api/v1/strain-runs/{created.run.id}/map", params={"quantity": "e1"}).json()
    point = portal.client.get(f"/api/v1/strain-runs/{created.run.id}/point", params={"row": 3}).json()

    assert (detail["job"]["status"], detail["artifact"]["state"]) == ("finished", "ready")
    assert (detail["artifact"]["summary"]["n_fits"], detail["artifact"]["summary"]["coordinates"]) == (4, "crystal")
    assert (mapped["n_total"], mapped["n_valid"], mapped["frame_index"]) == (4, 4, [0, 1, 1, 3])
    assert (point["row"], point["status"]) == (3, "converged")


@pytest.mark.parametrize(
    ("can_publish", "times", "published"), [(True, (0.0, 1.0, 2.0), (1, 3)), (False, (0.0, 6.0, 7.0), (1, 2, 3))]
)
def test_fit_progress_is_rate_limited_and_a_failed_update_does_not_fail_the_run(
    portal: Portal,
    monkeypatch: pytest.MonkeyPatch,
    strain_h5: Path,
    can_publish: bool,
    times: tuple[float, ...],
    published: tuple[int, ...],
) -> None:
    portal.parent()
    created = queue_strain_run(portal.engine, portal.settings)
    assert claim_run(portal.engine, created.job_id)
    updates = []

    def refine_scan(_source, *, output, on_progress, **_options):
        for completed in (1, 2, 3):
            on_progress(completed, 3)
        shutil.copyfile(strain_h5, output)
        return SimpleNamespace(stopped=False)

    def publish(_path, payload, *, overwrite):
        assert overwrite
        updates.append(payload)
        if not can_publish:
            raise OSError("progress file unavailable")

    monkeypatch.setattr(compute, "make_refiner", lambda *_: SimpleNamespace(refine_scan=refine_scan))
    monkeypatch.setattr(compute, "monotonic", iter(times).__next__)
    monkeypatch.setattr(compute, "write_json_file", publish)

    result = executor.execute_run(created.job_id, engine=portal.engine, policy=FAST_POLICY)

    assert updates == [{"completed": completed, "total": 3} for completed in published]
    assert result is not None and result["status"] == "Finished"
    directory = load_job(portal.engine, created.job_id).run_directory
    assert directory is not None
    log = json.loads((Path(directory) / "run.json").read_text())["log"]
    assert log.count("Could not publish strain fit progress: progress file unavailable") == int(not can_publish)
