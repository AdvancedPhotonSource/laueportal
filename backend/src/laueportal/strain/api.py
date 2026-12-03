"""Strain endpoints: an indexing run's strain runs (list, validate, create), Refine 1, and a strain run's detail, map,
filter fields and fit details (``strain.service``). The rows are read in a session closed before any file is looked at; the files
are checked through ``files.probe``; Refine 1, the map, the fields and a fit's details take a turn of the strain reads
(``app.state.strain_reads``, ``core.api.turn``)."""

from __future__ import annotations

from collections.abc import Callable
from functools import partial
from typing import Annotated, Any, TypeVar

from anyio import CapacityLimiter, to_thread
from fastapi import APIRouter, Body, Header, Path, Query, Request, Response

from laueportal.core import etag
from laueportal.core.api import (
    CLIENT_CLOSED_REQUEST,
    EngineDep,
    SessionsDep,
    SettingsDep,
    revalidated,
    turn,
)
from laueportal.core.db import SQLITE_INTEGER_MAX
from laueportal.core.problems import ProblemError, ProblemItem, problems_detail
from laueportal.jobs.schemas import IDEMPOTENCY_KEY, IDEMPOTENCY_KEY_LENGTH, KEY_CONFLICT, CreatedRun
from laueportal.strain import service
from laueportal.strain.params import StrainParamsV1
from laueportal.strain.schemas import (
    StrainFrame,
    StrainMap,
    StrainPoint,
    StrainQuantity,
    StrainRefineOneRequest,
    StrainRunDetail,
    StrainRunList,
    StrainValidation,
)

router = APIRouter(tags=["strain"])

T = TypeVar("T")

IndexingId = Annotated[int, Path(ge=0, le=SQLITE_INTEGER_MAX, description="The indexing run's ID (`I<id>`).")]
StrainId = Annotated[int, Path(ge=0, le=SQLITE_INTEGER_MAX, description="The strain run's ID (`S<id>`).")]
ARROW = "application/vnd.apache.arrow.stream"
MAX_SELECTED = 10_000
"""The most frame or pattern indices a map request may name."""


def strain_reads(request: Request) -> CapacityLimiter:
    """The app's turns for strain reads and Refine 1 (``app.state.strain_reads``)."""
    return request.app.state.strain_reads


async def _in_turn(request: Request, work: Callable[[], T]) -> T | Response:
    """``work`` (blocking) in the thread pool, in a turn of the strain reads waited for outside it."""
    async with turn(request, strain_reads(request), waiting=service.STRAIN_WAITING, what="strain reads") as ready:
        if not ready:
            return Response(status_code=CLIENT_CLOSED_REQUEST)
        return await to_thread.run_sync(work)


def _indices(name: str, text: str | None) -> list[int] | None:
    """Comma-separated non-negative integers, or None; a 422 locating ``name`` otherwise."""
    if text is None or not text.strip():
        return None
    parts = [part.strip() for part in text.split(",")]
    if len(parts) > MAX_SELECTED or not all(part.isascii() and part.isdigit() and len(part) <= 9 for part in parts):
        raise ProblemError(
            422,
            "Validation failed",
            problems_detail(1),
            errors=[
                ProblemItem(
                    loc=["query", name],
                    message=f"Expected at most {MAX_SELECTED} non-negative integers, separated by commas",
                    code="invalid_value",
                )
            ],
        )
    return [int(part) for part in parts]


@router.get(
    "/indexing-runs/{indexing_id}/strain-runs",
    name="listStrainRuns",
    summary="List an indexing run's strain runs",
    response_model=StrainRunList,
)
def list_strain_runs(indexing_id: IndexingId, sessions: SessionsDep, response: Response) -> StrainRunList:
    """`I<id>`'s strain runs, newest first: each with its form, its job (status, phase, counters, last message,
    `held` while a live run is open) and its `strain.h5` (`ready` with its summary, `writing`, `missing`,
    `unreadable`, or `not_responding` when its file system does not answer). 404 for an unknown indexing run."""
    response.headers["Cache-Control"] = "no-store"
    return service.list_runs(sessions, indexing_id)


@router.post(
    "/indexing-runs/{indexing_id}/strain-runs/validate",
    name="validateStrainRun",
    summary="Validate a strain run's form",
    response_model=StrainValidation,
)
def validate_strain_run(
    indexing_id: IndexingId,
    form: Annotated[dict[str, Any], Body(description="The `strain/v1` form (`StrainParamsV1`).")],
    sessions: SessionsDep,
    settings: SettingsDep,
) -> StrainValidation:
    """Check a strain run's form as its creation does: the form's values, the indexing run's results file, the
    crystal file (the form's or the indexing run's; none needed with `reference_cell`), the geometry file when given,
    and the patterns it would fit (`estimated_fits`). A LaueMatching run's results get a warning (its peaks are
    connected-component centroids). Changes nothing. 404 for an unknown indexing run; 503
    `urn:laueportal:problem:not-responding` when a file system does not answer."""
    return service.validate(sessions, settings, indexing_id, form)


