"""Strain runs: their validation, creation, list and detail, and the reads of their ``strain.h5``.

- **Inputs.** A strain run refines the patterns of an indexing run's results file (``indexing_run.results_path``: a
  run's ``output.h5``, or a converted Output XML's). Its crystal is the form's ``crystal_path`` or the indexing run's
  crystal file (none needed with a ``reference_cell``); its geometry the form's ``geometry_path`` or the one the
  results embed. A path from the form goes through ``files.roots.resolve_inside_roots``; each file is checked through
  ``files.probe`` (opened) before lauelab reads it, so a file system that does not answer is a 503
  (``NotResponding``), never a hung request.
- **A run** (``S<id>``) is created as the other runs are (``jobs.records``): its job and ``strain_run`` rows in one
  transaction, then ``strain/S<id>/`` inside the indexing run's output directory, with ``request.json`` and an
  ``inputs.jsonl`` of one input (the results file), then queued on the worker (``jobs.queue.enqueue_run``), whose
  strain slot runs it (``jobs.dispatch``). Its output is ``strain.h5`` in that folder (``strain_run.output_path``).
  Creation takes an ``Idempotency-Key`` (``jobs.idempotency``) as the run forms' do.
- **Reads** (list, detail, map, point): the rows are read in a session closed before any file is looked at; the file
  is checked through the probe, then read with lauelab (``science.strain``) in the request's thread.
"""

from __future__ import annotations

import logging
import os
import socket
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass
from typing import Any

from pydantic import ValidationError
from sqlalchemy import Engine, Select, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from laueportal.core import etag
from laueportal.core.db import session_scope
from laueportal.core.problems import ProblemError, ProblemItem, problems_detail
from laueportal.core.settings import Settings
from laueportal.core.text import quoted
from laueportal.core.timeutil import utcnow
from laueportal.files.inputs import ResolvedInput
from laueportal.files.probe import NotResponding, bounded, open_check
from laueportal.files.roots import PathNotAllowed, is_dir_here, real_path, resolve_inside_roots, shown
from laueportal.indexing.models import IndexingRun
from laueportal.indexing.schemas import GeometrySource, OutputPathState
from laueportal.indexing.viewer import choose_geometry
from laueportal.jobs import state
from laueportal.jobs.backends import LOCAL
from laueportal.jobs.idempotency import IdempotencyStore
from laueportal.jobs.live import has_live_marker, live_session_open
from laueportal.jobs.models import Job
from laueportal.jobs.progress import ACTIVE_STATUSES
from laueportal.jobs.queue import enqueue_run
from laueportal.jobs.records import RunPublicationError, new_job, publish_run_inputs, publishing
from laueportal.jobs.rundir import RESULTS_FILENAME
from laueportal.jobs.schemas import CreatedRun, RunReference, RunStatus
from laueportal.jobs.service import last_line, read_strain_fit_progress
from laueportal.jobs.state import JobStatus, RunPhase
from laueportal.science import strain as science
from laueportal.science.cache import FileIdentity, file_identity
from laueportal.strain.models import StrainRun
from laueportal.strain.params import StrainParamsV1
from laueportal.strain.schemas import (
    StrainArtifact,
    StrainArtifactState,
    StrainJob,
    StrainMap,
    StrainPoint,
    StrainRunDetail,
    StrainRunItem,
    StrainRunList,
    StrainSummary,
    StrainValidation,
)

logger = logging.getLogger(__name__)

KIND = "strain"
"""The run kind (``request.json``'s ``kind``; ``strain.compute``'s registration)."""
RUNS_FOLDER = "strain"
OUTPUT_FILENAME = "strain.h5"
CREATE_ROUTE = "createStrainRun"
"""The create endpoint's operation ID (its idempotency keys' route)."""
STRAIN_AT_ONCE = 2
"""Strain reads and Refine 1 fits run at once (the app's ``strain_reads`` limiter, ``core.api.turn``)."""
STRAIN_WAITING = 8
"""Strain reads that may wait for a turn; the next is a 503 with ``Retry-After``."""
LAUE_MATCHING_WARNING = (
    "LaueMatching locates peaks by connected-component centroids, not Lorentzian fits: the strain may be less precise "
    "than from LaueGo results."
)
DEPTH_RUN_ERROR = "A depth applies to Refine 1 only; a run uses each frame's stored depth."


class StrainRunNotFound(ProblemError):
    def __init__(self, strain_id: int) -> None:
        super().__init__(404, "Strain run not found", f"No strain run S{strain_id}")


