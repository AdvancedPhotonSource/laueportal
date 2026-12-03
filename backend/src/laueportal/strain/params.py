"""A strain run's parameters (``strain/v1``), frozen in its ``request.json`` and ``strain_run.parameters``.

The strain is lauelab's: the deviatoric Biot stretch, normalized to the reference volume, its principal strains and
its maximum shear (tensor shear). Hydrostatic strain and stress are outside ``strain/v1``. The compute module reads
these keys by name (``strain.compute``; a compute module never imports pydantic).
"""

from __future__ import annotations

import math
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

SCHEMA_ID = "strain/v1"
FIT_PARAMETERS = ("a", "b", "c", "alpha", "beta", "gamma")
"""The order of ``fit_mask``'s digits (lauelab's and Igor's)."""

REFERENCE_CELL_SHAPE = "must be six numbers: a, b, c (nm) and alpha, beta, gamma (degrees)"
REFERENCE_CELL_ANGLES = "angles must lie between 0 and 180 degrees"
REFERENCE_CELL_VOLUME = (
    "angles must make a cell of positive volume: alpha + beta + gamma below 360 degrees and each angle below the "
    "sum of the other two"
)

Coordinates = Literal["beamline", "crystal", "sample"]
PathText = Annotated[str, Field(min_length=1, max_length=4096)]


class StrainParamsV1(BaseModel):
    """A strain run's form."""

    model_config = ConfigDict(extra="forbid", frozen=True, use_attribute_docstrings=True)

    schema_id: Literal["strain/v1"] = SCHEMA_ID
    coordinates: Coordinates = "beamline"
    """The frame of the stored tensor (``tensor_requested``); every file also stores the beamline and crystal ones."""
    patterns: Literal["best", "all"] | Annotated[list[Annotated[int, Field(ge=0, le=32767)]], Field(min_length=1)] = (
        "best"
    )
    """``best``: the first pattern of each frame; ``all``: every pattern; or the pattern ranks to fit."""
    max_residual_deg: Annotated[float | None, Field(gt=0, allow_inf_nan=False)] = 0.5
    """One-pass cutoff: reflections whose angular residual of the fit to all of them exceeds this (degrees) are left
    out of the reported fit; null keeps every reflection."""
    min_reflections: Annotated[int, Field(ge=4, le=10_000)] = 5
    """The fewest reflections the cutoff may leave; with fewer, the fit keeps all of them (``trim_skipped``)."""
    fit_mask: Annotated[str, Field(min_length=6, max_length=6)] = "110111"
    """Six digits, ``1`` for a fitted cell parameter, in a, b, c, alpha, beta, gamma order: at least one fitted and at
    least one length held (the deviatoric fit cannot fix the volume)."""
    reference_cell: (
        Annotated[list[Annotated[float, Field(gt=0, allow_inf_nan=False)]], Field(min_length=6, max_length=6)] | None
    ) = None
    """The unstrained cell ``[a, b, c, alpha, beta, gamma]`` (nm, degrees) instead of the crystal file's; null: the
    crystal file's."""
    depth_um: Annotated[float | None, Field(allow_inf_nan=False)] = None
    """A sample depth (µm) for Refine 1; null: each frame's stored depth. A run always uses the stored depths."""
    geometry_path: PathText | None = None
    """A geometry file instead of the one the indexing results embed."""
    crystal_path: PathText | None = None
    """A crystal file instead of the indexing run's."""
    label: Annotated[str | None, Field(max_length=120)] = None

    @field_validator("fit_mask")
    @classmethod
    def _fit_mask(cls, value: str) -> str:
        if set(value) - {"0", "1"}:
            raise ValueError("must be six digits 0 or 1 (a, b, c, alpha, beta, gamma)")
        if "1" not in value:
            raise ValueError("must fit at least one cell parameter")
        if value[:3] == "111":
            raise ValueError("must hold at least one of a, b, c")
        return value

    @field_validator("patterns")
    @classmethod
    def _patterns(cls, value: str | list[int]) -> str | list[int]:
        if isinstance(value, list) and len(set(value)) != len(value):
            raise ValueError("pattern ranks must be unique")
        return value

    @field_validator("reference_cell", mode="before")
    @classmethod
    def _reference_cell_shape(cls, value: object) -> object:
        # Pydantic's own messages ("Input should be a valid list") do not say what the field holds.
        # A boolean is not a number here, though pydantic's lax mode would read true as 1.0.
        if value is not None and (
            not isinstance(value, list | tuple) or len(value) != 6 or any(isinstance(x, bool) for x in value)
        ):
            raise ValueError(REFERENCE_CELL_SHAPE)
        return value

    @field_validator("reference_cell")
    @classmethod
    def _reference_cell(cls, value: list[float] | None) -> list[float] | None:
        if value is None:
            return None
        angles = value[3:]
        if not all(0 < angle < 180 for angle in angles):
            raise ValueError(REFERENCE_CELL_ANGLES)
        # The angles make a cell exactly when their sum is below 360 degrees and each is below the sum of the other
        # two. These are checked in degrees: at a flat cell (80, 80, 160) the metric's determinant over (abc)^2 is zero
        # in exact arithmetic but can round to a small positive float. The determinant is checked as well.
        alpha, beta, gamma = angles
        triangle = alpha + beta > gamma and beta + gamma > alpha and gamma + alpha > beta
        ca, cb, cg = (math.cos(math.radians(angle)) for angle in angles)
        determinant = 1 - ca * ca - cb * cb - cg * cg + 2 * ca * cb * cg
        if not triangle or alpha + beta + gamma >= 360 or determinant <= 0:
            raise ValueError(REFERENCE_CELL_VOLUME)
        return value

    @field_validator("label")
    @classmethod
    def _label(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        if not value.isprintable():
            raise ValueError("must be printable text")
        return value or None
