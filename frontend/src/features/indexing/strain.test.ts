import { describe, expect, it } from "vitest"

import { ApiError, type StrainMap, type StrainRunItem } from "@/api"
import {
  colorbarSettings,
  distributionOf,
  resolveRange,
  symmetricRange,
} from "@/viz"
import {
  activeStrainRun,
  artifactText,
  canRunStrain,
  DEFAULT_STRAIN_FORM,
  formatDegrees,
  formatStrain,
  isReadyRun,
  issueText,
  joinStrainToMap,
  QUANTITY_GROUPS,
  QUANTITY_LABELS,
  quantityInfo,
  quantityTitle,
  runsRefetchInterval,
  runText,
  settingsText,
  stepFitOf,
  STRAIN_POLL_MS,
  STRAIN_QUANTITIES,
  strainRange,
  strainRequest,
  strainScale,
  toggleFitMask,
} from "./strain"
import { searchPatch, validateIndexingSearch, viewOf } from "./viewer-search"
import { DEFAULT_STRAIN, readStrain, strainColorbar } from "./viewer-slices"

function strainMap(change: Partial<StrainMap> = {}): StrainMap {
  return {
    quantity: "exx",
    frame: "beamline",
    unit: "",
    signed: true,
    row: [0, 1, 2],
    frame_index: [0, 1, 3],
    pattern_index: [0, 0, 0],
    source_pattern_row: [0, 1, 2],
    x: [0, 10, 20],
    y: [5, 5, 5],
    z: [1, 2, 7],
    depth: [null, null, null],
    values: [-0.002, null, 0.001],
    converged: [true, false, true],
    trim_skipped: [false, false, true],
    min: -0.002,
    max: 0.001,
    p5: -0.0019,
    p95: 0.0009,
    n_valid: 2,
    n_total: 3,
    ...change,
  }
}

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
  n_trim_skipped: 1,
  quantities: [],
  reference_cell: [],
}

