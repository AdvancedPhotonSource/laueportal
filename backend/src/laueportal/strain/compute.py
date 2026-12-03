"""The strain run's compute (kind ``strain``): lauelab's ``StrainRefiner.refine_scan`` over the indexing run's results
file, in ``RunRequest.workers`` processes (``[strain] workers``), into the run's ``strain.h5`` (format version 2).

The run has one input, the results file (``inputs.jsonl``); ``request.json`` names it (``inputs.source_h5``), the
crystal file (``inputs.crystal_path``: the form's or the indexing run's; none with a ``reference_cell`` alone) and an
optional geometry file (``inputs.geometry_path``; none: the one the results embed), and the form (``request``,
``strain/v1``; the refiner is ``science.strain.make_refiner``'s). The fitted patterns' count is logged every tenth of
them. A stop (``RunHooks.should_stop``) withdraws the patterns not started and writes nothing. The written file is
opened again (``StrainDataset.open`` checks its layout) before the run reports it. This module reads ``request.json`` by
name and never imports pydantic, the database or the settings (import contracts 3 and 3b).
"""

from __future__ import annotations

import os
from collections.abc import Iterable
from typing import Any

from lauelab.indexing import InputError
from lauelab.strain import StrainDataset

from laueportal.core.provenance import library_provenance
from laueportal.jobs.contract import RunHooks, RunOutcome, RunRequest, register_compute_function
from laueportal.jobs.rundir import ManifestEntry
from laueportal.science.strain import make_refiner, selection

STRAIN_KIND = "strain"
ENGINE = "lauelab.strain"
PROGRESS_STEPS = 10
"""How many times a run logs its fitted patterns' count."""


def run_strain(request: RunRequest, entries: Iterable[ManifestEntry], hooks: RunHooks) -> RunOutcome:
    inputs = request.document["inputs"]
    source = inputs["source_h5"]
    output = os.path.join(request.output["directory"], request.output["output_h5"])
    logged = 0

    def progress(completed: int, total: int) -> None:
        nonlocal logged
        step = completed * PROGRESS_STEPS // max(total, 1)
        if step > logged:
            logged = step
            hooks.log(f"Fitted {completed} of {total} patterns")

    hooks.log(f"Fitting the patterns of {source} in {request.workers} worker process(es)")
    patterns: Any = selection(request.parameters)  # lauelab's untyped "best" default reads as str
    scan = make_refiner(inputs, request.parameters).refine_scan(
        source,
        output=output,
        patterns=patterns,
        workers=request.workers,
        on_progress=progress,
        should_stop=hooks.should_stop,
    )
    provenance = {**library_provenance(ENGINE), "workers": request.workers}
    if scan.stopped:
        return RunOutcome(0, 0, stopped=True, provenance=provenance)
    hooks.report_progress(succeeded=1, failed=0)
    try:
        with StrainDataset.open(output) as dataset:
            fits, converged = int(dataset.success.shape[0]), int(dataset.success.sum())
    except (InputError, OSError) as error:
        return RunOutcome(1, 0, validation_error=f"{type(error).__name__}: {error}", provenance=provenance)
    return RunOutcome(
        1,
        0,
        artifacts={"strain": output},
        provenance=provenance,
        summary=f"{fits} patterns fitted, {converged} converged",
    )


register_compute_function(STRAIN_KIND, run_strain)
