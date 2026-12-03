"""A strain run's filter fields (``GET /strain-runs/{id}/fields``, ``science.strain.strain_fields_stream``): its Arrow
columns in file row order, values as the map gives them, the principal strains in order, the tensor components in each
frame, NaN for a failed fit, its entity tag and its errors."""

from __future__ import annotations

import json
import math
import shutil
from pathlib import Path
from typing import Any

import h5py
import numpy as np
import pyarrow as pa
import pytest
from lauelab.strain import StrainDataset

from laueportal.core import etag
from laueportal.jobs.state import JobStatus
from laueportal.science import strain as science
from tests.strain.conftest import Portal

API = "/api/v1"
ARROW = "application/vnd.apache.arrow.stream"
QUALITY = ("rms_kept", "rms_all", "n_kept", "condition_number", "trim_skipped", "converged")
STRAIN = ("von_mises", "max_shear", "e1", "e2", "e3")
COMPONENTS = ("exx", "eyy", "ezz", "exy", "exz", "eyz")
MAPPED = ("rms_kept", "rms_all", "n_kept", "trim_skipped", *STRAIN)
"""The fields that are also map quantities (``getStrainMap``)."""


def _table(body: bytes) -> pa.Table:
    return pa.ipc.open_stream(body).read_all()


def _product(table: pa.Table) -> dict[str, Any]:
    return json.loads(table.schema.metadata[b"product"])


def _column(table: pa.Table, name: str) -> np.ndarray:
    return table.column(name).to_numpy()


def _fields(portal: Portal, **params: str) -> pa.Table:
    response = portal.client.get(f"{API}/strain-runs/1/fields", params=params)
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == ARROW
    return _table(response.content)


def _map(portal: Portal, quantity: str, frame: str = "beamline") -> list[float | None]:
    response = portal.client.get(f"{API}/strain-runs/1/map", params={"quantity": quantity, "frame": frame})
    assert response.status_code == 200, response.text
    return response.json()["values"]


def _same(column: np.ndarray, values: list[float | None]) -> bool:
    expected = np.array([math.nan if value is None else value for value in values], dtype=np.float64)
    return bool(np.allclose(column, expected, equal_nan=True, rtol=0, atol=0))


def test_the_fields_are_every_fit_s_keys_and_values_in_file_row_order(portal: Portal, strain_h5: Path) -> None:
    portal.parent()
    portal.strain_run(1, strain_h5)
    table = _fields(portal)
    product = _product(table)
    names = [f"strain:{name}" for name in (*QUALITY, *STRAIN, *COMPONENTS)]

    assert table.column_names == ["frame_index", "pattern_index", *names]
    assert (table.schema.field("frame_index").type, table.schema.field("pattern_index").type) == (pa.int32(),) * 2
    assert all(table.schema.field(name).type == pa.float64() for name in names)
    assert product["frame"] == "beamline"
    assert [field["value"] for field in product["fields"]] == names
    assert all(field["label"] for field in product["fields"])
    assert _column(table, "frame_index").tolist() == [0, 1, 3]
    assert _column(table, "pattern_index").tolist() == [0, 0, 0]
    # The values are the map's, unscaled: strain dimensionless, residuals in degrees.
    for name in MAPPED:
        assert _same(_column(table, f"strain:{name}"), _map(portal, name)), name
    assert _column(table, "strain:converged").tolist() == [1.0, 1.0, 1.0]
    assert set(_column(table, "strain:trim_skipped").tolist()) <= {0.0, 1.0}
    assert np.all(np.isfinite(_column(table, "strain:condition_number")))
    assert np.all(_column(table, "strain:von_mises") < 0.1)  # dimensionless, not ×10⁻³


def test_the_principal_strains_are_in_order_and_the_max_shear_is_half_their_range(
    portal: Portal, strain_h5: Path
) -> None:
    portal.parent()
    portal.strain_run(1, strain_h5)
    table = _fields(portal)
    e1, e2, e3 = (_column(table, f"strain:e{k}") for k in (1, 2, 3))

    assert np.all(e1 >= e2) and np.all(e2 >= e3)
    assert np.allclose(_column(table, "strain:max_shear"), 0.5 * (e1 - e3))


@pytest.mark.parametrize("frame", ["beamline", "crystal", "sample"])
def test_the_tensor_components_are_in_the_frame_asked_for(portal: Portal, strain_h5: Path, frame: str) -> None:
    portal.parent()
    portal.strain_run(1, strain_h5)
    table = _fields(portal, frame=frame)

    assert _product(table)["frame"] == frame
    for name in COMPONENTS:
        assert _same(_column(table, f"strain:{name}"), _map(portal, name, frame)), (frame, name)
    # The invariants do not depend on the frame.
    assert _same(_column(table, "strain:von_mises"), _map(portal, "von_mises"))