function strainRun(
  strainId: number,
  status: StrainRunItem["job"]["status"],
  artifact: StrainRunItem["artifact"] = { state: "writing", path: null }
): StrainRunItem {
  return {
    strain_id: strainId,
    label: `S${String(strainId)}`,
    name: null,
    indexing_id: 70,
    scan_number: null,
    parameters: null,
    artifact,
    job: {
      job_id: 100 + strainId,
      status,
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

describe("the strain quantities", () => {
  it("groups and labels every quantity the API maps, once", () => {
    const grouped = QUANTITY_GROUPS.flatMap((group) => group.quantities)
    expect([...grouped].sort()).toEqual([...STRAIN_QUANTITIES].sort())
    expect(Object.keys(QUANTITY_LABELS).sort()).toEqual(
      [...STRAIN_QUANTITIES].sort()
    )
    // The principal strains as the API orders them: e1 >= e2 >= e3.
    expect(QUANTITY_LABELS.e1).toBe("ε₁ (max)")
    expect(QUANTITY_LABELS.e3).toBe("ε₃ (min)")
  })

  it("draws signed strain diverging, the rest sequential, strain in ×10⁻³", () => {
    expect(quantityInfo("exy")).toEqual({
      signed: true,
      tensor: true,
      scale: 1e3,
      unit: "×10⁻³",
      colormap: "rdbu_r",
      defaultAuto: "p5-95",
    })
    expect(quantityInfo("e2")).toMatchObject({ signed: true, tensor: false })
    expect(quantityInfo("von_mises")).toMatchObject({
      signed: false,
      scale: 1e3,
      colormap: "viridis",
    })
    expect(quantityInfo("rms_kept")).toMatchObject({
      signed: false,
      scale: 1,
      unit: "°",
      defaultAuto: "minmax",
    })
    expect(quantityInfo("trim_skipped")).toMatchObject({ unit: "", scale: 1 })
    expect(quantityTitle("max_shear")).toBe("Max Shear (γ_max) ×10⁻³")
    // A tensor component names the frame of the map drawn; the others have none.
    expect(quantityTitle("exy", "crystal")).toBe("εxy ×10⁻³ (Crystal)")
    expect(quantityTitle("exy")).toBe("εxy ×10⁻³")
    expect(quantityTitle("e3", "crystal")).toBe("ε₃ (min) ×10⁻³")
    expect(quantityTitle("n_kept")).toBe("Kept Reflections")
  })

  it("formats strain in ×10⁻³ and angles in degrees", () => {
    expect(formatStrain(0.0012346)).toBe("1.235")
    expect(formatStrain(-0.0000001)).toBe("0.000")
    expect(formatStrain(null)).toBe("—")
    expect(formatStrain(NaN)).toBe("—")
    expect(formatDegrees(0.01234)).toBe("0.0123")
    expect(formatDegrees(null)).toBe("—")
  })
})

describe("a strain map on the Color Map's records", () => {
  it("joins each record to its step and pattern's fit, the rest NaN and non-indexed", () => {
    const map = strainMap({
      row: [10, 11, 12, 13],
      frame_index: [0, 1, 1, 3],
      pattern_index: [0, 1, 0, 0],
      values: [-0.002, 0.003, null, 0.001],
      converged: [true, true, false, true],
      trim_skipped: [false, true, false, false],
    })
    // Records: step 0 p0, step 1 p0, step 1 p1, step 2 p0 (no fit), step 3 without a pattern.
    const join = joinStrainToMap(map, {
      step: [0, 1, 1, 2, 3],
      patternIndex: [0, 0, 1, 0, -1],
    })
    expect(Array.from(join.values)).toEqual([-2, NaN, 3, NaN, NaN])
    expect(Array.from(join.indexed)).toEqual([1, 0, 1, 0, 0])
    expect(Array.from(join.fitIndexByRecord)).toEqual([0, 2, 1, -1, -1])
    expect(join.matchedFits).toBe(3)
    // Every fit by step, in pattern order, whether or not the map has its record.
    expect(join.fitsByStep.get(1)).toEqual([
      {
        index: 2,
        row: 12,
        patternIndex: 0,
        converged: false,
        trimSkipped: false,
      },
      {
        index: 1,
        row: 11,
        patternIndex: 1,
        converged: true,
        trimSkipped: true,
      },
    ])
    expect(join.fitsByStep.get(3)?.map((fit) => fit.row)).toEqual([13])
    expect(join.fitsByStep.has(2)).toBe(false)
  })

  it("scales counts by 1 and leaves a record without a fit unmatched", () => {
    const join = joinStrainToMap(
      strainMap({ quantity: "n_kept", values: [7, 8, 9] }),
      { step: [3, 4], patternIndex: [0, 0] }
    )
    expect(Array.from(join.values)).toEqual([9, NaN])
    expect(join.matchedFits).toBe(1)
  })

  it("shows the clicked pattern's fit, else the step's first", () => {
    const fits = joinStrainToMap(
      strainMap({ frame_index: [5, 5, 5], pattern_index: [2, 0, 1] }),
      { step: [], patternIndex: [] }
    ).fitsByStep.get(5)
    expect(fits?.map((fit) => fit.patternIndex)).toEqual([0, 1, 2])
    expect(stepFitOf(fits ?? [], 2)?.row).toBe(0)
    expect(stepFitOf(fits ?? [], 7)?.patternIndex).toBe(0)
    expect(stepFitOf(fits ?? [], null)?.patternIndex).toBe(0)
    expect(stepFitOf([], 0)).toBeNull()
  })
})

describe("the colour range", () => {
  it("centres a signed quantity's automatic range on 0", () => {
    expect(symmetricRange([-2, 1])).toEqual([-2, 2])
    expect(symmetricRange([0.5, 3])).toEqual([-3, 3])
    expect(symmetricRange([0, 0])).toEqual([-1, 1])
    const dist = distributionOf(Float64Array.from([-2, 0, 1]))
    expect(strainRange(colorbarSettings("minmax"), dist, true)).toEqual([-2, 2])
    expect(strainRange(colorbarSettings("minmax"), dist, false)).toEqual([
      -2, 1,
    ])
    // A range the user set applies as given.
    const manual = {
      ...colorbarSettings("minmax"),
      auto: null,
      min: -1,
      max: 3,
    }
    expect(strainRange(manual, dist, true)).toEqual([-1, 3])
  })

  it("colours a signed quantity on the linear scale only, the others on the colorbar's", () => {
    const gamma = {
      ...colorbarSettings("p5-95"),
      scale: "gamma" as const,
      gamma: 2,
    }
    expect(strainScale(gamma, true)).toEqual({ kind: "linear", gamma: 2 })
    expect(strainScale(gamma, false)).toEqual({ kind: "gamma", gamma: 2 })
    const log = { ...colorbarSettings("minmax"), scale: "log" as const }
    const negative = distributionOf(Float64Array.from([-3, -2, -1]))
    // A stored log scale neither drops ε₃'s negative values nor moves 0 off the middle.
    expect(strainRange(log, negative, true)).toEqual([-3, 3])
    expect(strainScale(log, true).kind).toBe("linear")
  })

  it("resolves the range the symmetric ColorBar shows, an all-negative ε₃ included", () => {
    const negative = distributionOf(Float64Array.from([-3, -2, -1]))
    const settings = colorbarSettings("minmax")
    expect(strainRange(settings, negative, true)).toEqual([-3, 3])
    expect(strainRange(settings, negative, true)).toEqual(
      resolveRange(settings, negative, true)
    )
    const p595 = colorbarSettings("p5-95")
    expect(strainRange(p595, negative, true)).toEqual(
      resolveRange(p595, negative, true)
    )
  })
})

describe("the runs", () => {
  const runs = [strainRun(3, "running"), strainRun(2, "finished")]

  it("shows the URL's run, else the newest ready one, else the newest", () => {
    const ready = strainRun(2, "finished", {
      state: "ready",
      path: "/s/strain.h5",
      summary: SUMMARY,
    })
    const withReady = [strainRun(3, "running"), ready]
    expect(isReadyRun(ready)).toBe(true)
    expect(isReadyRun(withReady[0] as StrainRunItem)).toBe(false)
    expect(activeStrainRun(withReady, 3)?.strain_id).toBe(3)
    expect(activeStrainRun(withReady, undefined)?.strain_id).toBe(2)
    expect(activeStrainRun(withReady, 99)?.strain_id).toBe(2)
    expect(activeStrainRun(runs, undefined)?.strain_id).toBe(3)
    expect(activeStrainRun([], undefined)).toBeNull()
  })

  it("names a run and why its map cannot be shown", () => {
    expect(runText({ ...strainRun(4, "finished"), name: "grain A" })).toBe(
      "S4 · grain A"
    )
    expect(runText(strainRun(4, "finished"))).toBe("S4")
    expect(artifactText(strainRun(3, "running"))).toBe("S3: Running")
    expect(
      artifactText(strainRun(3, "failed", { state: "missing", path: null }))
    ).toBe("S3 has no strain.h5")
    expect(
      artifactText(
        strainRun(3, "finished", { state: "ready", path: "", summary: SUMMARY })
      )
    ).toBeNull()
  })

  it("writes a run's settings as one line", () => {
    expect(
      settingsText({
        schema_id: "strain/v1",
        patterns: "best",
        max_residual_deg: 0.5,
        fit_mask: "110111",
        coordinates: "beamline",
      })
    ).toBe("best · 0.5° · 110111 · beamline")
    expect(
      settingsText({
        patterns: [0, 2],
        max_residual_deg: null,
        coordinates: "crystal",
      })
    ).toBe("patterns 0,2 · no cutoff · crystal")
    expect(settingsText(null)).toBe("—")
  })

  it("polls while a run is queued or running, backs off after failures, stops for a gone run", () => {
    expect(runsRefetchInterval(runs, null, 0)).toBe(STRAIN_POLL_MS)
    expect(runsRefetchInterval([strainRun(2, "finished")], null, 0)).toBe(false)
    expect(runsRefetchInterval(runs, new Error("x"), 2)).toBe(20_000)
    expect(runsRefetchInterval(runs, new ApiError(404, "Not Found"), 1)).toBe(
      false
    )
  })
})

describe("the run form", () => {
  it("sends the defaults, a blank cutoff as none, and leaves blank overrides out", () => {
    expect(strainRequest(DEFAULT_STRAIN_FORM)).toEqual({
      coordinates: "beamline",
      patterns: "best",
      max_residual_deg: 0.5,
      min_reflections: 5,
      fit_mask: "110111",
    })
    expect(
      strainRequest({
        ...DEFAULT_STRAIN_FORM,
        label: " grain A ",
        maxResidual: "",
        referenceCell: "0.352, 0.352 0.352, 90, 90, 90",
        crystalPath: "/data/Ni.xml",
      })
    ).toEqual({
      coordinates: "beamline",
      patterns: "best",
      max_residual_deg: null,
      min_reflections: 5,
      fit_mask: "110111",
      label: "grain A",
      reference_cell: [0.352, 0.352, 0.352, 90, 90, 90],
      crystal_path: "/data/Ni.xml",
    })
  })

  it("sends a value that does not parse as typed, and a depth for Refine 1 alone", () => {
    const body = strainRequest(
      {
        ...DEFAULT_STRAIN_FORM,
        minReflections: "five",
        referenceCell: "0.35, 90",
      },
      " -12.5 "
    )
    expect(body).toMatchObject({
      min_reflections: "five",
      reference_cell: "0.35, 90",
      depth_um: -12.5,
    })
    expect(strainRequest(DEFAULT_STRAIN_FORM, "")).not.toHaveProperty(
      "depth_um"
    )
  })

  it("runs only after a successful, current, valid check without errors", () => {
    const ok = {
      creating: false,
      checking: false,
      checkedCurrent: true,
      placeholder: false,
      paused: false,
      checkSucceeded: true,
      valid: true,
      errors: 0,
    }
    expect(canRunStrain(ok)).toBe(true)
    for (const blocked of [
      { creating: true },
      { checking: true },
      { checkedCurrent: false },
      // An earlier check's valid report, kept while this one runs.
      { placeholder: true },
      // Offline: the check waits.
      { paused: true },
      { checkSucceeded: false },
      { valid: undefined },
      { valid: false },
      { errors: 1 },
    ]) {
      expect(canRunStrain({ ...ok, ...blocked }), JSON.stringify(blocked)).toBe(
        false
      )
    }
  })

  it("switches one digit of the fit mask", () => {
    expect(toggleFitMask("110111", 2)).toBe("111111")
    expect(toggleFitMask("110111", 0)).toBe("010111")
  })

  it("names an issue's field by its label", () => {
    expect(
      issueText({
        loc: ["body", "fit_mask"],
        message: "must hold at least one of a, b, c",
        code: "value_error",
      })
    ).toBe("Fit mask: must hold at least one of a, b, c")
    expect(
      issueText({ loc: ["indexing_id"], message: "No results", code: "x" })
    ).toBe("No results")
  })
})

describe("the strain URL and settings", () => {
  it("opens the Color Map's Strain colour or the Strain tab on a run and writes no default", () => {
    const map = validateIndexingSearch({
      tab: "map",
      color: "strain",
      strain: "2",
    })
    expect(map).toMatchObject({ tab: "map", color: "strain", strain: 2 })
    expect(viewOf(map)).toMatchObject({ color: "strain", strain: 2 })
    expect(searchPatch({ color: "strain" })).toEqual({ color: "strain" })
    expect(validateIndexingSearch({ color: "strains" }).color).toBeUndefined()
    const search = validateIndexingSearch({ tab: "strain", strain: "3" })
    expect(search).toMatchObject({ tab: "strain", strain: 3 })
    expect(viewOf(search)).toMatchObject({ tab: "strain", strain: 3 })
    expect(validateIndexingSearch({ strain: "-1" }).strain).toBeUndefined()
    expect(searchPatch({ strain: 4 })).toEqual({ strain: 4 })
    expect(searchPatch({ strain: undefined })).toEqual({ strain: undefined })
  })

  it("reads stored settings field by field, defaults for the rest", () => {
    expect(readStrain(undefined)).toEqual(DEFAULT_STRAIN)
    const read = readStrain({
      quantity: "e3",
      frame: "sample",
      // The earlier shared-filter switch, stored by an older version: ignored.
      shareFilter: true,
      colorbars: {
        e3: { auto: null, min: -1, max: 1, scale: "linear", gamma: 1 },
        unknown: { auto: "minmax" },
      },
    })
    expect(read).toMatchObject({ quantity: "e3", frame: "sample" })
    expect(read).not.toHaveProperty("shareFilter")
    expect(readStrain({ frame: "unknown" }).frame).toBe("beamline")
    expect(Object.keys(read.colorbars)).toEqual(["e3"])
    expect(strainColorbar(read, "e3")).toMatchObject({ min: -1, max: 1 })
    expect(strainColorbar(read, "von_mises").auto).toBe("p5-95")
    expect(strainColorbar(read, "rms_all").auto).toBe("minmax")
  })
})
