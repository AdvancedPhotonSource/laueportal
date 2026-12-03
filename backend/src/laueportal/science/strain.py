"""Strain through lauelab (``lauelab.strain``): the refiner a strain run and Refine 1 build, the patterns a run would
fit, and the reads of a strain-results file (format version 2, ``StrainDataset``): its summary, one quantity of every
fit for the map, and one fit's details.

Strain values are dimensionless (deviatoric, tensor shear); residuals are degrees; ``e1 >= e2 >= e3`` are the
principal strains. NaN (a fit that did not converge, a missing depth) is ``None`` in what these functions return.
Every read here is h5py's: call them after the path's check (``files.probe``), in the request's thread.
"""

from __future__ import annotations

import dataclasses
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, cast
from xml.etree.ElementTree import ParseError

import h5py
import numpy as np
from lauelab.indexing import Cell, InputError, load_crystal
from lauelab.strain import StrainDataset, StrainRefiner, StrainResult

from laueportal.science.cache import FileIdentity, file_identity

FRAMES = ("beamline", "crystal", "sample")
"""The frames a map's tensor components are read in."""
COMPONENTS = {"exx": (0, 0), "eyy": (1, 1), "ezz": (2, 2), "exy": (0, 1), "exz": (0, 2), "eyz": (1, 2)}
QUANTITIES: dict[str, tuple[str, bool]] = {
    "von_mises": ("", False),
    "max_shear": ("", False),
    "e1": ("", True),
    "e2": ("", True),
    "e3": ("", True),
    **{name: ("", True) for name in COMPONENTS},
    "rms_kept": ("deg", False),
    "rms_all": ("deg", False),
    "n_kept": ("", False),
    "trim_skipped": ("", False),
}
"""Each map quantity's unit (``""``: dimensionless or a count) and whether it is signed (a diverging colour scale)."""
READ_ERRORS = (InputError, OSError, KeyError, ValueError, TypeError, ParseError)
"""What a file that is not a readable strain-results (or indexing-results) file raises."""


class StrainReadError(Exception):
    """A file lauelab cannot read as the strain or indexing results it should be."""


def _number(value: Any) -> float | None:
    value = float(value)
    return value if math.isfinite(value) else None


def _count(dataset: StrainDataset) -> int:
    """The file's fits (``StrainDataset.__len__``, untyped in lauelab)."""
    return int(np.asarray(dataset.frame_index).shape[0])


def _array(file: h5py.File, name: str) -> np.ndarray:
    return np.asarray(cast(h5py.Dataset, file[name])[...])


def _clean(array: np.ndarray) -> list[Any]:
    if array.ndim == 0:
        return _number(array)  # type: ignore[return-value]
    return [_clean(item) for item in array]


# ---------------------------------------------------------------------------
# The refiner (a strain run's and Refine 1's)


def reference(crystal_path: str | None, reference_cell: Sequence[float] | None) -> Any:
    """The unstrained reference: the crystal file's crystal, its cell replaced by ``reference_cell`` (nm, degrees)
    when one is given; the cell alone without a crystal file."""
    crystal = load_crystal(crystal_path) if crystal_path else None
    if reference_cell is None:
        if crystal is None:
            raise InputError("a strain fit needs a crystal file or a reference cell")
        return crystal
    cell = Cell(*(float(value) for value in reference_cell), unit="nm")
    return cell if crystal is None else dataclasses.replace(crystal, cell=cell)


def make_refiner(inputs: Mapping[str, Any], parameters: Mapping[str, Any]) -> StrainRefiner:
    """lauelab's refiner for a ``strain/v1`` form (``parameters``) and its resolved files (``inputs``:
    ``crystal_path``, ``geometry_path``, each optional)."""
    max_residual = parameters.get("max_residual_deg")
    return StrainRefiner(
        reference(inputs.get("crystal_path"), parameters.get("reference_cell")),
        geometry=inputs.get("geometry_path") or None,
        fit=parameters.get("fit_mask", "110111"),
        coordinates=parameters.get("coordinates", "beamline"),
        max_residual_deg=max_residual,
        min_reflections=parameters.get("min_reflections") if max_residual is not None else None,
    )


def selection(parameters: Mapping[str, Any]) -> str | tuple[int, ...]:
    """``refine_scan``'s ``patterns``: ``best``, ``all`` or the ranks."""
    value = parameters.get("patterns", "best")
    return value if isinstance(value, str) else tuple(int(rank) for rank in value)


