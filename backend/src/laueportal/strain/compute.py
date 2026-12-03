"""The strain run's compute (kind ``strain``): lauelab's ``StrainRefiner.refine_scan`` over the indexing run's results
file, in ``RunRequest.workers`` processes (``[strain] workers``), into the run's ``strain.h5`` (format version 2).

The run has one input, the results file (``inputs.jsonl``); ``request.json`` names it (``inputs.source_h5``), the
crystal file (``inputs.crystal_path``: the form's or the indexing run's; none with a ``reference_cell`` alone) and an
optional geometry file (``inputs.geometry_path``; none: the one the results embed), and the form (``request``,
``strain/v1``; the refiner is ``science.strain.make_refiner``'s). The fitted patterns' count is logged every tenth of
them and published separately for the portal's progress display. A stop (``RunHooks.should_stop``) withdraws the
patterns not started and writes no strain results. The written file is opened again (``StrainDataset.open`` checks
its layout) before the run reports it. This module reads ``request.json`` by name and never imports pydantic, the
database or the settings (import contracts 3 and 3b).
"""

from __future__ import annotations

import os
from collections.abc import Iterable
from time import monotonic
from typing import Any

from lauelab.indexing import InputError
from lauelab.strain import StrainDataset

from laueportal.core.provenance import library_provenance
from laueportal.jobs.contract import RunHooks, RunOutcome, RunRequest, register_compute_function
from laueportal.jobs.rundir import ManifestEntry, write_json_file
from laueportal.science.strain import make_refiner, selection
from laueportal.strain import FIT_PROGRESS_FILENAME

STRAIN_KIND = "strain"
ENGINE = "lauelab.strain"
PROGRESS_STEPS = 10
"""How many times a run logs its fitted patterns' count."""
FIT_PROGRESS_INTERVAL_SECONDS = 5


def run_strain(request: RunRequest, entries: Iterable[ManifestEntry], hooks: RunHooks) -> RunOutcome:
    inputs = request.document["inputs"]
    source = inputs["source_h5"]
    output = os.path.join(request.output["directory"], request.output["output_h5"])
    progress_path = os.path.join(request.output["directory"], FIT_PROGRESS_FILENAME)
    logged = 0
    last_published: float | None = None
    warned = False

    def progress(completed: int, total: int) -> None:
        nonlocal logged, last_published, warned
        step = completed * PROGRESS_STEPS // max(total, 1)
        if step > logged:
            logged = step
            hooks.log(f"Fitted {completed} of {total} patterns")
        now = monotonic()
        if completed != total and last_published is not None and now - last_published < FIT_PROGRESS_INTERVAL_SECONDS:
            return
        last_published = now
        try:
            write_json_file(progress_path, {"completed": completed, "total": total}, overwrite=True)
        except OSError as error:
            if not warned:
                hooks.log(f"Could not publish strain fit progress: {error}")
                warned = True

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