@router.post(
    "/indexing-runs/{indexing_id}/strain-runs",
    name="createStrainRun",
    summary="Create a strain run",
    status_code=201,
    response_model=CreatedRun,
    responses=KEY_CONFLICT,
)
def create_strain_run(
    indexing_id: IndexingId,
    params: StrainParamsV1,
    idempotency_key: Annotated[
        str,
        Header(alias="Idempotency-Key", min_length=1, max_length=IDEMPOTENCY_KEY_LENGTH, description=IDEMPOTENCY_KEY),
    ],
    sessions: SessionsDep,
    settings: SettingsDep,
    engine: EngineDep,
) -> CreatedRun:
    """Create strain run `S<id>` over `I<id>`'s results and queue it on the portal's worker, whose strain slot runs
    it beside the batch slot (a live run holds it). Checked as `validateStrainRun` checks it: an error is a 422 problem
    with every issue, and nothing is created. A 201 with the run and its job once the run exists, also when its
    publication or queueing failed (`failure` says why; the job is then Failed). The same `Idempotency-Key` with the
    same body answers the same 201 again (24 hours); with another body, or while the first request runs, a 409."""
    return service.submit(engine, sessions, settings, indexing_id, params, key=idempotency_key)


@router.post(
    "/indexing-runs/{indexing_id}/strain-runs/refine-one",
    name="refineStrainPattern",
    summary="Refine one pattern's strain now",
    response_model=StrainPoint,
)
async def refine_strain_pattern(
    indexing_id: IndexingId,
    body: StrainRefineOneRequest,
    sessions: SessionsDep,
    settings: SettingsDep,
    request: Request,
) -> StrainPoint | Response:
    """Refine 1: one pattern (`frame_index`, `pattern_index`) of `I<id>`'s results refined now with the form's
    values (and its `depth_um`, when given), as a run would refine it: the fit's tensors, principal strains, scalars,
    diagnostics and reflections. Nothing is stored. A 422 problem when a file the form names cannot be used; 404 for
    an unknown run, frame or pattern; 503 `urn:laueportal:problem:not-responding` when a file system does not
    answer. Two strain reads run at once; while eight wait, a 503 with `Retry-After`."""
    parent = await to_thread.run_sync(partial(service.read_parent, sessions, indexing_id))
    work = partial(
        service.refine_one,
        settings,
        parent,
        body.parameters,
        frame_index=body.frame_index,
        pattern_index=body.pattern_index,
    )
    return await _in_turn(request, work)


@router.get(
    "/strain-runs/{strain_id}",
    name="getStrainRun",
    summary="Get a strain run",
    response_model=StrainRunDetail,
)
def get_strain_run(strain_id: StrainId, sessions: SessionsDep, response: Response) -> StrainRunDetail:
    """`S<id>`: its form, its job with its messages, and its `strain.h5` (as `listStrainRuns` gives it). 404 for an
    unknown run."""
    response.headers["Cache-Control"] = "no-store"
    return service.get_run(sessions, strain_id)


@router.get(
    "/strain-runs/{strain_id}/map",
    name="getStrainMap",
    summary="Get a strain run's map of one quantity",
    response_model=StrainMap,
)
async def get_strain_map(
    strain_id: StrainId,
    sessions: SessionsDep,
    request: Request,
    response: Response,
    quantity: Annotated[StrainQuantity, Query(description="The quantity to map.")] = "von_mises",
    frame: Annotated[StrainFrame, Query(description="The frame of a tensor component (`exx` to `eyz`).")] = "beamline",
    frame_indices: Annotated[
        str | None, Query(max_length=200_000, description="Only these frames (comma-separated rows).")
    ] = None,
    pattern_indices: Annotated[
        str | None, Query(max_length=200_000, description="Only these pattern ranks (comma-separated).")
    ] = None,
) -> StrainMap | Response:
    """`quantity` of every fit of `S<id>` (those of `frame_indices` and `pattern_indices` only, when given), in file
    row order, with each fit's frame, pattern, position and depth, and the values' range and 5th and 95th
    percentiles. Revalidated by its `ETag` (the file's identity and the query). 404 when the run or its `strain.h5`
    is not there; 409 when lauelab cannot read it; 503 `urn:laueportal:problem:not-responding` when its file system
    does not answer. Two strain reads run at once; while eight wait, a 503 with `Retry-After`."""
    frames, patterns = _indices("frame_indices", frame_indices), _indices("pattern_indices", pattern_indices)
    path = await to_thread.run_sync(partial(service.results_path, sessions, strain_id))
    tag = await to_thread.run_sync(
        partial(service.results_tag, strain_id, path, "map", quantity, frame, frames, patterns)
    )
    if (unchanged := revalidated(request, response, tag)) is not None:
        return unchanged
    work = partial(
        service.read_map, path, quantity=quantity, frame=frame, frame_indices=frames, pattern_indices=patterns
    )
    return await _in_turn(request, work)