def count_fits(source_h5: str, patterns: str | Sequence[int]) -> int:
    """How many patterns of an indexing-results file a run with ``patterns`` fits (``best``: the frames with a
    pattern)."""
    try:
        with h5py.File(source_h5, "r") as file:
            if patterns == "best":
                return int(np.count_nonzero(_array(file, "frames/n_patterns") > 0))
            ranks = _array(file, "patterns/rank")
    except READ_ERRORS as error:
        raise StrainReadError(f"{type(error).__name__}: {error}") from error
    if patterns == "all":
        return len(ranks)
    return int(np.isin(ranks, list(patterns)).sum())


# ---------------------------------------------------------------------------
# A strain-results file


@dataclass(frozen=True)
class StrainFileSummary:
    n_fits: int
    n_converged: int
    n_failed: int
    n_trim_skipped: int
    coordinates: str
    fit_mask: str
    max_residual_deg: float | None
    min_reflections: int | None
    median_rms_kept_deg: float | None
    median_von_mises: float | None
    has_depth: bool
    reference_cell: list[float | None]


def _open(path: str) -> StrainDataset:
    try:
        return StrainDataset.open(path)
    except READ_ERRORS as error:
        raise StrainReadError(f"{type(error).__name__}: {error}") from error


def _median(values: np.ndarray) -> float | None:
    finite = values[np.isfinite(values)]
    return float(np.median(finite)) if finite.size else None


@lru_cache(maxsize=64)
def _summary(identity: FileIdentity) -> StrainFileSummary:
    with _open(identity.path) as dataset:
        success = np.asarray(dataset.success)
        return StrainFileSummary(
            n_fits=_count(dataset),
            n_converged=int(success.sum()),
            n_failed=int((~success).sum()),
            n_trim_skipped=int(np.asarray(dataset.trim_skipped).sum()),
            coordinates=str(dataset.coordinates),
            fit_mask=dataset.fit["fit_mask"],
            max_residual_deg=dataset.fit["max_residual_deg"],
            min_reflections=dataset.fit["min_reflections"],
            median_rms_kept_deg=_median(np.asarray(dataset.rms_kept_error_deg)[success]),
            median_von_mises=_median(np.asarray(dataset.von_mises_strain)),
            has_depth=bool(np.isfinite(dataset.depths).any()),
            reference_cell=_clean(np.asarray(dataset.reference_cell)),
        )


def inspect_strain_file(path: str, *, identity: FileIdentity | None = None) -> StrainFileSummary:
    """The file's counts, settings and medians, kept by the file's identity (a file replaced is read again).
    Callers in API requests pass an ``identity`` computed inside ``files.probe.bounded``."""
    if identity is None:
        try:
            identity = file_identity(path)
        except OSError as error:
            raise StrainReadError(f"{type(error).__name__}: {error}") from error
    return _summary(identity)


@dataclass(frozen=True)
class StrainMap:
    """One quantity of the selected fits, in file row order, with the fits' positions."""

    quantity: str
    frame: str
    unit: str
    signed: bool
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
    n_total: int


def _quantity(dataset: StrainDataset, quantity: str, frame: str) -> np.ndarray:
    if quantity in COMPONENTS:
        i, j = COMPONENTS[quantity]
        return np.asarray(dataset.tensors(frame))[:, i, j]
    if quantity in ("e1", "e2", "e3"):  # lauelab's principal strains are [min, mid, max]
        return np.asarray(dataset.principal_strains)[:, 3 - int(quantity[1])]
    columns = {
        "von_mises": lambda: dataset.von_mises_strain,
        "max_shear": lambda: dataset.max_shear_strain,
        "rms_kept": lambda: dataset.rms_kept_error_deg,
        "rms_all": lambda: dataset.rms_error_deg,
        "n_kept": lambda: dataset.n_reflections_kept,
        "trim_skipped": lambda: dataset.trim_skipped,
    }
    return np.asarray(columns[quantity](), dtype=float)


