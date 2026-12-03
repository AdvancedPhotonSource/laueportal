import { describe, expect, it } from "vitest"

import type {
  MapFields,
  MapProduct,
  StrainFields,
  StrainRunItem,
  StrainSummary,
} from "@/api"
import { filterRecords } from "./map-filter"
import {
  isStrainField,
  joinStrainFieldsToMap,
  mergeMapFields,
  resolveStrainRuns,
  STRAIN_FIELD_NAMES,
  strainFieldGroup,
  strainFieldLabel,
  strainFieldsWanted,
  strainFilterFields,
} from "./strain"

/**
 * Five records: steps 0, 1, 1 (patterns 0 and 1), 2 (pattern 0, not refined) and 3 (a frame-only
 * record, pattern -1).
 */
const RECORDS = {
  step: Int32Array.from([0, 1, 1, 2, 3]),
  patternIndex: Int32Array.from([0, 0, 1, 0, -1]),
}

function product(): MapProduct {
  return {
    length: 5,
    x: Float64Array.from([0, 1, 2, 3, 4]),
    y: Float64Array.from([0, 0, 0, 0, 0]),
    z: null,
    frameId: [0, 1, 1, 2, 3],
    ...RECORDS,
    colors: {
      kind: "rgb",
      r: new Uint8Array(5),
      g: new Uint8Array(5),
      b: new Uint8Array(5),
    },
    indexed: Uint8Array.from([1, 1, 1, 1, 0]),
    meta: {
      color: "cubic_ipf",
      color_kind: "rgb",
      color_label: "Cubic IPF",
      axes: ["X", "Y"],
      axis_labels: ["X (um)", "Y (um)"],
      spatial_axes: true,
      symmetry: null,
    },
  }
}

/** Three fits in file row order (step 1's pattern 1 first), the frame's tensor components. */
function strainFields(frame: StrainFields["frame"] = "beamline"): StrainFields {
  return {
    length: 3,
    frameIndex: Int32Array.from([1, 0, 1]),
    patternIndex: Int32Array.from([1, 0, 0]),
    frame,
    fields: [
      { value: "strain:rms_kept", label: "RMS Kept (deg)" },
      { value: "strain:converged", label: "Converged" },
      { value: "strain:von_mises", label: "Von Mises" },
      { value: "strain:exy", label: "exy" },
    ],
    values: {
      "strain:rms_kept": Float64Array.from([0.03, 0.01, 0.02]),
      "strain:converged": Float64Array.from([1, 1, 0]),
      "strain:von_mises": Float64Array.from([2.6e-4, 1e-4, NaN]),
      "strain:exy": Float64Array.from([-1e-4, 5e-5, NaN]),
    },
  }
}

function indexingFields(): MapFields {
  return {
    length: 5,
    ...RECORDS,
    fields: [{ value: "goodness", label: "Goodness" }],
    values: { goodness: Float64Array.from([10, 50, 90, 30, NaN]) },
  }
}

const values = (fields: MapFields | null, name: string) => [
  ...(fields?.values[name] ?? []),
]