class IndexingRunNotFound(ProblemError):
    def __init__(self, indexing_id: int) -> None:
        super().__init__(404, "Indexing run not found", f"No indexing run I{indexing_id}")


class StrainResultsNotFound(ProblemError):
    def __init__(self, strain_id: int, reason: str) -> None:
        super().__init__(404, "Strain results not found", f"S{strain_id} has no strain results: {reason}")


class StrainResultsUnreadable(ProblemError):
    """A file lauelab refuses (a 409: the run's state, not the request's fault)."""

    def __init__(self, path: str, error: BaseException) -> None:
        super().__init__(409, "Strain results unreadable", f"{shown(path)} cannot be read: {quoted(str(error))}")


# ---------------------------------------------------------------------------
# The indexing run a strain run refines


@dataclass(frozen=True)
class Parent:
    indexing_id: int
    method: str
    scan_number: int | None
    output_path: str | None
    results_path: str | None
    crystal_file: str | None
    geometry_file: str | None


def read_parent(sessions: sessionmaker[Session], indexing_id: int) -> Parent:
    """The indexing run, read in a session of its own; 404 for an unknown run."""
    with session_scope(sessions) as session:
        run = session.get(IndexingRun, indexing_id)
        if run is None:
            raise IndexingRunNotFound(indexing_id)
        parameters = run.lauego_parameters or run.laue_matching_parameters
        return Parent(
            run.id,
            run.method,
            run.scan_number,
            run.output_path,
            run.results_path,
            None if parameters is None else parameters.crystal_file,
            None if parameters is None else parameters.geometry_file,
        )


@dataclass(frozen=True)
class Checked:
    errors: list[ProblemItem]
    warnings: list[ProblemItem]
    inputs: dict[str, str | None]
    """``source_h5``, ``crystal_path``, ``geometry_path`` (``strain.compute``'s ``inputs``)."""
    estimated_fits: int | None
    output_folder: str | None


def _probe_open(path: str) -> OSError | None:
    """Check ``path`` can be opened through ``files.probe`` (``NotResponding`` when its file system does not
    answer); return the ``OSError`` when it cannot."""
    try:
        bounded(path, lambda: open_check(path))
    except OSError as error:
        return error
    return None


def _readable(path: str) -> str | None:
    """Why ``path`` cannot be read (None when it can), checked through the probe (``NotResponding`` when its file
    system does not answer)."""
    error = _probe_open(path)
    return None if error is None else f"{shown(path)} cannot be read ({error.strerror or type(error).__name__})"


def _probe_identity(path: str) -> FileIdentity:
    """Open-check and identify ``path`` in one probe call."""
    open_check(path)
    return file_identity(path)


def _form_file(settings: Settings, value: str, loc: str, errors: list[ProblemItem]) -> str | None:
    """A file the form names, inside the roots and readable; else an error located at ``loc``."""
    try:
        _, resolved = resolve_inside_roots(value, settings)
    except PathNotAllowed as error:
        errors.append(ProblemItem(loc=["body", loc], message=error.problem.detail or "", code="not_allowed"))
        return None
    reason = _readable(str(resolved))
    if reason is not None:
        errors.append(ProblemItem(loc=["body", loc], message=reason, code="not_found"))
        return None
    return str(resolved)


def _resolve_source(
    parent: Parent, patterns: str | Sequence[int], errors: list[ProblemItem]
) -> tuple[str | None, int | None]:
    """Find ``parent``'s indexing results in the viewer's order: ``results_path``, then the run directory's canonical
    ``output.h5``. Each candidate is probed before h5py opens it."""
    canonical = os.path.join(parent.output_path, RESULTS_FILENAME) if parent.output_path else None
    candidates: list[tuple[str, bool]] = []
    if parent.results_path:
        candidates.append((parent.results_path, False))
    if canonical and canonical != parent.results_path:
        candidates.append((canonical, True))
    first_error: ProblemItem | None = None
    for path, is_canonical in candidates:
        open_error = _probe_open(path)
        if open_error is not None:
            if first_error is None and not (is_canonical and isinstance(open_error, FileNotFoundError)):
                reason = f"{shown(path)} cannot be read ({open_error.strerror or type(open_error).__name__})"
                first_error = ProblemItem(loc=["indexing_id"], message=reason, code="not_found")
            continue
        try:
            estimated = science.count_fits(path, patterns)
        except science.StrainReadError as error:
            if first_error is None:
                first_error = ProblemItem(
                    loc=["indexing_id"], message=f"{shown(path)} cannot be read: {error}", code="unreadable"
                )
            continue
        return path, estimated
    if first_error is not None:
        errors.append(first_error)
    else:
        errors.append(
            ProblemItem(
                loc=["indexing_id"],
                message=f"I{parent.indexing_id} has no results file: index or convert it first",
                code="no_results",
            )
        )
    return None, None