def test_the_beamline_and_crystal_components_differ(portal: Portal, strain_h5: Path) -> None:
    portal.parent()
    portal.strain_run(1, strain_h5)
    beamline, crystal = _fields(portal), _fields(portal, frame="crystal")
    stack = lambda table: np.stack([_column(table, f"strain:{name}") for name in COMPONENTS])  # noqa: E731

    assert not np.allclose(stack(beamline), stack(crystal))


def test_a_failed_fit_has_nan_strain_and_an_unavailable_condition_number_is_nan(
    portal: Portal, strain_h5: Path
) -> None:
    """Row 1 made a failed fit (status ``nonconverged``, NaN strain as lauelab writes it, an infinite condition
    number): its values are NaN, its ``converged`` 0, the other rows unchanged."""
    failed = portal.data / "failed.h5"
    shutil.copy(strain_h5, failed)
    with h5py.File(failed, "r+") as h5:
        results: Any = h5["results"]
        results["status"][1] = 3  # nonconverged
        for name in ("principal_strains", "von_mises_strain", "tensor_beamline", "tensor_crystal"):
            results[name][1] = np.nan
        results["condition_number"][1] = np.inf
    portal.parent()
    portal.strain_run(1, failed)
    table = _fields(portal)

    assert _column(table, "strain:converged").tolist() == [1.0, 0.0, 1.0]
    for name in ("condition_number", *STRAIN, *COMPONENTS):
        values = _column(table, f"strain:{name}")
        assert math.isnan(values[1]) and np.all(np.isfinite(values[[0, 2]])), name


def test_the_fields_are_revalidated_by_their_entity_tag_per_frame(portal: Portal, strain_h5: Path) -> None:
    portal.parent()
    portal.strain_run(1, strain_h5)
    url = f"{API}/strain-runs/1/fields"
    first = portal.client.get(url)
    unchanged = portal.client.get(url, headers={"If-None-Match": first.headers["ETag"]})
    crystal = portal.client.get(url, params={"frame": "crystal"}, headers={"If-None-Match": first.headers["ETag"]})

    assert first.status_code == 200 and first.headers["Cache-Control"] == etag.REVALIDATE
    assert (unchanged.status_code, unchanged.content) == (304, b"")
    assert crystal.status_code == 200 and crystal.headers["ETag"] != first.headers["ETag"]


def test_the_fields_of_a_missing_unknown_or_unreadable_file(portal: Portal, strain_h5: Path) -> None:
    portal.parent()
    garbage = portal.data / "garbage.h5"
    garbage.write_bytes(b"not hdf5")
    portal.strain_run(1, strain_h5)
    portal.strain_run(2, portal.data / "never-written.h5", status=JobStatus.FAILED)
    portal.strain_run(3, garbage)

    assert portal.client.get(f"{API}/strain-runs/2/fields").status_code == 404
    assert portal.client.get(f"{API}/strain-runs/3/fields").status_code == 409
    assert portal.client.get(f"{API}/strain-runs/9/fields").status_code == 404
    bad = portal.client.get(f"{API}/strain-runs/1/fields", params={"frame": "xhf"})
    assert (bad.status_code, bad.json()["errors"][0]["loc"]) == (422, ["query", "frame"])


def test_the_stream_refuses_an_unknown_frame(strain_h5: Path) -> None:
    with pytest.raises(ValueError, match="unknown frame"):
        science.strain_fields_stream(str(strain_h5), frame="xhf")


def test_the_stream_reads_the_tensors_and_principal_strains_once(
    strain_h5: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The six components come from one ``tensors(frame)`` call (a derived frame such as ``sample`` is transformed
    on every call), the three principal strains from one ``principal_strains`` read."""
    calls: list[str] = []
    tensors = StrainDataset.tensors
    principal = StrainDataset.principal_strains

    def counted_tensors(self: StrainDataset, coordinates: str = "beamline") -> Any:
        calls.append(f"tensors:{coordinates}")
        return tensors(self, coordinates)

    def counted_principal(self: StrainDataset) -> Any:
        calls.append("principal_strains")
        return principal.fget(self)  # type: ignore[union-attr]

    monkeypatch.setattr(StrainDataset, "tensors", counted_tensors)
    monkeypatch.setattr(StrainDataset, "principal_strains", property(counted_principal))
    table = _table(science.strain_fields_stream(str(strain_h5), frame="sample"))

    assert calls.count("tensors:sample") == 1 and [c for c in calls if c.startswith("tensors")] == ["tensors:sample"]
    assert calls.count("principal_strains") == 1
    assert table.num_rows == 3
