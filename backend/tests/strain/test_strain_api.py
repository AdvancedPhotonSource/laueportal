"""The strain endpoints (``strain.api``) on a test database: validation, creation (its run directory and its
``Idempotency-Key``), the list and the detail with the file's state, the map and a fit's details of a finished run,
Refine 1, and the routes on a hung mount and on a one-connection pool."""

from __future__ import annotations

import json
import shutil
import time
from pathlib import Path
from threading import Event
from typing import Any

import anyio
import h5py
import pytest
from sqlalchemy import URL, create_engine, func, select
from sqlalchemy.orm import Session

from laueportal.core.db import make_sessionmaker
from laueportal.files.probe import NOT_RESPONDING
from laueportal.indexing.models import IndexingRun
from laueportal.jobs import summary
from laueportal.jobs.dispatch import claim_run
from laueportal.jobs.models import Job
from laueportal.jobs.rundir import write_json_file
from laueportal.jobs.state import JobStatus, RunPhase
from laueportal.strain import FIT_PROGRESS_FILENAME
from laueportal.strain.models import StrainRun
from laueportal.strain.params import REFERENCE_CELL_ANGLES, REFERENCE_CELL_SHAPE, REFERENCE_CELL_VOLUME
from laueportal.strain.service import DEPTH_RUN_ERROR, LAUE_MATCHING_WARNING, STRAIN_AT_ONCE
from tests.indexing.test_viewer_detector import asgi_get
from tests.jobs.live_support import create_live_wire_run
from tests.probe_support import hang, install_probe
from tests.strain.conftest import Portal
from tests.viz_support import CRYSTAL, GEOMETRY

API = "/api/v1"
FORM = f"{API}/indexing-runs/1/strain-runs"
TIMEOUT = 0.3
"""The probe's timeout in the hung-mount tests."""


def _codes(body: dict[str, Any], key: str = "errors") -> dict[str, str]:
    return {item["loc"][-1]: item["code"] for item in body[key]}


def _create(portal: Portal, form: dict[str, Any], key: str = "k1") -> Any:
    return portal.client.post(FORM, json=form, headers={"Idempotency-Key": key})


# ---------------------------------------------------------------------------
# Validation


def test_validation_counts_the_patterns_a_run_would_fit(portal: Portal) -> None:
    portal.parent()
    best = portal.client.post(f"{FORM}/validate", json={}).json()
    every = portal.client.post(f"{FORM}/validate", json={"patterns": "all"}).json()
    ranked = portal.client.post(f"{FORM}/validate", json={"patterns": [1]}).json()

    assert best == {"valid": True, "errors": [], "warnings": [], "estimated_fits": 3}
    assert (every["estimated_fits"], ranked["estimated_fits"]) == (4, 1)


def test_validation_warns_for_laue_matching_results(portal: Portal) -> None:
    portal.parent(method="laue_matching")
    body = portal.client.post(f"{FORM}/validate", json={}).json()

    assert body["valid"] is True
    assert [(item["code"], item["message"]) for item in body["warnings"]] == [("centroids", LAUE_MATCHING_WARNING)]


def test_validation_lists_every_issue_of_the_form_and_its_files(portal: Portal, tmp_path: Path) -> None:
    portal.parent()
    outside = tmp_path / "outside.xml"
    outside.write_text("<x/>")
    form_error = portal.client.post(f"{FORM}/validate", json={"fit_mask": "111111"}).json()
    file_errors = portal.client.post(
        f"{FORM}/validate",
        json={
            "crystal_path": str(outside),
            "geometry_path": str(portal.data / "missing.xml"),
            "patterns": [7],
            "depth_um": 10.0,
        },
    ).json()

    assert (form_error["valid"], _codes(form_error)) == (False, {"fit_mask": "value_error"})
    assert _codes(file_errors) == {
        "crystal_path": "not_allowed",
        "geometry_path": "not_found",
        "depth_um": "not_allowed",
        "patterns": "no_patterns",
    }
    assert DEPTH_RUN_ERROR in {item["message"] for item in file_errors["errors"]}