def _output_folder(settings: Settings, parent: Parent, errors: list[ProblemItem]) -> str | None:
    """The folder that will hold the strain runs, checked without creating it."""
    if not parent.output_path:
        reason = "has no output directory"
    else:
        try:
            _, index = resolve_inside_roots(parent.output_path, settings, recorded=True)
            folder = index / RUNS_FOLDER
            if real_path(folder, requested=False) != folder:
                reason = f"has a strain folder that points elsewhere: {shown(str(folder))}"
            else:

                def writable() -> bool:
                    destination = folder if os.path.lexists(folder) else index
                    return is_dir_here(destination) and os.access(destination, os.W_OK | os.X_OK)

                if bounded(folder, writable):
                    return str(folder)
                reason = f"has no writable folder for strain results at {shown(str(folder))}"
        except PathNotAllowed as error:
            reason = f"has an unavailable output directory ({error.problem.detail})"
    errors.append(ProblemItem(loc=["indexing_id"], message=f"I{parent.indexing_id} {reason}", code="strain_output"))
    return None


def check(settings: Settings, parent: Parent, params: StrainParamsV1, *, run: bool) -> Checked:
    """The form's files and the indexing run's results: what a run (``run``) or Refine 1 would read, and the
    patterns a run would fit."""
    errors: list[ProblemItem] = []
    warnings: list[ProblemItem] = []
    source, estimated = _resolve_source(parent, params.patterns, errors)
    if params.crystal_path is not None:
        crystal = _form_file(settings, params.crystal_path, "crystal_path", errors)
    elif parent.crystal_file and _readable(parent.crystal_file) is None:
        crystal = parent.crystal_file
    else:
        crystal = None
        if params.reference_cell is None:
            message = f"I{parent.indexing_id}'s crystal file cannot be read: give a crystal file or a reference cell"
            errors.append(ProblemItem(loc=["body", "crystal_path"], message=message, code="not_found"))
    geometry = None
    if params.geometry_path is not None:
        geometry = _form_file(settings, params.geometry_path, "geometry_path", errors)
    elif source is not None:
        choice = choose_geometry(
            source, run_directory=parent.output_path, settings=settings, recorded=parent.geometry_file
        )
        if choice.source == GeometrySource.EMBEDDED:
            geometry = None
        elif choice.file is not None:
            geometry = choice.file
        else:
            not_responding = next(
                (
                    item
                    for item in (choice.recorded, choice.named)
                    if item is not None and item.state == OutputPathState.NOT_RESPONDING
                ),
                None,
            )
            if not_responding is not None:
                raise NotResponding(
                    not_responding.path or not_responding.value,
                    settings.files.probe_timeout_seconds,
                    retry_after=settings.files.hung_mount_seconds,
                )
            issue = choice.recorded or choice.named
            why = f" ({issue.state.value.replace('_', ' ')})" if issue is not None else ""
            errors.append(
                ProblemItem(
                    loc=["body", "geometry_path"],
                    message=f"I{parent.indexing_id} has no available geometry{why}: give a geometry file",
                    code="not_found",
                )
            )
    if run and params.depth_um is not None:
        errors.append(ProblemItem(loc=["body", "depth_um"], message=DEPTH_RUN_ERROR, code="not_allowed"))
    if parent.method == "laue_matching":
        warnings.append(
            ProblemItem(loc=["indexing_id"], message=LAUE_MATCHING_WARNING, code="centroids", severity="warning")
        )
    if estimated == 0:
        message = f"I{parent.indexing_id}'s results have no pattern to fit with these patterns"
        errors.append(ProblemItem(loc=["body", "patterns"], message=message, code="no_patterns"))
    inputs = {"source_h5": source, "crystal_path": crystal, "geometry_path": geometry}
    output_folder = _output_folder(settings, parent, errors) if run and source is not None else None
    return Checked(errors, warnings, inputs, estimated, output_folder)