def read_strain_map(
    path: str,
    *,
    quantity: str,
    frame: str = "beamline",
    frame_indices: Sequence[int] | None = None,
    pattern_indices: Sequence[int] | None = None,
) -> StrainMap:
    """``quantity`` (``QUANTITIES``; a tensor component in ``frame``) of each fit, those of ``frame_indices`` and
    ``pattern_indices`` only when given, from whole-column reads."""
    if quantity not in QUANTITIES or frame not in FRAMES:
        raise ValueError(f"unknown quantity {quantity!r} or frame {frame!r}")
    with _open(path) as dataset:
        try:
            values = _quantity(dataset, quantity, frame)
            frames = np.asarray(dataset.frame_index)
            ranks = np.asarray(dataset.pattern_index)
            keep = np.ones(_count(dataset), dtype=bool)
            if frame_indices is not None:
                keep &= np.isin(frames, list(frame_indices))
            if pattern_indices is not None:
                keep &= np.isin(ranks, list(pattern_indices))
            positions = np.asarray(dataset.sample_positions, dtype=float)[keep]
            depths = np.asarray(dataset.depths, dtype=float)[keep]
            converged = np.asarray(dataset.success)[keep]
            trimmed = np.asarray(dataset.trim_skipped)[keep]
            source_rows = np.asarray(dataset.source_pattern_row)[keep]
        except READ_ERRORS as error:
            raise StrainReadError(f"{type(error).__name__}: {error}") from error
    values = values[keep]
    finite = values[np.isfinite(values)]
    unit, signed = QUANTITIES[quantity]
    low, high, p5, p95 = (
        (float(finite.min()), float(finite.max()), *(float(v) for v in np.percentile(finite, (5, 95))))
        if finite.size
        else (None, None, None, None)
    )
    return StrainMap(
        quantity=quantity,
        frame=frame,
        unit=unit,
        signed=signed,
        row=np.flatnonzero(keep).tolist(),
        frame_index=frames[keep].tolist(),
        pattern_index=ranks[keep].tolist(),
        source_pattern_row=source_rows.tolist(),
        x=_clean(positions[:, 0]),
        y=_clean(positions[:, 1]),
        z=_clean(positions[:, 2]),
        depth=_clean(depths),
        values=_clean(values),
        converged=converged.tolist(),
        trim_skipped=trimmed.tolist(),
        min=low,
        max=high,
        p5=p5,
        p95=p95,
        n_valid=int(finite.size),
        n_total=_count(dataset),
    )


FIELDS: tuple[tuple[str, str], ...] = (
    ("rms_kept", "RMS Kept (deg)"),
    ("rms_all", "RMS All (deg)"),
    ("n_kept", "Kept Reflections"),
    ("condition_number", "Condition Number"),
    ("trim_skipped", "Trim Skipped"),
    ("converged", "Converged"),
    ("von_mises", "Von Mises"),
    ("max_shear", "Max Shear"),
    ("e1", "e1 (max)"),
    ("e2", "e2 (mid)"),
    ("e3", "e3 (min)"),
    *((name, name) for name in COMPONENTS),
)
"""The fields product's quantities, in column order (each column is ``strain:<name>``), with their labels."""
FIELD_PREFIX = "strain:"


def strain_fields_stream(path: str, *, frame: str = "beamline") -> bytes:
    """Every fit's filterable values as Arrow, in file row order: ``frame_index`` and ``pattern_index`` (int32, the
    fits' keys), then a float64 column ``strain:<name>`` per ``FIELDS`` entry, the tensor components in ``frame``.
    Strain is dimensionless and residuals are degrees, as ``read_strain_map`` gives them; ``trim_skipped`` and
    ``converged`` are 0 or 1. NaN marks a value that is not finite (a fit that did not converge). The schema
    metadata's ``product`` is JSON: ``frame`` and ``fields``, a list of ``{"value", "label"}`` in column order."""
    # The strain run's compute module imports this module: pyarrow and lauelab's visualization load only here.
    from laueportal.science.products import arrow_stream

    if frame not in FRAMES:
        raise ValueError(f"unknown frame {frame!r}")
    with _open(path) as dataset:
        try:
            columns: dict[str, Any] = {
                "frame_index": np.asarray(dataset.frame_index, dtype=np.int32),
                "pattern_index": np.asarray(dataset.pattern_index, dtype=np.int32),
            }
            # The tensors (transformed for a derived frame such as ``sample``) and the principal strains are read
            # once, and their components sliced from them.
            tensors = np.asarray(dataset.tensors(frame), dtype=np.float64)
            principal = np.asarray(dataset.principal_strains, dtype=np.float64)  # [min, mid, max]
            derived: dict[str, Any] = {
                "condition_number": dataset.condition_number,
                "converged": dataset.success,
                # lauelab's ``max_shear_strain``: half the principal strains' range.
                "max_shear": 0.5 * (principal[:, 2] - principal[:, 0]),
                **{f"e{k}": principal[:, 3 - k] for k in (1, 2, 3)},
                **{name: tensors[:, i, j] for name, (i, j) in COMPONENTS.items()},
            }
            for name, _ in FIELDS:
                source = derived[name] if name in derived else _quantity(dataset, name, frame)
                values = np.asarray(source, dtype=np.float64)
                columns[FIELD_PREFIX + name] = np.where(np.isfinite(values), values, np.nan)
        except READ_ERRORS as error:
            raise StrainReadError(f"{type(error).__name__}: {error}") from error
    fields = [{"value": FIELD_PREFIX + name, "label": label} for name, label in FIELDS]
    return arrow_stream(columns, {"frame": frame, "fields": fields})


# ---------------------------------------------------------------------------
# One fit's details