def test_a_reference_cell_that_is_not_six_numbers_says_what_it_holds(portal: Portal) -> None:
    portal.parent()
    for cell in ("0.35, 90", [0.35, 90], {"a": 0.35}, 0.35, [True, 0.35, 0.35, 90, 90, 90]):
        body = portal.client.post(f"{FORM}/validate", json={"reference_cell": cell}).json()

        assert body["valid"] is False
        assert [(item["loc"][-1], item["code"], item["message"]) for item in body["errors"]] == [
            ("reference_cell", "value_error", f"Value error, {REFERENCE_CELL_SHAPE}")
        ]
    # Six numbers pass the shape check; the angles are still checked.
    angles = portal.client.post(f"{FORM}/validate", json={"reference_cell": [0.35, 0.35, 0.35, 90, 90, 190]}).json()
    assert [item["message"] for item in angles["errors"]] == [f"Value error, {REFERENCE_CELL_ANGLES}"]


def test_a_reference_cell_whose_angles_make_no_cell_is_refused(portal: Portal) -> None:
    portal.parent()
    # 175 > 2 + 2, 120 + 120 + 120 = 360 and 80 + 80 = 160 (a flat cell, whose determinant rounds above zero):
    # no cell of positive volume.
    for cell in (
        [0.35, 0.35, 0.35, 175, 2, 2],
        [0.35, 0.35, 0.35, 120, 120, 120],
        [0.35, 0.35, 0.35, 100, 100, 170],
        [1, 1, 1, 80, 80, 160],
    ):
        body = portal.client.post(f"{FORM}/validate", json={"reference_cell": cell}).json()

        assert body["valid"] is False
        assert [(item["loc"][-1], item["message"]) for item in body["errors"]] == [
            ("reference_cell", f"Value error, {REFERENCE_CELL_VOLUME}")
        ]
    # A triclinic and a hexagonal cell are cells.
    for angles in ([80, 95, 105], [90, 90, 120]):
        body = portal.client.post(f"{FORM}/validate", json={"reference_cell": [0.35, 0.35, 0.35, *angles]}).json()
        assert [item["loc"][-1] for item in body["errors"]] == []


def test_validation_needs_a_crystal_or_a_reference_cell_and_results(portal: Portal) -> None:
    portal.parent(crystal=None)
    no_crystal = portal.client.post(f"{FORM}/validate", json={}).json()
    with_cell = portal.client.post(f"{FORM}/validate", json={"reference_cell": [0.352, 0.352, 0.352, 90, 90, 90]})
    portal.parent(2, results=portal.data / "index_2" / "gone.h5")

    assert _codes(no_crystal) == {"crystal_path": "not_found"}
    assert with_cell.json()["valid"] is True
    assert _codes(portal.client.post(f"{API}/indexing-runs/2/strain-runs/validate", json={}).json()) == {
        "indexing_id": "not_found"
    }
    assert portal.client.post(f"{API}/indexing-runs/9/strain-runs/validate", json={}).status_code == 404


# ---------------------------------------------------------------------------
# Creation


def test_a_created_run_has_its_folder_its_request_and_one_input_and_is_queued(portal: Portal) -> None:
    portal.parent()
    index_directory = portal.data / "recorded_index_1"
    index_directory.mkdir()
    with Session(portal.engine) as session:
        index = session.get(IndexingRun, 1)
        assert index is not None
        index.output_path = str(index_directory)
        session.commit()

    response = _create(portal, {"patterns": "all", "label": "grain A"})
    again = _create(portal, {"patterns": "all", "label": "grain A"})
    other = _create(portal, {"patterns": "best"})

    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["run"], body["status"], body["failure"]) == (
        {"kind": "strain", "id": 1, "label": "S1", "indexing_id": 1},
        "queued",
        None,
    )
    assert (again.status_code, again.json()) == (201, body)  # the same key and body: the same answer
    assert other.status_code == 409
    directory = index_directory / "strain" / "S1"
    request = json.loads((directory / "request.json").read_text())
    assert request["kind"] == "strain"
    assert request["run"] == {"strain_id": 1, "job_id": body["job_id"], "indexing_id": 1, "scan_number": None}
    assert request["inputs"] == {"source_h5": str(portal.results), "crystal_path": str(CRYSTAL), "geometry_path": None}
    assert request["output"] == {"directory": str(directory), "output_h5": "strain.h5"}
    assert (request["request"]["patterns"], request["request"]["label"]) == ("all", "grain A")
    lines = (directory / "inputs.jsonl").read_text().splitlines()
    assert len(lines) == 1 and json.loads(lines[0])["source"] == str(portal.results)
    with Session(portal.engine) as session:
        run = session.get(StrainRun, 1)
        job = session.get(Job, body["job_id"])
        assert run is not None and job is not None
        assert (run.output_path, run.label, job.run_directory) == (
            str(directory / "strain.h5"),
            "grain A",
            str(directory),
        )
        assert (job.status, job.phase, job.n_inputs) == (JobStatus.QUEUED, RunPhase.QUEUED, 1)


