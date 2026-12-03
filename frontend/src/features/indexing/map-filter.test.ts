import { describe, expect, it } from "vitest"

import type { MapFields, MapProduct } from "@/api"
import { applyPointFilter } from "@/viz"
import {
  clipGuides,
  clipNormal,
  clipPosition,
  fieldsMatch,
  filterRecords,
  keptPairs,
  normalChoices,
  normalWeights,
  passes,
  projectRecords,
  viewPresets,
} from "./map-filter"
import { DEFAULT_MAP, readMap, type ClipSettings } from "./viewer-slices"

/** Five records on a line along z (0 to 4 µm); records 3 and 4 share step 3, record 4 has no pattern. */
function product(): MapProduct {
  return {
    length: 5,
    x: Float64Array.from([0, 0, 0, 0, 0]),
    y: Float64Array.from([1, 1, 1, 1, 1]),
    z: Float64Array.from([0, 1, 2, 3, 4]),
    frameId: [0, 1, 2, 3, 3],
    patternIndex: Int32Array.from([0, 0, 0, 0, -1]),
    step: Int32Array.from([0, 1, 2, 3, 3]),
    colors: { kind: "scalar", values: Float64Array.from([1, 2, 3, 4, NaN]) },
    indexed: Uint8Array.from([1, 1, 1, 1, 0]),
    meta: {
      color: "goodness",
      color_kind: "scalar",
      color_label: "Goodness",
      axes: ["Xlab", "Ylab", "Zlab"],
      axis_labels: ["X lab (um)", "Y lab (um)", "Z lab (um)"],
      spatial_axes: true,
      symmetry: null,
    },
  }
}

function fields(): MapFields {
  return {
    length: 5,
    step: Int32Array.from([0, 1, 2, 3, 3]),
    patternIndex: Int32Array.from([0, 0, 0, 0, -1]),
    fields: [
      { value: "goodness", label: "Goodness" },
      { value: "n_peaks", label: "Peaks" },
    ],
    values: {
      goodness: Float64Array.from([10, 50, 90, 30, NaN]),
      n_peaks: Float64Array.from([5, 8, 12, 9, 9]),
    },
  }
}

const clip = (change: Partial<ClipSettings>): ClipSettings => ({
  ...DEFAULT_MAP.clip,
  ...change,
})

describe("filter steps", () => {
  it("count what each step keeps after the steps above it; NaN never passes", () => {
    const result = filterRecords(
      product(),
      fields(),
      [
        { on: true, field: "goodness", op: "ge", low: 20, high: null },
        { on: false, field: "n_peaks", op: "le", low: null, high: 0 },
        { on: true, field: "n_peaks", op: "in", low: 8, high: 10 },
      ],
      null
    )
    expect(result.stepCounts).toEqual([3, null, 2])
    expect(Array.from(result.keep)).toEqual([0, 1, 0, 1, 0])
    expect(result.kept).toBe(2)
    expect(result.clipCount).toBeNull()
    // The step that is off has no count but leaves the result complete.
    expect(result.complete).toBe(true)
  })

  it("are incomplete while a step that is on has no values (its fields load or failed)", () => {
    const steps = [
      { on: true, field: "goodness", op: "ge", low: 20, high: null },
      { on: true, field: "strain:rms_kept", op: "le", low: null, high: 0.05 },
    ] as const
    const missing = filterRecords(product(), fields(), [...steps], null)
    expect(missing.stepCounts).toEqual([3, null])
    expect(missing.complete).toBe(false)
    const none = filterRecords(product(), null, [...steps], null)
    expect(none.complete).toBe(false)
    const off = filterRecords(
      product(),
      fields(),
      [steps[0], { ...steps[1], on: false }],
      null
    )
    expect(off.complete).toBe(true)
    expect(filterRecords(product(), null, [], null).complete).toBe(true)
  })

  it("keep every record while no bound is typed, NaN included", () => {
    const empty = filterRecords(
      product(),
      fields(),
      [{ on: true, field: "goodness", op: "ge", low: null, high: null }],
      null
    )
    expect(empty.stepCounts).toEqual([5])
  })

  it("let a bound not typed yet pass, and skip a field the product lacks", () => {
    expect(
      passes({ on: true, field: "g", op: "in", low: null, high: 5 }, 3)
    ).toBe(true)
    const result = filterRecords(
      product(),
      fields(),
      [{ on: true, field: "depth", op: "ge", low: 0, high: null }],
      null
    )
    expect(result.stepCounts).toEqual([null])
    expect(result.kept).toBe(5)
  })

  it("apply only to fields that describe the map's records", () => {
    const shifted = fields()
    shifted.step = Int32Array.from([0, 1, 2, 3, 4])
    expect(fieldsMatch(shifted, product())).toBe(false)
    expect(fieldsMatch(fields(), product())).toBe(true)
  })
})