def _form_errors(error: ValidationError) -> list[ProblemItem]:
    return [ProblemItem(loc=["body", *item["loc"]], message=item["msg"], code=item["type"]) for item in error.errors()]


def validate(
    sessions: sessionmaker[Session], settings: Settings, indexing_id: int, form: Mapping[str, Any]
) -> StrainValidation:
    """A run's form checked as its creation checks it, with the patterns it would fit; nothing is created."""
    parent = read_parent(sessions, indexing_id)
    try:
        params = StrainParamsV1.model_validate(form)
    except ValidationError as error:
        return StrainValidation(valid=False, errors=_form_errors(error), warnings=[], estimated_fits=None)
    checked = check(settings, parent, params, run=True)
    return StrainValidation(
        valid=not checked.errors,
        errors=checked.errors,
        warnings=checked.warnings,
        estimated_fits=checked.estimated_fits,
    )


# ---------------------------------------------------------------------------
# Creation


def submit(
    engine: Engine,
    sessions: sessionmaker[Session],
    settings: Settings,
    indexing_id: int,
    params: StrainParamsV1,
    *,
    key: str,
) -> CreatedRun:
    """Create and queue one strain run under the ``Idempotency-Key`` ``key`` (the module's docstring): a kept answer
    is answered again; a form with an error is a 422 with every issue, and nothing is created."""
    store = IdempotencyStore(engine, route=CREATE_ROUTE)
    claim = store.claim(key, {"indexing_id": indexing_id, **params.model_dump(mode="json")})
    if claim.replay is not None:
        return CreatedRun.model_validate(claim.replay)
    try:  # only reads: whatever it raises, nothing was created
        parent = read_parent(sessions, indexing_id)
        checked = check(settings, parent, params, run=True)
        if checked.errors:
            issues = checked.errors + checked.warnings
            raise ProblemError(422, "Validation failed", problems_detail(len(checked.errors)), errors=issues)
    except BaseException:
        try:
            store.release(claim)
        except SQLAlchemyError:
            logger.warning("An Idempotency-Key could not be released; it stays claimed for 24 h", exc_info=True)
        raise
    assert checked.output_folder is not None  # checked for a run
    strain_id, job_id, failure = _create(engine, parent, params, checked.inputs, checked.output_folder)
    queue_id = None
    if failure is None:
        try:
            queue_id = enqueue_run(job_id, engine=engine)
        except Exception as error:
            logger.exception("S%s could not be queued", strain_id)
            failure = f"S{strain_id} could not be queued: {error}"
            state.record_enqueue_failure(job_id, failure, engine=engine)
    with Session(engine) as session:
        status = session.scalar(select(Job.status).where(Job.job_id == job_id))
    answer = CreatedRun(
        run=RunReference.strain(strain_id, indexing_id),
        job_id=job_id,
        status=RunStatus.of(int(status if status is not None else JobStatus.FAILED)),
        target=LOCAL,
        queue_id=queue_id,
        failure=failure,
    )
    try:
        store.keep(claim, answer.model_dump(mode="json"))
    except SQLAlchemyError:
        logger.warning("The answer for S%s could not be kept with its Idempotency-Key", strain_id, exc_info=True)
    return answer


def _create(
    engine: Engine, parent: Parent, params: StrainParamsV1, inputs: Mapping[str, str | None], output_folder: str
) -> tuple[int, int, str | None]:
    """Save the run and its job, then publish its files: its ID, its job's, and why its publication failed (the
    run is then Failed)."""
    now = utcnow()
    with Session(engine, expire_on_commit=False) as session, session.begin():
        job = new_job(computer_name=socket.gethostname(), priority=0, submitted_at=now, n_inputs=1)
        session.add(job)
        session.flush()
        run = StrainRun(
            job=job,
            indexing_id=parent.indexing_id,
            scan_number=parent.scan_number,
            label=params.label,
            parameters=params.model_dump(mode="json"),
        )
        session.add(run)
        session.flush()
        directory = os.path.join(output_folder, f"S{run.strain_id}")
        run.output_path = os.path.join(directory, OUTPUT_FILENAME)
        job.run_directory = directory
        strain_id, job_id = run.strain_id, job.job_id
    display_id = f"Strain S{strain_id}"
    payload = {
        "kind": KIND,
        "run": {
            "strain_id": strain_id,
            "job_id": job_id,
            "indexing_id": parent.indexing_id,
            "scan_number": parent.scan_number,
        },
        "request": {**params.model_dump(mode="json"), "submitted_at": now.isoformat()},
        "inputs": dict(inputs),
        "output": {"directory": directory, "output_h5": OUTPUT_FILENAME},
    }
    source = inputs["source_h5"]
    assert source is not None  # checked
    try:
        with publishing(engine, job_id=job_id, display_id=display_id, now=now):
            os.makedirs(directory)  # Claim the new leaf without following an existing link or reusing a folder.
            publish_run_inputs(
                engine,
                job_id=job_id,
                display_id=display_id,
                run_directory=directory,
                inputs=[ResolvedInput(path=source, template_index=0, indices=())],
                request_payload=payload,
                now=now,
            )
    except RunPublicationError as error:
        logger.warning("%s", error)
        return strain_id, job_id, str(error)
    return strain_id, job_id, None


