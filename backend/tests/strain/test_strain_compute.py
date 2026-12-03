"""A strain run end to end (slow: lauelab's refinement in a pool of two worker processes): created and queued as its
endpoint does, claimed as the dispatcher does and run by the executor (``strain.compute``), then read by the map and
fit endpoints."""

from __future__ import annotations

import dataclasses
import json
import os

import pytest
from lauelab.strain import StrainDataset
from sqlalchemy.orm import Session

from laueportal.jobs import executor
from laueportal.jobs.dispatch import claim_run
from laueportal.jobs.state import JobStatus, RunPhase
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
    assert sorted(os.listdir(directory)) == ["inputs.jsonl", "request.json", "run.json", "strain.h5"]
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