describe("a strain run's filter fields on the Color Map's records", () => {
  it("join each record to its fit by step and pattern; NaN without one", () => {
    const joined = joinStrainFieldsToMap(strainFields(), RECORDS, "beamline")
    expect(joined.length).toBe(5)
    expect([...joined.step]).toEqual([0, 1, 1, 2, 3])
    expect(values(joined, "strain:rms_kept")).toEqual([
      0.01,
      0.02,
      0.03,
      NaN,
      NaN,
    ])
    expect(values(joined, "strain:converged")).toEqual([1, 0, 1, NaN, NaN])
    expect(joined.tensorFrame).toBe("beamline")
  })

  it("show strain in ×10⁻³, residuals, counts and flags as given", () => {
    const joined = joinStrainFieldsToMap(strainFields(), RECORDS, "beamline")
    const vonMises = values(joined, "strain:von_mises")
    expect(vonMises[0]).toBeCloseTo(0.1, 12)
    expect(vonMises[1]).toBeNaN()
    expect(vonMises[2]).toBeCloseTo(0.26, 12)
    expect(values(joined, "strain:exy")[0]).toBeCloseTo(0.05, 12)
    expect(values(joined, "strain:exy")[2]).toBeCloseTo(-0.1, 12)
    expect(values(joined, "strain:rms_kept")[0]).toBe(0.01)
  })

  it("leave out another frame's tensor components, never read as the chosen frame's", () => {
    const joined = joinStrainFieldsToMap(
      strainFields("beamline"),
      RECORDS,
      "crystal"
    )
    expect(joined.fields.map((field) => field.value)).toEqual([
      "strain:rms_kept",
      "strain:converged",
      "strain:von_mises",
    ])
    expect(joined.values["strain:exy"]).toBeUndefined()
    expect(joined.tensorFrame).toBeNull()
  })

  it("merge after the map's own fields, or stand alone", () => {
    const joined = joinStrainFieldsToMap(strainFields(), RECORDS, "beamline")
    const merged = mergeMapFields(indexingFields(), joined)
    expect(merged?.fields.map((field) => field.value)).toEqual([
      "goodness",
      "strain:rms_kept",
      "strain:converged",
      "strain:von_mises",
      "strain:exy",
    ])
    expect(values(merged, "goodness")).toEqual([10, 50, 90, 30, NaN])
    expect(mergeMapFields(null, joined)).toBe(joined)
    const indexing = indexingFields()
    expect(mergeMapFields(indexing, null)).toBe(indexing)
    expect(mergeMapFields(null, null)).toBeNull()
  })

  it("filter by indexing and strain steps in order, each count after the steps above", () => {
    const fields = mergeMapFields(
      indexingFields(),
      joinStrainFieldsToMap(strainFields(), RECORDS, "beamline")
    )
    const result = filterRecords(
      product(),
      fields,
      [
        { on: true, field: "goodness", op: "ge", low: 20, high: null },
        {
          on: true,
          field: "strain:rms_kept",
          op: "le",
          low: null,
          high: 0.025,
        },
        { on: false, field: "strain:converged", op: "ge", low: 1, high: null },
        // ×10⁻³: 0.2 keeps step 1's pattern 1 (0.26) only.
        { on: true, field: "strain:von_mises", op: "ge", low: 0.2, high: null },
      ],
      null
    )
    // goodness ≥ 20 keeps records 1, 2, 3; RMS kept ≤ 0.025 keeps 1 (record 2 is 0.03, 3 has no fit).
    expect(result.stepCounts).toEqual([3, 1, null, 0])
    expect(result.kept).toBe(0)
    const vonMises = filterRecords(
      product(),
      fields,
      [{ on: true, field: "strain:von_mises", op: "ge", low: 0.2, high: null }],
      null
    )
    expect([...vonMises.keep]).toEqual([0, 0, 1, 0, 0])
  })

  it("apply no strain step while there are no strain fields (its count is —)", () => {
    const result = filterRecords(
      product(),
      indexingFields(),
      [{ on: true, field: "strain:rms_kept", op: "le", low: null, high: 0.01 }],
      null
    )
    expect(result.stepCounts).toEqual([null])
    expect(result.kept).toBe(5)
  })
})

describe("the strain fields' names", () => {
  it("name each field as the filter shows it, a tensor component with its frame", () => {
    expect(STRAIN_FIELD_NAMES.every(isStrainField)).toBe(true)
    expect(isStrainField("goodness")).toBe(false)
    expect(strainFieldLabel("strain:rms_kept", "beamline")).toBe("RMS Kept (°)")
    expect(strainFieldLabel("strain:e3", "beamline")).toBe("ε₃ (min)")
    expect(strainFieldLabel("strain:exy", "crystal")).toBe("εxy (Crystal)")
    expect(strainFieldLabel("goodness", "beamline")).toBeNull()
    expect(strainFieldGroup("strain:condition_number")).toBe("quality")
    expect(strainFieldGroup("strain:max_shear")).toBe("strain")
    expect(strainFieldGroup("strain:eyz")).toBe("tensor")
    expect(strainFieldGroup("X")).toBeNull()
  })
})

const SUMMARY = {
  coordinates: "beamline",
  fit_mask: "110111",
  frames: ["beamline", "crystal"],
  has_depth: false,
  max_residual_deg: 0.5,
  median_rms_kept_deg: 0.01,
  median_von_mises: 0.001,
  min_reflections: 5,
  n_converged: 3,
  n_failed: 0,
  n_fits: 3,
  n_trim_skipped: 0,
  quantities: [],
  reference_cell: [],
} as unknown as StrainSummary