@router.get(
    "/strain-runs/{strain_id}/fields",
    name="getStrainFields",
    summary="Get the values a strain run's fits are filtered by",
    response_class=Response,
    response_model=None,
    responses={
        200: {
            "description": "Every fit's values (Arrow, one record batch).",
            "content": {ARROW: {"schema": {"type": "string", "format": "binary"}}},
        }
    },
)
async def get_strain_fields(
    strain_id: StrainId,
    sessions: SessionsDep,
    request: Request,
    response: Response,
    frame: Annotated[
        StrainFrame, Query(description="The frame of the tensor components (`strain:exx` to `strain:eyz`).")
    ] = "beamline",
) -> Response:
    """The values the Color Map's filter steps read from `S<id>`, one record per fit, in file row order:
    `frame_index` and `pattern_index` (int32, the fits' keys), then float64 columns `strain:rms_kept`,
    `strain:rms_all` (degrees), `strain:n_kept`, `strain:condition_number`, `strain:trim_skipped` and
    `strain:converged` (0 or 1), `strain:von_mises`, `strain:max_shear`, `strain:e1`, `strain:e2`, `strain:e3`
    (`e1 >= e2 >= e3`) and the tensor components `strain:exx` to `strain:eyz` in `frame`. Strain is dimensionless,
    as `getStrainMap` gives it; NaN marks a value that is not finite. The schema metadata's `product` is JSON:
    `frame` and `fields`, a list of `{value, label}` in column order. Revalidated by its `ETag`. 404 when the run or
    its `strain.h5` is not there; 409 when lauelab cannot read it; 503 `urn:laueportal:problem:not-responding` when
    its file system does not answer. Two strain reads run at once; while eight wait, a 503 with `Retry-After`."""
    path = await to_thread.run_sync(partial(service.results_path, sessions, strain_id))
    tag = await to_thread.run_sync(partial(service.results_tag, strain_id, path, "fields", frame))
    if (unchanged := revalidated(request, response, tag)) is not None:
        return unchanged
    body = await _in_turn(request, partial(service.read_fields, path, frame=frame))
    if isinstance(body, Response):
        return body
    return Response(body, media_type=ARROW, headers=etag.headers(tag))


@router.get(
    "/strain-runs/{strain_id}/point",
    name="getStrainPoint",
    summary="Get one fit of a strain run",
    response_model=StrainPoint,
)
async def get_strain_point(
    strain_id: StrainId,
    sessions: SessionsDep,
    request: Request,
    response: Response,
    row: Annotated[int | None, Query(ge=0, le=SQLITE_INTEGER_MAX, description="The fit's row.")] = None,
    frame_index: Annotated[int | None, Query(ge=0, le=SQLITE_INTEGER_MAX, description="The parent frame.")] = None,
    pattern_index: Annotated[int | None, Query(ge=0, le=32767, description="The pattern's rank.")] = None,
) -> StrainPoint | Response:
    """One fit of `S<id>`, by its `row` or by its parent `frame_index` and `pattern_index`: its tensors (beamline,
    crystal and sample), principal strains, scalars, diagnostics and reflections. 422 without `row` or both indices; 404 for
    an unknown run or fit, or no `strain.h5`; 409 when lauelab cannot read it; 503 when its file system does not
    answer. Revalidated by its `ETag`."""
    if row is None and (frame_index is None or pattern_index is None):
        raise ProblemError(
            422,
            "Validation failed",
            problems_detail(1),
            errors=[
                ProblemItem(loc=["query", "row"], message="Give row, or frame_index and pattern_index", code="missing")
            ],
        )
    path = await to_thread.run_sync(partial(service.results_path, sessions, strain_id))
    tag = await to_thread.run_sync(
        partial(service.results_tag, strain_id, path, "point", row, frame_index, pattern_index)
    )
    if (unchanged := revalidated(request, response, tag)) is not None:
        return unchanged
    work = partial(service.read_point, path, row=row, frame_index=frame_index, pattern_index=pattern_index)
    return await _in_turn(request, work)