# ---------------------------------------------------------------------------
# List and detail


@dataclass(frozen=True)
class _Row:
    run: StrainRun
    job: Job
    held: bool


def _rows(session: Session, statement: Select[StrainRun, Job]) -> list[_Row]:
    rows = session.execute(statement).all()
    held_open = live_session_open(session) if rows else False
    return [
        _Row(
            run,
            job,
            held_open and job.status == JobStatus.QUEUED and job.phase == RunPhase.QUEUED and not has_live_marker(job),
        )
        for run, job in rows
    ]


def _strain_job(row: _Row) -> StrainJob:
    job = row.job
    return StrainJob(
        job_id=job.job_id,
        status=RunStatus.of(job.status),
        phase=job.phase,
        n_inputs=job.n_inputs,
        n_succeeded=job.n_succeeded,
        n_failed=job.n_failed,
        submit_time=job.submit_time,
        start_time=job.start_time,
        finish_time=job.finish_time,
        message=last_line(job.messages),
        held=row.held,
    )


def artifact(path: str | None, *, active: bool) -> StrainArtifact:
    """The state of a run's ``strain.h5`` (``StrainArtifactState``), with its summary once ready."""
    if not path:
        return StrainArtifact(state=StrainArtifactState.MISSING, path=None)
    try:
        identity = bounded(path, lambda: _probe_identity(path))
    except NotResponding as error:
        return StrainArtifact(state=StrainArtifactState.NOT_RESPONDING, path=path, detail=error.problem.detail)
    except OSError:
        empty = StrainArtifactState.WRITING if active else StrainArtifactState.MISSING
        return StrainArtifact(state=empty, path=path)
    try:
        summary = science.inspect_strain_file(path, identity=identity)
    except science.StrainReadError as error:
        if active:
            return StrainArtifact(state=StrainArtifactState.WRITING, path=path)
        return StrainArtifact(state=StrainArtifactState.UNREADABLE, path=path, detail=str(error))
    return StrainArtifact(
        state=StrainArtifactState.READY,
        path=path,
        summary=StrainSummary(
            **asdict(summary),
            quantities=list(science.QUANTITIES),
            frames=list(science.FRAMES),
        ),
    )


def _item(row: _Row) -> tuple[dict[str, Any], str | None, bool, str | None]:
    """Capture a run's fields and paths before closing the database session."""
    run = row.run
    item = {
        "strain_id": run.strain_id,
        "label": f"S{run.strain_id}",
        "indexing_id": run.indexing_id,
        "scan_number": run.scan_number,
        "name": run.label,
        "parameters": run.parameters,
        "job": _strain_job(row),
    }
    active = row.job.status in ACTIVE_STATUSES
    progress_directory = row.job.run_directory if row.job.status == JobStatus.RUNNING else None
    return item, run.output_path, active, progress_directory


def _with_files(item: dict[str, Any], path: str | None, active: bool, progress_directory: str | None) -> dict[str, Any]:
    return {
        **item,
        "artifact": artifact(path, active=active),
        "fit_progress": read_strain_fit_progress(progress_directory),
    }


def list_runs(sessions: sessionmaker[Session], indexing_id: int) -> StrainRunList:
    """``I<id>``'s strain runs, newest first, each with its job and its file's state (looked at after the session
    closed); 404 for an unknown indexing run."""
    with session_scope(sessions) as session:
        if session.get(IndexingRun, indexing_id) is None:
            raise IndexingRunNotFound(indexing_id)
        statement = (
            select(StrainRun, Job)
            .join(Job, Job.job_id == StrainRun.job_id)
            .where(StrainRun.indexing_id == indexing_id)
            .order_by(StrainRun.strain_id.desc())
        )
        items = [_item(row) for row in _rows(session, statement)]
    return StrainRunList(runs=[StrainRunItem(**_with_files(*item)) for item in items])