/** `S<id>` of I1: finished with its file ready, or queued with none yet. */
function run(strainId: number, ready: boolean): StrainRunItem {
  return {
    strain_id: strainId,
    label: `S${String(strainId)}`,
    name: null,
    indexing_id: 1,
    scan_number: null,
    parameters: null,
    artifact: ready
      ? { state: "ready", path: "/runs/strain.h5", summary: SUMMARY }
      : { state: "writing", path: null },
    job: {
      job_id: 100 + strainId,
      status: ready ? "finished" : "queued",
      phase: null,
      held: false,
      message: null,
      n_inputs: 1,
      n_succeeded: 0,
      n_failed: 0,
      submit_time: null,
      start_time: null,
      finish_time: null,
    },
  }
}

const NONE = { colour: false, panel: false, filter: false }

describe("the strain runs the Color Map reads, and the one its URL names", () => {
  // Newest first: S3 queued, S2 and S1 ready.
  const runs = [run(3, false), run(2, true), run(1, true)]

  it("reads nothing and writes nothing while the runs load", () => {
    expect(resolveStrainRuns(undefined, 3, { ...NONE, filter: true })).toEqual({
      active: null,
      filterRun: null,
      urlRun: undefined,
    })
  })

  it("replaces a URL run this indexing run does not have, for each use", () => {
    for (const use of [
      { ...NONE, colour: true },
      { ...NONE, panel: true },
      { ...NONE, filter: true },
    ]) {
      const resolved = resolveStrainRuns(runs, 99, use)
      expect(resolved.active?.strain_id).toBe(2) // the newest ready run
      expect(resolved.filterRun?.strain_id).toBe(2)
      expect(resolved.urlRun).toBe(2)
    }
    // Unused, the URL is left alone.
    expect(resolveStrainRuns(runs, 99, NONE).urlRun).toBeUndefined()
  })

  it("filters an Indexing colour by the newest ready run beside a queued one, and the URL names it", () => {
    const resolved = resolveStrainRuns(runs, 3, { ...NONE, filter: true })
    expect(resolved.active?.strain_id).toBe(3)
    expect(resolved.filterRun?.strain_id).toBe(2)
    expect(resolved.urlRun).toBe(2)
    // Once the URL names it, all three agree and nothing is written again.
    const settled = resolveStrainRuns(runs, 2, { ...NONE, filter: true })
    expect([settled.active?.strain_id, settled.filterRun?.strain_id]).toEqual([
      2, 2,
    ])
    expect(settled.urlRun).toBeUndefined()
  })

  it("shows the URL's queued run in the Strain colour, its steps reading no other run's fields", () => {
    const resolved = resolveStrainRuns(runs, 3, {
      colour: true,
      panel: false,
      filter: true,
    })
    expect(resolved.active?.strain_id).toBe(3)
    expect(resolved.filterRun).toBeNull()
    expect(resolved.urlRun).toBeUndefined()
  })

  it("names the run in use when the URL names none", () => {
    expect(
      resolveStrainRuns(runs, undefined, { ...NONE, colour: true }).urlRun
    ).toBe(2)
    expect(
      resolveStrainRuns(runs, undefined, { ...NONE, panel: true }).urlRun
    ).toBe(2)
    expect(
      resolveStrainRuns(runs, undefined, { ...NONE, filter: true }).urlRun
    ).toBe(2)
    expect(resolveStrainRuns(runs, undefined, NONE).urlRun).toBeUndefined()
    // The panel on a queued URL run keeps it (it shows the run's state).
    expect(
      resolveStrainRuns(runs, 3, { ...NONE, panel: true }).urlRun
    ).toBeUndefined()
  })
})

describe("when the strain fields are read and joined", () => {
  const on = { on: true, field: "strain:rms_kept" }
  const off = { on: false, field: "strain:rms_kept" }

  it("only while the Clip & Filter tab is open or a strain step is on", () => {
    expect(strainFieldsWanted([off], false)).toBe(false)
    expect(strainFieldsWanted([{ on: true, field: "goodness" }], false)).toBe(
      false
    )
    expect(strainFieldsWanted([on], false)).toBe(true)
    expect(strainFieldsWanted([off], true)).toBe(true)
  })

  it("joins cached fields only while wanted", () => {
    const cached = strainFields()
    expect(
      strainFilterFields(
        cached,
        RECORDS,
        "beamline",
        strainFieldsWanted([off], false)
      )
    ).toBeNull()
    expect(
      strainFilterFields(cached, RECORDS, "beamline", true)?.fields.length
    ).toBe(4)
    expect(strainFilterFields(undefined, RECORDS, "beamline", true)).toBeNull()
  })
})