def test_a_strain_run_refuses_a_folder_redirected_outside_its_indexation(portal: Portal) -> None:
    portal.parent()
    elsewhere = portal.data / "elsewhere"
    elsewhere.mkdir()
    (portal.results.parent / "strain").symlink_to(elsewhere, target_is_directory=True)

    response = _create(portal, {})
    assert response.status_code == 422
    assert _codes(response.json()) == {"indexing_id": "strain_output"}
    assert list(elsewhere.iterdir()) == []
    with Session(portal.engine) as session:
        assert session.scalar(select(func.count()).select_from(StrainRun)) == 0


def test_the_run_monitor_the_job_page_and_the_status_page_name_its_indexing_run(portal: Portal) -> None:
    portal.parent()
    created = _create(portal, {"patterns": "best"}).json()
    reference = {"kind": "strain", "id": 1, "label": "S1", "indexing_id": 1}

    listed = portal.client.get(f"{API}/jobs").json()["rows"]
    assert [row["run"] for row in listed if row["job_id"] == created["job_id"]] == [reference]
    assert portal.client.get(f"{API}/jobs/{created['job_id']}").json()["run"] == reference
    status = portal.client.get(f"{API}/system/status").json()
    assert [run["run"] for run in status["active_runs"]] == [reference]
    assert [item["run"] for item in status["next_up"]] == [reference]


def test_fit_counts_are_job_progress_in_the_monitor_and_job_page(portal: Portal) -> None:
    portal.parent()
    job_id = _create(portal, {"patterns": "all"}).json()["job_id"]
    assert claim_run(portal.engine, job_id)
    with Session(portal.engine) as session:
        job = session.get(Job, job_id)
        assert job is not None and job.run_directory is not None
        progress_path = Path(job.run_directory) / FIT_PROGRESS_FILENAME

    def displayed_counts() -> list[Any]:
        job_detail = portal.client.get(f"{API}/jobs/{job_id}").json()
        monitor = next(row for row in portal.client.get(f"{API}/jobs").json()["rows"] if row["job_id"] == job_id)
        assert (job_detail["progress"]["n_processed"], job_detail["progress"]["n_inputs"]) == (0, 1)
        assert (monitor["n_processed"], monitor["n_inputs"]) == (0, 1)
        return [
            monitor["fit_progress"],
            portal.client.get(FORM).json()["runs"][0]["fit_progress"],
            portal.client.get(f"{API}/strain-runs/1").json()["fit_progress"],
            job_detail["fit_progress"],
        ]

    assert displayed_counts() == [None] * 4
    for completed in (2, 4):
        counts = {"completed": completed, "total": 4}
        write_json_file(progress_path, counts, overwrite=True)
        assert displayed_counts() == [counts] * 4
    write_json_file(progress_path, {"completed": 5, "total": 4}, overwrite=True)
    assert displayed_counts() == [None] * 4

    write_json_file(progress_path, {"completed": 2, "total": 4}, overwrite=True)
    with Session(portal.engine) as session, session.begin():
        job = session.get(Job, job_id)
        assert job is not None
        job.status = JobStatus.CANCELLED
        job.phase = RunPhase.CANCELLED
    partial = {"completed": 2, "total": 4}
    assert displayed_counts() == [partial, None, None, partial]


