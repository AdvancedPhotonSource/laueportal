import { afterEach, describe, expect, it } from "vitest"

import type { MapProduct } from "@/api"
import { ThemeProvider } from "@/app/ThemeProvider"
import { resetIndexingViewerStore } from "@/test/indexing"
import { byRole, cleanup, click, render, stubMatchMedia } from "@/test/render"
import { createSelectionStore } from "@/viz"
import { FilterBar, INCOMPLETE_FILTER, type MapFilter } from "./ColorMapTab"
import { filterRecords } from "./map-filter"
import type { FilterStep } from "./viewer-slices"

/** Three records of steps 0, 1, 2, each with pattern 0. */
function product(): MapProduct {
  return {
    length: 3,
    x: Float64Array.from([0, 1, 2]),
    y: Float64Array.from([0, 0, 0]),
    z: null,
    frameId: [0, 1, 2],
    step: Int32Array.from([0, 1, 2]),
    patternIndex: Int32Array.from([0, 0, 0]),
    colors: { kind: "scalar", values: Float64Array.from([1, 2, 3]) },
    indexed: Uint8Array.from([1, 1, 1]),
    meta: {
      color: "goodness",
      color_kind: "scalar",
      color_label: "Goodness",
      axes: ["X", "Y"],
      axis_labels: ["X (um)", "Y (um)"],
      spatial_axes: true,
      symmetry: null,
    },
  }
}

const GOODNESS: FilterStep = {
  on: true,
  field: "goodness",
  op: "ge",
  low: 2,
  high: null,
}
const RMS_KEPT: FilterStep = {
  on: true,
  field: "strain:rms_kept",
  op: "le",
  low: null,
  high: 0.05,
}

/** The bar for the steps over the map's own fields (goodness 1, 2, 3; no strain fields loaded). */
async function renderBar(steps: FilterStep[]) {
  stubMatchMedia()
  const records = product()
  const result = filterRecords(
    records,
    {
      length: 3,
      step: records.step,
      patternIndex: records.patternIndex,
      fields: [{ value: "goodness", label: "Goodness" }],
      values: { goodness: Float64Array.from([1, 2, 3]) },
    },
    steps,
    null
  )
  const filter: MapFilter = {
    result,
    pointFilter: null,
    plane: null,
    guides: null,
    clipState: { normal: "Y", normals: [], range: null, position: null },
    active: true,
  }
  const store = createSelectionStore()
  await render(
    <ThemeProvider>
      <FilterBar
        product={records}
        filter={filter}
        selectionStore={store}
        canClear={false}
      />
    </ThemeProvider>
  )
  return { result, store }
}

afterEach(() => {
  cleanup()
  resetIndexingViewerStore()
})

describe("FilterBar's Use as selection", () => {
  it("selects the kept records when every step applied", async () => {
    const { result, store } = await renderBar([GOODNESS])
    expect(result.complete).toBe(true)
    const use = byRole("button", "Use as selection")[0]
    expect(use?.hasAttribute("disabled")).toBe(false)
    await click(use)
    expect(store.getSnapshot().keys.size).toBe(2)
  })

  it("is off while a step that is on has no values (its fields load or failed)", async () => {
    const { result } = await renderBar([GOODNESS, RMS_KEPT])
    expect(result.complete).toBe(false)
    expect(byRole("status")[0]?.textContent).toBe("2 of 3 kept")
    const use = byRole("button", "Use as selection")[0]
    expect(use?.hasAttribute("disabled")).toBe(true)
    expect(use?.getAttribute("title")).toBe(INCOMPLETE_FILTER)
  })

  it("is on again when that step is off", async () => {
    const { result } = await renderBar([GOODNESS, { ...RMS_KEPT, on: false }])
    expect(result.complete).toBe(true)
    expect(
      byRole("button", "Use as selection")[0]?.hasAttribute("disabled")
    ).toBe(false)
  })
})
