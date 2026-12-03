import { afterEach, describe, expect, it, vi } from "vitest"

import type { MapFields } from "@/api"
import { ThemeProvider } from "@/app/ThemeProvider"
import { resetIndexingViewerStore } from "@/test/indexing"
import { byRole, cleanup, click, render, stubMatchMedia } from "@/test/render"
import { ApiError } from "@/api"
import { ClipFilterPanel, type FieldsFailure } from "./ClipFilterPanel"
import type { FilterStep } from "./viewer-slices"
import { useIndexingViewerStore } from "./viewer-store"

const step = (field: string): FilterStep => ({
  on: true,
  field,
  op: "ge",
  low: null,
  high: null,
})

/** The map's own fields, and a strain run's joined onto the same two records. */
function fields(withStrain: boolean): MapFields {
  const column = () => Float64Array.from([1, 2])
  const own = [
    { value: "goodness", label: "Goodness" },
    { value: "n_peaks", label: "Peaks" },
    { value: "X", label: "X (um)" },
  ]
  const strain = [
    { value: "strain:rms_kept", label: "RMS Kept (deg)" },
    { value: "strain:n_kept", label: "Kept Reflections" },
    { value: "strain:von_mises", label: "Von Mises" },
    { value: "strain:exy", label: "exy" },
  ]
  const all = withStrain ? [...own, ...strain] : own
  return {
    length: 2,
    step: Int32Array.from([0, 1]),
    patternIndex: Int32Array.from([0, 0]),
    fields: all,
    values: Object.fromEntries(all.map((field) => [field.value, column()])),
  }
}

async function renderPanel(
  props: {
    withStrain?: boolean
    strainSource?: string | null
    strainMode?: boolean
    fieldsFailures?: FieldsFailure[]
  } = {}
) {
  stubMatchMedia()
  const { withStrain = true, strainSource = "S1 · grain", strainMode } = props
  await render(
    <ThemeProvider>
      <ClipFilterPanel
        indexingId={1}
        fields={fields(withStrain)}
        clipState={{ normal: "Y", normals: [], range: null, position: null }}
        stepCounts={useIndexingViewerStore
          .getState()
          .map.filterSteps.map(() => null)}
        clipCount={null}
        strainSource={withStrain ? strainSource : null}
        {...(strainMode === undefined ? {} : { strainMode })}
        {...(props.fieldsFailures
          ? { fieldsFailures: props.fieldsFailures }
          : {})}
      />
    </ThemeProvider>
  )
}

const steps = () => useIndexingViewerStore.getState().map.filterSteps

function setSteps(filterSteps: FilterStep[]) {
  useIndexingViewerStore.getState().setMap({ filterSteps })
}

afterEach(() => {
  cleanup()
  resetIndexingViewerStore()
})

describe("ClipFilterPanel's strain fields", () => {
  it("groups the fields: Indexing, Axes, Strain quality, Strain, Strain tensor in the frame", async () => {
    useIndexingViewerStore.getState().setStrain({ frame: "crystal" })
    setSteps([step("goodness")])
    await renderPanel()
    await click(byRole("combobox", "Step 1 field")[0])
    const groups = Array.from(
      document.querySelectorAll('[data-slot="select-group"]')
    ).map((group) => [
      group.querySelector('[data-slot="select-label"]')?.textContent,
      Array.from(group.querySelectorAll('[data-slot="select-item"]')).map(
        (item) => item.textContent
      ),
    ])
    expect(groups).toEqual([
      ["Indexing", ["Goodness", "N Peaks"]],
      ["Axes", ["X"]],
      ["Strain quality", ["RMS Kept (°)", "Kept Reflections"]],
      ["Strain (×10⁻³)", ["Von Mises"]],
      ["Strain tensor (×10⁻³, Crystal)", ["εxy (Crystal)"]],
    ])
  })

  it("names the strain run the strain fields come from", async () => {
    await renderPanel()
    expect(
      document.querySelector('[aria-label="Strain fields"]')?.textContent
    ).toBe("Strain fields: S1 · grain (×10⁻³)")
    cleanup()
    await renderPanel({ withStrain: false })
    expect(document.querySelector('[aria-label="Strain fields"]')).toBeNull()
  })

  it("names a stored strain step without a ready run by its label, its count —", async () => {
    setSteps([step("strain:rms_kept"), step("strain:exy")])
    await renderPanel({ withStrain: false })
    const triggers = byRole("combobox").filter((element) =>
      /field$/.test(element.getAttribute("aria-label") ?? "")
    )
    expect(
      triggers.map(
        (trigger) =>
          trigger.querySelector('[data-slot="select-value"]')?.textContent
      )
    ).toEqual(["RMS Kept (°)", "εxy (Beamline)"])
    expect(
      document.querySelector('[aria-label="Step 1 kept"]')?.textContent
    ).toBe("—")
  })

  it("adds a strain field first in the Strain colour, an indexing one otherwise", async () => {
    await renderPanel({ strainMode: true })
    await click(byRole("button", /Add step/)[0])
    await click(byRole("button", /Add step/)[0])
    await click(byRole("button", /Add step/)[0])
    expect(steps().map((s) => s.field)).toEqual([
      "strain:rms_kept",
      "strain:n_kept",
      "strain:von_mises",
    ])
    cleanup()
    setSteps([])
    await renderPanel({ strainMode: false })
    await click(byRole("button", /Add step/)[0])
    expect(steps().map((s) => s.field)).toEqual(["goodness"])
  })

  it("shows a failed fields read with Retry, and nothing while the fields load", async () => {
    setSteps([step("strain:rms_kept")])
    await renderPanel({ withStrain: false })
    expect(byRole("alert")).toHaveLength(0)
    expect(
      document.querySelector('[aria-label="Step 1 kept"]')?.textContent
    ).toBe("—")
    cleanup()
    const retry = vi.fn()
    await renderPanel({
      withStrain: false,
      fieldsFailures: [
        {
          what: "strain",
          error: new ApiError(409, "Conflict", {
            type: "about:blank",
            title: "Strain results unreadable",
            status: 409,
            detail: "strain.h5: not an HDF5 file",
          }),
          stale: false,
          retry,
          retrying: false,
        },
      ],
    })
    const failed = byRole("group", "Strain fields failed")[0]
    expect(failed?.textContent).toContain("Strain results unreadable")
    await click(byRole("button", "Retry", failed)[0])
    expect(retry).toHaveBeenCalledOnce()
  })
})