describe("the clip", () => {
  const axes = ["Xlab", "Ylab", "Zlab"]

  it("keeps a slab, a half-space, or the rest when inverted", () => {
    const weights = normalWeights("Zlab", axes) ?? []
    const projection = projectRecords(product(), weights)
    expect(projection.range).toEqual([0, 4])
    const run = (settings: ClipSettings, position: number) =>
      Array.from(
        filterRecords(product(), null, [], {
          settings,
          projection,
          position,
        }).keep
      )
    expect(run(clip({ on: true, thickness: 2 }), 2)).toEqual([0, 1, 1, 1, 0])
    expect(run(clip({ on: true, kind: "half" }), 3)).toEqual([0, 0, 0, 1, 1])
    expect(run(clip({ on: true, kind: "half", invert: true }), 3)).toEqual([
      1, 1, 1, 0, 0,
    ])
  })

  it("offers H and F where the plotted axes make them, with lauelab's signs", () => {
    expect(normalChoices(axes)).toEqual([
      "Xlab",
      "Ylab",
      "Zlab",
      "Hlab",
      "Flab",
    ])
    expect(normalChoices(["X", "H", "depth"])).toEqual(["X", "H", "depth"])
    const f = normalWeights("Flab", axes) ?? []
    expect(f[1]).toBeCloseTo(-Math.SQRT1_2)
    expect(f[2]).toBeCloseTo(Math.SQRT1_2)
    // A normal the axes cannot make falls back to the last plotted axis.
    expect(clipNormal(clip({ normal: "Flab" }), ["X", "H"])).toBe("H")
  })

  it("starts at the middle for another run's position", () => {
    const settings = clip({
      position: { indexingId: 2, normal: "Zlab", value: 3.5 },
    })
    expect(clipPosition(settings, 2, "Zlab", [0, 4])).toBe(3.5)
    expect(clipPosition(settings, 1, "Zlab", [0, 4])).toBe(2)
    // another normal (2D falls back to its own axes) starts at the middle too
    expect(clipPosition(settings, 2, "H", [0, 4])).toBe(2)
  })

  it("is two dashed lines in 2D for a slab, one for a half-space", () => {
    expect(clipGuides([1, 0], "slab", 2, 1)).toEqual([
      { a: 1, b: 0, c: 1.5, dashed: true },
      { a: 1, b: 0, c: 2.5, dashed: true },
    ])
    expect(clipGuides([0, 1], "half", 2, 1)).toEqual([{ a: 0, b: 1, c: 2 }])
  })
})

describe("the kept records", () => {
  it("become the selection's distinct patterns", () => {
    const keep = Uint8Array.from([1, 0, 1, 1, 1])
    expect(keptPairs(product(), keep)).toEqual([
      [0, 0],
      [2, 0],
      [3, 0],
    ])
  })

  it("are drawn faint or hidden", () => {
    const colors = Uint32Array.from([1, 2, 3])
    const keep = Uint8Array.from([1, 0, 1])
    expect(
      Array.from(applyPointFilter(colors, { keep, style: "hide" }).colors)
    ).toEqual([1, 0, 3])
    const dim = applyPointFilter(colors, { keep, style: "dim" })
    expect(dim.colors).toBe(colors)
    expect(Array.from(dim.dimmed ?? [])).toEqual([0, 1, 0])
  })
})

describe("the 3D presets", () => {
  it("look along each axis, and along F with the lab axes", () => {
    const presets = viewPresets(
      ["Xlab", "Ylab", "Zlab"],
      ["X lab", "Y lab", "Z lab"]
    )
    expect(presets.map((p) => p.label)).toEqual([
      "X lab",
      "Y lab",
      "Z lab",
      "⊥ surface",
    ])
    expect(viewPresets(["X", "H", "depth"], ["X", "H", "Depth"])).toHaveLength(
      3
    )
  })
})

describe("the stored settings", () => {
  it("read filter steps and the clip, dropping what is not valid", () => {
    const map = readMap({
      filterSteps: [
        { on: true, field: "goodness", op: "ge", low: 20, high: null },
        { field: "" },
        { field: "n_peaks", op: "nope", low: "x" },
      ],
      clip: {
        on: true,
        kind: "half",
        thickness: -1,
        position: { indexingId: 3, normal: "Zlab", value: 7 },
      },
      filteredStyle: "hide",
      panel: "filter",
    })
    expect(map.filterSteps).toEqual([
      { on: true, field: "goodness", op: "ge", low: 20, high: null },
      { on: true, field: "n_peaks", op: "ge", low: null, high: null },
    ])
    expect(map.clip).toEqual({
      ...DEFAULT_MAP.clip,
      on: true,
      kind: "half",
      position: { indexingId: 3, normal: "Zlab", value: 7 },
    })
    expect(map.filteredStyle).toBe("hide")
    expect(map.panel).toBe("filter")
  })
})