def get_run(sessions: sessionmaker[Session], strain_id: int) -> StrainRunDetail:
    """``S<id>``, its job and messages, and its file's state; 404 for an unknown run."""
    with session_scope(sessions) as session:
        statement = (
            select(StrainRun, Job).join(Job, Job.job_id == StrainRun.job_id).where(StrainRun.strain_id == strain_id)
        )
        rows = _rows(session, statement)
        if not rows:
            raise StrainRunNotFound(strain_id)
        row = rows[0]
        item, messages = _item(row), row.job.messages
    return StrainRunDetail(**_with_files(*item), messages=messages)


# ---------------------------------------------------------------------------
# The map and a fit's details


def results_path(sessions: sessionmaker[Session], strain_id: int) -> str:
    """The run's ``strain.h5`` once it is there (checked through the probe): 404 when the run or its file is not
    there, 503 when its file system does not answer."""
    with session_scope(sessions) as session:
        row = session.get(StrainRun, strain_id)
        if row is None:
            raise StrainRunNotFound(strain_id)
        path = row.output_path
    if not path:
        raise StrainResultsNotFound(strain_id, "the run records no output")
    reason = _readable(path)
    if reason is not None:
        raise StrainResultsNotFound(strain_id, reason)
    return path


def results_tag(strain_id: int, path: str, *parts: object) -> str:
    """The entity tag of a product of ``S<strain_id>``'s ``path``: its identity (real path, size, times, through the
    probe) and ``parts``."""
    try:
        identity = bounded(path, lambda: file_identity(path))
    except OSError as error:
        raise StrainResultsNotFound(strain_id, f"{shown(path)}: {error.strerror or error}") from error
    return etag.entity_tag("strain", asdict(identity), *parts)


def read_map(
    path: str,
    *,
    quantity: str,
    frame: str,
    frame_indices: Sequence[int] | None,
    pattern_indices: Sequence[int] | None,
) -> StrainMap:
    try:
        product = science.read_strain_map(
            path, quantity=quantity, frame=frame, frame_indices=frame_indices, pattern_indices=pattern_indices
        )
    except science.StrainReadError as error:
        raise StrainResultsUnreadable(path, error) from error
    return StrainMap(**asdict(product))


def read_fields(path: str, *, frame: str) -> bytes:
    """Every fit's filterable values (``science.strain.strain_fields_stream``); 409 when lauelab cannot read them."""
    try:
        return science.strain_fields_stream(path, frame=frame)
    except science.StrainReadError as error:
        raise StrainResultsUnreadable(path, error) from error


class PointNotFound(ProblemError):
    def __init__(self, what: str) -> None:
        super().__init__(404, "Fit not found", f"No fit {what}")


def read_point(path: str, *, row: int | None, frame_index: int | None, pattern_index: int | None) -> StrainPoint:
    try:
        details = science.read_strain_point(path, row=row, frame_index=frame_index, pattern_index=pattern_index)
    except science.StrainReadError as error:
        raise StrainResultsUnreadable(path, error) from error
    if details is None:
        raise PointNotFound(f"at row {row}" if row is not None else f"of frame {frame_index}, pattern {pattern_index}")
    return StrainPoint.model_validate(details)


def refine_one(
    settings: Settings, parent: Parent, params: StrainParamsV1, *, frame_index: int, pattern_index: int
) -> StrainPoint:
    """Refine 1 (``science.strain.refine_single_pattern``): the files checked as a run's are (a 422 with the issues),
    then one pattern fitted now; nothing is stored."""
    checked = check(settings, parent, params, run=False)
    if checked.errors:
        raise ProblemError(422, "Validation failed", problems_detail(len(checked.errors)), errors=checked.errors)
    source = checked.inputs["source_h5"]
    assert source is not None
    try:
        details = science.refine_single_pattern(
            source,
            frame_index=frame_index,
            pattern_index=pattern_index,
            inputs=checked.inputs,
            parameters=params.model_dump(mode="json"),
        )
    except science.StrainReadError as error:
        raise ProblemError(
            422, "Refinement failed", f"Pattern {pattern_index} of frame {frame_index}: {error}"
        ) from error
    if details is None:
        raise PointNotFound(f"of frame {frame_index}, pattern {pattern_index} in I{parent.indexing_id}'s results")
    return StrainPoint.model_validate(details)
