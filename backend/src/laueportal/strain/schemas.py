"""API schemas of the strain domain: a strain run, its validation, its map and one fit's details. The names are part of
the contract (Orval type names).

Strain values are dimensionless (deviatoric, tensor shear); residuals and angles are degrees; positions µm. ``e1 >=
e2 >= e3`` are the principal strains. A value that is not finite (a fit that did not converge) is null.
"""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from laueportal.core.problems import ProblemItem
from laueportal.jobs.schemas import RunStatus, StrainFitProgress
from laueportal.strain.params import StrainParamsV1

StrainQuantity = Literal[
    "von_mises",
    "max_shear",
    "e1",
    "e2",
    "e3",
    "exx",
    "eyy",
    "ezz",
    "exy",
    "exz",
    "eyz",
    "rms_kept",
    "rms_all",
    "n_kept",
    "trim_skipped",
]
"""A map's quantity (``science.strain.QUANTITIES``)."""
StrainFrame = Literal["beamline", "crystal", "sample"]
"""The frame of a map's tensor component (``science.strain.FRAMES``)."""


class _ApiModel(BaseModel):
    model_config = ConfigDict(use_attribute_docstrings=True)


class StrainArtifactState(StrEnum):
    """A strain run's ``strain.h5``: ``ready`` (written and readable), ``writing`` (its run is queued or running),
    ``missing`` (its run ended without it), ``unreadable`` (lauelab refuses it), ``not_responding`` (its file system
    does not answer)."""

    READY = "ready"
    WRITING = "writing"
    MISSING = "missing"
    UNREADABLE = "unreadable"
    NOT_RESPONDING = "not_responding"


class StrainSummary(_ApiModel):
    """A strain-results file's counts, settings and medians."""

    n_fits: int
    n_converged: int
    n_failed: int
    """Fits that did not converge."""
    n_trim_skipped: int
    """Fits whose cutoff would have left too few reflections, so they kept all of them."""
    coordinates: str
    fit_mask: str
    max_residual_deg: float | None
    min_reflections: int | None
    median_rms_kept_deg: float | None
    median_von_mises: float | None
    has_depth: bool
    reference_cell: list[float | None]
    """a, b, c (nm), alpha, beta, gamma (degrees)."""
    quantities: list[str]
    frames: list[str]


class StrainArtifact(_ApiModel):
    state: StrainArtifactState
    path: str | None
    detail: str | None = None
    """Why it is unreadable or not responding."""
    summary: StrainSummary | None = None
    """Only when ``ready``."""


class StrainJob(_ApiModel):
    """A strain run's job."""

    job_id: int
    status: RunStatus
    phase: str | None
    n_inputs: int
    n_succeeded: int
    n_failed: int
    submit_time: datetime | None
    start_time: datetime | None
    finish_time: datetime | None
    message: str | None
    """The last line of its messages."""
    held: bool
    """Queued while a live run is open: it waits for the live session to end."""


class StrainRunItem(_ApiModel):
    """A strain run ``S<id>``."""

    strain_id: int
    label: str
    """``S<id>``."""
    indexing_id: int
    scan_number: int | None
    name: str | None
    """The user's label."""
    parameters: dict[str, Any] | None
    """The run's ``strain/v1`` form."""
    job: StrainJob
    artifact: StrainArtifact
    fit_progress: StrainFitProgress | None = None
    """Live fit counts while the run is fitting or finishing its results."""


class StrainRunList(_ApiModel):
    runs: list[StrainRunItem]
    """Newest first."""


class StrainRunDetail(StrainRunItem):
    messages: str | None
    """The job's messages, one line per event."""


class StrainValidation(_ApiModel):
    valid: bool
    errors: list[ProblemItem]
    warnings: list[ProblemItem]
    estimated_fits: int | None
    """The patterns a run would fit; null when the results cannot be read."""


class StrainRefineOneRequest(_ApiModel):
    """Refine 1: one pattern of the indexing results, refined now with the form's values (nothing is stored)."""

    parameters: StrainParamsV1 = Field(default_factory=StrainParamsV1)
    frame_index: Annotated[int, Field(ge=0)]
    """The frame's row in the indexing results."""
    pattern_index: Annotated[int, Field(ge=0, le=32767)]
    """The pattern's rank in its frame."""


class StrainReflection(_ApiModel):
    peak_index: int
    hkl: list[int]
    measured_xy: list[float | None]
    """Pixels."""
    predicted_xy: list[float | None]
    angular_residual_deg: float | None
    initial_angular_residual_deg: float | None
    """The residual of the fit to all reflections, which the cutoff compares; null without a cutoff."""
    predicted_energy_kev: float | None
    kept: bool
    """In the reported fit."""


class StrainPoint(_ApiModel):
    """One fit's details."""

    row: int | None
    """Its row in the strain-results file; null for Refine 1."""
    frame_index: int
    pattern_index: int
    frame_id: str | None
    position: list[float | None] | None
    """The frame's sample position (µm)."""
    status: str
    """``converged``, ``insufficient_support``, ``ill_conditioned``, ``nonconverged`` or ``invalid_input``."""
    message: str
    coordinates: str
    fit_mask: str
    tensor_beamline: list[list[float | None]]
    tensor_crystal: list[list[float | None]]
    tensor_sample: list[list[float | None]]
    principal_strains: list[float | None]
    """``e1 >= e2 >= e3``."""
    max_shear_strain: float | None
    von_mises_strain: float | None
    cell_parameters: list[float | None]
    """The fitted cell, normalized to the reference volume: a, b, c (nm), alpha, beta, gamma (degrees)."""
    rms_error_deg: float | None
    rms_kept_error_deg: float | None
    condition_number: float | None
    n_reflections_input: int
    n_reflections_kept: int
    trim_skipped: bool
    reflections: list[StrainReflection]


class StrainMap(_ApiModel):
    """One quantity of every selected fit, in file row order (parallel arrays)."""

    quantity: str
    frame: str
    """The frame of a tensor component."""
    unit: str
    """``deg`` for residuals; empty for strain (dimensionless) and counts."""
    signed: bool
    """A diverging scale (tensor components and principal strains)."""
    row: list[int]
    frame_index: list[int]
    pattern_index: list[int]
    source_pattern_row: list[int]
    x: list[float | None]
    y: list[float | None]
    z: list[float | None]
    depth: list[float | None]
    values: list[float | None]
    converged: list[bool]
    trim_skipped: list[bool]
    min: float | None
    max: float | None
    p5: float | None
    p95: float | None
    n_valid: int
    """Fits with a finite value."""
    n_total: int
    """Fits in the file."""