@pytest.mark.usefixtures("gc_disabled")
@pytest.mark.parametrize("view", ["monitor", "strain"])
def test_fit_progress_is_optional_if_the_file_stalls_after_its_first_open(
    portal: Portal, monkeypatch: pytest.MonkeyPatch, view: str
) -> None:
    portal.parent()
    job_id = _create(portal, {}).json()["job_id"]
    assert claim_run(portal.engine, job_id)
    progress_path = portal.results.parent / "strain" / "S1" / FIT_PROGRESS_FILENAME
    write_json_file(progress_path, {"completed": 1, "total": 3})
    install_probe(monkeypatch, mounts=(progress_path.parent,), timeout=TIMEOUT)
    entered, release = Event(), Event()
    opens = 0
    pool: Any = portal.engine.pool
    checked_out = []
    original = summary._open_regular

    def open_regular(path: str) -> int:
        nonlocal opens
        if path == str(progress_path):
            opens += 1
            if opens == 2:
                checked_out.append(pool.checkedout())
                entered.set()
                release.wait(3)
        return original(path)

    monkeypatch.setattr(summary, "_open_regular", open_regular)
    try:
        response = portal.client.get(f"{API}/jobs" if view == "monitor" else f"{API}/strain-runs/1")
        assert entered.is_set() and opens == 2
        assert checked_out == [0]
        assert response.status_code == 200
        body = response.json()
        row = next(row for row in body["rows"] if row["job_id"] == job_id) if view == "monitor" else body
        assert row["fit_progress"] is None
    finally:
        release.set()


def test_a_form_with_an_error_creates_nothing_and_its_key_can_be_used_again(portal: Portal) -> None:
    portal.parent()
    refused = _create(portal, {"depth_um": 5.0})
    created = _create(portal, {})

    assert refused.status_code == 422
    assert _codes(refused.json()) == {"depth_um": "not_allowed"}
    assert created.status_code == 201 and created.json()["run"]["id"] == 1
    with Session(portal.engine) as session:
        assert session.scalar(select(func.count()).select_from(StrainRun)) == 1


# ---------------------------------------------------------------------------
# The list, the detail and the file's state


def test_a_queued_run_is_writing_and_held_while_a_live_run_is_open(portal: Portal, tmp_path: Path) -> None:
    portal.parent()
    assert _create(portal, {}).status_code == 201
    before = portal.client.get(FORM).json()["runs"]
    create_live_wire_run(portal.engine, tmp_path)
    after = portal.client.get(FORM).json()["runs"]

    assert [(run["label"], run["artifact"]["state"], run["job"]["held"]) for run in before] == [
        ("S1", "writing", False)
    ]
    assert [(run["label"], run["job"]["held"]) for run in after] == [("S1", True)]


def test_the_files_state_ready_missing_or_unreadable(portal: Portal, strain_h5: Path) -> None:
    portal.parent()
    garbage = portal.data / "garbage.h5"
    garbage.write_bytes(b"not hdf5")
    portal.strain_run(1, strain_h5)
    portal.strain_run(2, portal.data / "never-written.h5", status=JobStatus.FAILED)
    portal.strain_run(3, garbage)
    runs = {run["label"]: run["artifact"] for run in portal.client.get(FORM).json()["runs"]}
    detail = portal.client.get(f"{API}/strain-runs/1").json()

    assert [label for label in runs] == ["S3", "S2", "S1"]  # newest first
    assert {label: artifact["state"] for label, artifact in runs.items()} == {
        "S1": "ready",
        "S2": "missing",
        "S3": "unreadable",
    }
    summary = detail["artifact"]["summary"]
    assert (summary["n_fits"], summary["n_converged"], summary["fit_mask"]) == (3, 3, "110111")
    assert portal.client.get(f"{API}/strain-runs/2/map").status_code == 404
    assert portal.client.get(f"{API}/strain-runs/3/map").status_code == 409
    assert portal.client.get(f"{API}/strain-runs/9").status_code == 404
    assert portal.client.get(f"{API}/indexing-runs/9/strain-runs").status_code == 404


# ---------------------------------------------------------------------------
# The map and a fit's details