def point_details(
    result: StrainResult, *, row: int | None, frame_index: int, position: np.ndarray | None = None
) -> dict[str, Any]:
    """A fit's tensors (beamline and crystal), principal strains, scalars, diagnostics and reflections."""
    table = result.reflections.columns
    hkl = np.column_stack([table["h"], table["k"], table["l"]]).astype(int)
    kept = np.asarray(table["kept"], dtype=bool)
    reflections = [
        {
            "peak_index": int(table["peak_index"][i]),
            "hkl": hkl[i].tolist(),
            "measured_xy": _clean(np.array([table["measured_x_px"][i], table["measured_y_px"][i]])),
            "predicted_xy": _clean(np.array([table["predicted_x_px"][i], table["predicted_y_px"][i]])),
            "angular_residual_deg": _number(table["angular_residual_deg"][i]),
            "initial_angular_residual_deg": _number(table["initial_angular_residual_deg"][i]),
            "predicted_energy_kev": _number(table["predicted_energy_kev"][i]),
            "kept": bool(kept[i]),
        }
        for i in range(len(kept))
    ]
    principal = np.asarray(result.principal_strains, dtype=float)[::-1]  # e1 >= e2 >= e3
    frame_id = result.frame_id
    return {
        "row": row,
        "frame_index": frame_index,
        "pattern_index": int(result.pattern_index),
        "frame_id": None if frame_id is None else str(frame_id),
        "position": None if position is None else _clean(np.asarray(position, dtype=float)),
        "status": result.status,
        "message": result.message,
        "coordinates": result.coordinates,
        "fit_mask": result.fit_mask,
        "tensor_beamline": _clean(np.asarray(result.tensor_in("beamline"))),
        "tensor_crystal": _clean(np.asarray(result.tensor_in("crystal"))),
        "tensor_sample": _clean(np.asarray(result.tensor_in("sample"))),
        "principal_strains": _clean(principal),
        "max_shear_strain": _number(result.max_shear_strain),
        "von_mises_strain": _number(result.von_mises_strain),
        "cell_parameters": _clean(np.asarray(result.cell_parameters)),
        "rms_error_deg": _number(result.rms_error_deg),
        "rms_kept_error_deg": _number(result.rms_kept_error_deg),
        "condition_number": _number(result.condition_number),
        "n_reflections_input": int(result.n_reflections_input),
        "n_reflections_kept": int(result.n_reflections_kept),
        "trim_skipped": bool(result.trim_skipped),
        "reflections": reflections,
    }


def read_strain_point(
    path: str, *, row: int | None = None, frame_index: int | None = None, pattern_index: int | None = None
) -> dict[str, Any] | None:
    """One fit's details, by its file ``row`` or by its parent ``frame_index`` and ``pattern_index``; None when the
    file has no such fit."""
    with _open(path) as dataset:
        try:
            if row is None:
                matches = np.flatnonzero(
                    (np.asarray(dataset.frame_index) == frame_index)
                    & (np.asarray(dataset.pattern_index) == pattern_index)
                )
                if not matches.size:
                    return None
                row = int(matches[0])
            if not 0 <= row < _count(dataset):
                return None
            result = dataset.result(row)
            frame = int(dataset.frame_index[row])
            position = np.asarray(dataset.sample_positions)[row]
        except READ_ERRORS as error:
            raise StrainReadError(f"{type(error).__name__}: {error}") from error
    return point_details(result, row=row, frame_index=frame, position=position)


def refine_single_pattern(
    source_h5: str,
    *,
    frame_index: int,
    pattern_index: int,
    inputs: Mapping[str, Any],
    parameters: Mapping[str, Any],
) -> dict[str, Any] | None:
    """Refine one pattern of an indexing-results file now (Refine 1: nothing is written), as a strain run would with
    the same form, and its ``depth_um`` when given; its details as ``read_strain_point``'s. None when the file has no
    such frame or pattern."""
    try:
        with h5py.File(source_h5, "r") as file:
            frame_ids = cast(h5py.Dataset, file["frames/frame_ids"])
            if not 0 <= frame_index < frame_ids.shape[0]:
                return None
            frame_id = frame_ids[frame_index]
            n_patterns = int(cast(h5py.Dataset, file["frames/n_patterns"])[frame_index])
            position = np.asarray(cast(h5py.Dataset, file["frames/sample_positions"])[frame_index], dtype=float)
        if not 0 <= pattern_index < n_patterns:
            return None
        frame_id = frame_id.decode() if isinstance(frame_id, bytes) else np.asarray(frame_id).item()
        result = make_refiner(inputs, parameters).refine(
            Path(source_h5), frame_id=frame_id, pattern=pattern_index, depth=parameters.get("depth_um")
        )
    except READ_ERRORS as error:
        raise StrainReadError(f"{type(error).__name__}: {error}") from error
    return point_details(result, row=None, frame_index=frame_index, position=position)