def test_the_map_of_a_finished_run_with_its_filters_and_entity_tag(portal: Portal, strain_h5: Path) -> None:
    portal.parent()
    portal.strain_run(1, strain_h5)
    response = portal.client.get(f"{API}/strain-runs/1/map")
    unchanged = portal.client.get(f"{API}/strain-runs/1/map", headers={"If-None-Match": response.headers["ETag"]})
    component = portal.client.get(f"{API}/strain-runs/1/map", params={"quantity": "exx", "frame": "crystal"}).json()
    some = portal.client.get(f"{API}/strain-runs/1/map", params={"frame_indices": "0,3"}).json()
    bad = portal.client.get(f"{API}/strain-runs/1/map", params={"frame_indices": "0,-1"})

    body = response.json()
    assert response.status_code == 200 and unchanged.status_code == 304
    assert (body["quantity"], body["signed"], body["n_total"], body["n_valid"]) == ("von_mises", False, 3, 3)
    assert body["frame_index"] == [0, 1, 3] and body["converged"] == [True] * 3
    assert (component["frame"], component["signed"], len(component["values"])) == ("crystal", True, 3)
    assert some["frame_index"] == [0, 3]
    assert (bad.status_code, bad.json()["errors"][0]["loc"]) == (422, ["query", "frame_indices"])


def test_a_fit_by_its_row_or_by_its_frame_and_pattern(portal: Portal, strain_h5: Path) -> None:
    portal.parent()
    portal.strain_run(1, strain_h5)
    by_row = portal.client.get(f"{API}/strain-runs/1/point", params={"row": 1})
    by_indices = portal.client.get(f"{API}/strain-runs/1/point", params={"frame_index": 1, "pattern_index": 0})

    assert by_row.status_code == 200, by_row.text
    point = by_row.json()
    assert (point["row"], point["frame_index"], point["pattern_index"], point["status"]) == (1, 1, 0, "converged")
    assert (
        len(point["tensor_beamline"]) == 3
        and len(point["tensor_crystal"]) == 3
        and len(point["tensor_sample"]) == 3
        and point["reflections"]
    )
    assert by_indices.json() == point
    assert portal.client.get(f"{API}/strain-runs/1/point", params={"row": 99}).status_code == 404
    assert (
        portal.client.get(f"{API}/strain-runs/1/point", params={"frame_index": 2, "pattern_index": 0}).status_code
        == 404
    )
    assert portal.client.get(f"{API}/strain-runs/1/point", params={"frame_index": 1}).status_code == 422


# ---------------------------------------------------------------------------
# Refine 1


def test_refine_one_fits_one_pattern_now_and_stores_nothing(portal: Portal) -> None:
    portal.parent()
    body = {"parameters": {"coordinates": "crystal"}, "frame_index": 0, "pattern_index": 0}
    fitted = portal.client.post(f"{FORM}/refine-one", json=body)
    at_depth = portal.client.post(f"{FORM}/refine-one", json={**body, "parameters": {"depth_um": 12.5}})
    empty_frame = portal.client.post(f"{FORM}/refine-one", json={**body, "frame_index": 2})
    no_crystal = portal.client.post(
        f"{FORM}/refine-one", json={**body, "parameters": {"crystal_path": str(portal.data / "none.xml")}}
    )
    bad_crystal = portal.data / "bad-crystal.xml"
    bad_crystal.write_text("<not valid xml")
    malformed = portal.client.post(
        f"{FORM}/refine-one", json={**body, "parameters": {"crystal_path": str(bad_crystal)}}
    )

    assert fitted.status_code == 200, fitted.text
    point = fitted.json()
    assert (point["row"], point["frame_index"], point["status"], point["coordinates"]) == (
        None,
        0,
        "converged",
        "crystal",
    )
    assert point["frame_id"] == "frame_1" and len(point["tensor_sample"]) == 3
    assert at_depth.status_code == 200, at_depth.text
    assert empty_frame.status_code == 404
    assert (no_crystal.status_code, _codes(no_crystal.json())) == (422, {"crystal_path": "not_found"})
    assert malformed.status_code == 422
    assert not (portal.results.parent / "strain").exists()
    with Session(portal.engine) as session:
        assert session.scalar(select(func.count()).select_from(StrainRun)) == 0


def test_canonical_output_h5_fallback_when_results_path_is_absent(portal: Portal) -> None:
    """An indexing run whose ``results_path`` is NULL (e.g. legacy/canonical output.h5 in its run directory) still
    validates and refines via the canonical ``output.h5``."""
    portal.parent()
    with Session(portal.engine) as session:
        run = session.get(IndexingRun, 1)
        assert run is not None
        run.results_path = None
        session.commit()

    validated = portal.client.post(f"{FORM}/validate", json={})
    refined = portal.client.post(f"{FORM}/refine-one", json={"frame_index": 0, "pattern_index": 0})
    assert validated.status_code == 200 and validated.json()["valid"] is True
    assert validated.json()["estimated_fits"] == 3
    assert refined.status_code == 200 and refined.json()["status"] == "converged"


@pytest.mark.usefixtures("gc_disabled")  # each check starts within the probe's short timeout
def test_geometry_without_embedded_xml_is_resolved_and_probed_before_lauelab(
    portal: Portal, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """When ``output.h5`` carries only ``/geometry@path`` (no embedded XML), the portal resolves and probes it
    through ``choose_geometry``: outside-roots is refused with 422, a hung mount returns 503 within the probe bound,
    and an inside-roots geometry succeeds."""
    outside_geo = tmp_path / "outside-geo.xml"
    shutil.copy(GEOMETRY, outside_geo)
    inside_geo = portal.data / "geo.xml"
    shutil.copy(GEOMETRY, inside_geo)

    no_xml = portal.data / "index_1" / "output_no_xml.h5"
    shutil.copy(portal.results, no_xml)
    with h5py.File(no_xml, "r+") as h5:
        del h5["geometry"]["xml"]
        h5["geometry"].attrs["path"] = str(outside_geo)

    portal.parent(results=no_xml)
    with Session(portal.engine) as session:
        run = session.get(IndexingRun, 1)
        assert run is not None and run.lauego_parameters is not None
        run.lauego_parameters.geometry_file = str(outside_geo)
        session.commit()

    # Outside-roots recorded & embedded path: 422 (lauelab never opens outside_geo directly).
    refused = portal.client.post(f"{FORM}/refine-one", json={"frame_index": 0, "pattern_index": 0})
    assert refused.status_code == 422 and _codes(refused.json()) == {"geometry_path": "not_found"}

    # Inside-roots embedded path: resolved via choose_geometry and succeeds.
    with h5py.File(no_xml, "r+") as h5:
        h5["geometry"].attrs["path"] = str(inside_geo)
    ok = portal.client.post(f"{FORM}/refine-one", json={"frame_index": 0, "pattern_index": 0})
    assert ok.status_code == 200 and ok.json()["status"] == "converged"

    # Hung mount on /geometry@path: 503 NOT_RESPONDING within probe bound (never passed unprobed to lauelab).
    net = portal.data / "net_geo"
    net.mkdir()
    hung_geo = net / "geo.xml"
    shutil.copy(GEOMETRY, hung_geo)
    with h5py.File(no_xml, "r+") as h5:
        h5["geometry"].attrs["path"] = str(hung_geo)
    install_probe(monkeypatch, mounts=(net,), timeout=TIMEOUT)
    hung = hang(monkeypatch, net)
    try:
        started = time.monotonic()
        resp = portal.client.post(f"{FORM}/refine-one", json={"frame_index": 0, "pattern_index": 0})
        elapsed = time.monotonic() - started
    finally:
        hung.released.set()
    assert (resp.status_code, resp.json()["type"]) == (503, NOT_RESPONDING), resp.text
    assert TIMEOUT <= elapsed < TIMEOUT + 5


# ---------------------------------------------------------------------------
# A hung mount and a one-connection pool


@pytest.mark.usefixtures("gc_disabled")  # each check starts within the probe's short timeout
@pytest.mark.parametrize("route", ["map", "fields", "point", "refine-one"])
def test_a_hung_mount_answers_503_within_the_bound_holding_no_connection(
    portal: Portal, strain_h5: Path, monkeypatch: pytest.MonkeyPatch, route: str
) -> None:
    """The results (I1's and S1's) sit on the mount ``net``, whose first stat blocks: the route answers 503 once the
    probe's timeout has passed, while that stat still blocks, and held no database connection meanwhile."""
    net = portal.data / "net"
    net.mkdir()
    shutil.copy(portal.results, net / "output.h5")
    shutil.copy(strain_h5, net / "strain.h5")
    portal.parent(results=net / "output.h5")
    portal.strain_run(1, net / "strain.h5")
    install_probe(monkeypatch, mounts=(net,), timeout=TIMEOUT)
    hung = hang(monkeypatch, net)
    pool: Any = portal.client.app.state.engine.pool  # type: ignore[attr-defined]  # the app's QueuePool
    held: list[int] = []
    hung.on_enter = lambda: held.append(pool.checkedout())
    try:
        started = time.monotonic()
        if route == "refine-one":
            response = portal.client.post(f"{FORM}/refine-one", json={"frame_index": 0, "pattern_index": 0})
        else:
            response = portal.client.get(f"{API}/strain-runs/1/{route}", params={"row": 0})
        elapsed = time.monotonic() - started
        still_blocked = hung.entered.is_set() and not hung.released.is_set()
    finally:
        hung.released.set()

    assert (response.status_code, response.json()["type"]) == (503, NOT_RESPONDING), response.text
    assert (still_blocked, hung.calls, held) == (True, 1, [0])
    assert TIMEOUT <= elapsed < TIMEOUT + 5


def test_run_detail_bounds_file_identity_inside_probe(
    portal: Portal, strain_h5: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``artifact()`` computes ``FileIdentity`` inside ``files.probe.bounded`` and passes it to
    ``science.strain.inspect_strain_file`` so the request thread never runs an unbounded ``realpath``/``stat``."""
    from laueportal.science import strain as science_strain

    portal.parent()
    portal.strain_run(1, strain_h5)

    def forbidden(_path: str) -> Any:
        raise AssertionError("unbounded file_identity called outside probe")

    monkeypatch.setattr(science_strain, "file_identity", forbidden)
    detail = portal.client.get(f"{API}/strain-runs/1")
    listed = portal.client.get(FORM)
    assert detail.status_code == 200 and detail.json()["artifact"]["state"] == "ready"
    assert listed.status_code == 200 and listed.json()["runs"][0]["artifact"]["state"] == "ready"


def test_reads_waiting_for_a_turn_hold_no_connection_on_a_one_connection_pool(portal: Portal, strain_h5: Path) -> None:
    """Every strain read's turn is taken; three map reads wait for one, and the run's detail, which needs the
    pool's only connection, still answers at once."""
    portal.parent()
    portal.strain_run(1, strain_h5)
    app: Any = portal.client.app
    pool = create_engine(
        URL.create("sqlite", database=str(portal.settings.database.path)), pool_size=1, max_overflow=0, pool_timeout=2
    )
    app.state.sessions = make_sessionmaker(pool)
    limiter = app.state.strain_reads

    async def until(condition: Any) -> None:
        with anyio.fail_after(10):  # the limiter has no event for its waiters
            while not condition():  # noqa: ASYNC110
                await anyio.sleep(0.01)

    async def while_reads_wait() -> tuple[list[int], int, int]:
        statuses = [0, 0, 0]

        async def get(index: int, query: str) -> None:
            statuses[index] = (await asgi_get(app, f"{API}/strain-runs/1/map", query))[0]

        async with anyio.create_task_group() as group:
            borrowers = [object() for _ in range(STRAIN_AT_ONCE)]
            for borrower in borrowers:
                await limiter.acquire_on_behalf_of(borrower)
            for index, quantity in enumerate(("e1", "e2", "e3")):
                group.start_soon(get, index, f"quantity={quantity}")
            await until(lambda: limiter.statistics().tasks_waiting == 3)
            held_connections = pool.pool.checkedout()  # type: ignore[attr-defined]  # a QueuePool
            with anyio.fail_after(5):
                detail = (await asgi_get(app, f"{API}/strain-runs/1", ""))[0]
            for borrower in borrowers:
                limiter.release_on_behalf_of(borrower)
        return statuses, held_connections, detail

    try:
        statuses, held_connections, detail = anyio.run(while_reads_wait)
    finally:
        pool.dispose()

    assert (held_connections, detail, statuses) == (0, 200, [200, 200, 200])
    assert limiter.statistics().borrowed_tokens == 0
