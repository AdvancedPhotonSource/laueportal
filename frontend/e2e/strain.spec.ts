import { expect, test, type Page } from "@playwright/test"

import type { StrainRunItem } from "@/api"
import { advanceUntil, SHORT } from "./clock"

// Strain on the seeded stack (`make e2e`): I1's Color Map before any strain run (Strain
// disabled, "Run strain…"), the Strain tab's form checked by the API (Run Strain off while it has errors),
// Refine 1, Run Strain with every pattern (a real strain run on the e2e worker's strain slot), the runs
// table, View on Color Map (the Strain colour: run, quantity, frame, a zero-centred colorbar for a signed
// quantity), the side panel's Strain tab (summary, a clicked point's fit, the pattern switcher of a step
// with several fits), back to Indexing, the run's job page links, in the light and the dark theme, with no
// error in the console.

const I1 = "/indexing/1"
/** A strain run of the e2e worker: queued, run on the strain slot, written (a few seconds). */
const RUN_TIMEOUT = 120_000

const plot2d = (page: Page) =>
  page.getByRole("img", { name: "Colour map", exact: true })
const sidePanel = (page: Page) =>
  page.getByRole("region", { name: "Side panel" })
const colourScale = (page: Page) =>
  page.getByRole("region", { name: "Colour scale" })
const source = (page: Page) => page.getByRole("group", { name: "Color source" })

/** Every console error and uncaught page error, to assert there were none. */
function collectErrors(page: Page): string[] {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`))
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`)
  })
  return errors
}

async function choose(page: Page, label: string, option: string | RegExp) {
  await page.getByRole("combobox", { name: label }).click()
  await page.getByRole("option", { name: option }).click()
}

/** A drawn fit on the 2D map (page coordinates): its highest coloured pixel, the scan retried until one shows. */
async function aFit(page: Page) {
  const canvas = plot2d(page)
  await expect(canvas).toBeVisible()
  await canvas.evaluate((element) => {
    element.scrollIntoView({ block: "center" })
  })
  const box = await canvas.boundingBox()
  if (!box) throw new Error("the map has no box")
  const found: { point: { x: number; y: number } | null } = { point: null }
  await expect(async () => {
    found.point = await canvas.evaluate((element) => {
      const el = element as HTMLCanvasElement
      const context = el.getContext("2d")
      if (!context) return null
      const { width, height } = el
      const data = context.getImageData(0, 0, width, height).data
      for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 2) {
          const i = 4 * (y * width + x)
          const [r = 0, g = 0, b = 0, a = 0] = data.slice(i, i + 4)
          // A palette colour (viridis' darkest has a spread of 83), not the background, text or grid.
          if (a > 200 && Math.max(r, g, b) - Math.min(r, g, b) > 60) {
            return {
              x: (x * el.clientWidth) / width,
              y: (y * el.clientHeight) / height,
            }
          }
        }
      }
      return null
    })
    expect(found.point, "a fit on the map").not.toBeNull()
  }).toPass()
  const point = found.point
  if (!point) throw new Error("no fit on the map")
  // Inside the marker, below its top row (the plot is centred in view).
  return { x: box.x + point.x + 3, y: box.y + point.y + 3 }
}

/** Whether a URL (or href) has these search values, in any order. */
function hasSearch(url: string, values: Record<string, string>): boolean {
  const search = new URL(url, "http://localhost").searchParams
  return Object.entries(values).every(
    ([key, value]) => search.get(key) === value
  )
}

/** The colorbar's range, from its two handles. */
async function colourRange(page: Page): Promise<[number, number]> {
  const scale = colourScale(page)
  const lo = await scale
    .getByRole("slider", { name: "Minimum" })
    .getAttribute("aria-valuenow")
  const hi = await scale
    .getByRole("slider", { name: "Maximum" })
    .getAttribute("aria-valuenow")
  return [Number(lo), Number(hi)]
}

test("the Fits column shows the shared progress bar during strain fitting", async ({
  page,
}) => {
  const run: StrainRunItem = {
    strain_id: 771,
    indexing_id: 1,
    label: "S771",
    scan_number: null,
    name: null,
    parameters: null,
    artifact: { state: "writing", path: null },
    fit_progress: null,
    job: {
      job_id: 771,
      status: "running",
      phase: "running",
      n_inputs: 1,
      n_succeeded: 0,
      n_failed: 0,
      submit_time: null,
      start_time: null,
      finish_time: null,
      message: null,
      held: false,
    },
  }
  await page.route("**/api/v1/indexing-runs/1/strain-runs", (route) =>
    route.fulfill({ json: { runs: [run] } })
  )
  await page.clock.install()
  await page.goto(`${I1}?tab=strain`)
  const row = page
    .getByRole("region", { name: "Strain runs" })
    .getByRole("row")
    .filter({ hasText: "S771" })
  const fits = row.getByRole("cell").nth(3)
  await expect(fits).toHaveText("Fitting patterns")

  run.fit_progress = { completed: 256, total: 8000 }
  await advanceUntil(page, 5_000, () =>
    expect(fits).toHaveText("256/8000 processed", SHORT)
  )
  await expect(fits.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "256"
  )
  await expect(fits.locator('[data-segment="completed"]')).toHaveClass(
    /\bbg-success\b/
  )
  await expect(
    fits.getByTitle("256/8000 processed (pattern fits)")
  ).toBeVisible()

  run.fit_progress = { completed: 8000, total: 8000 }
  await advanceUntil(page, 5_000, () =>
    expect(fits).toHaveText("Finishing results", SHORT)
  )
})

test("I1's strain: validate, Refine 1, a run, its Color Map and its fits, in both themes", async ({
  page,
}, testInfo) => {
  test.setTimeout(RUN_TIMEOUT + 90_000)
  const errors = collectErrors(page)
  await page.emulateMedia({ colorScheme: "light" })

  // The freshly seeded I1 has no strain run: Strain cannot be chosen, and "Run strain…" opens the tab.
  await page.goto(`${I1}?tab=map`)
  await expect(plot2d(page)).toBeVisible()
  await expect(
    source(page).getByRole("button", { name: "Strain" })
  ).toBeDisabled()
  await page.getByRole("button", { name: "Run strain…" }).click()
  await expect(page).toHaveURL(/[?&]tab=strain/)
  await expect(page.getByRole("tab", { name: "Strain" })).toHaveAttribute(
    "aria-selected",
    "true"
  )

  // The form is open, checked by the API; Run Strain is off while the form has errors.
  const form = page.getByRole("region", { name: "New strain run" })
  await expect(form).toBeVisible()
  const runButton = form.getByRole("button", { name: "Run Strain" })
  const validation = form.getByRole("region", { name: "Validation" })
  await expect(validation.getByRole("status")).toHaveText(/^Fits \d+$/)
  await expect(runButton).toBeEnabled()
  // A fit mask that holds no length is refused, and the form says why; restored, it is valid again.
  await form.getByRole("button", { name: "c", exact: true }).click()
  await expect(validation).toContainText("Fit mask:")
  await expect(runButton).toBeDisabled()
  await form.getByRole("button", { name: "c", exact: true }).click()
  await expect(validation.getByRole("status")).toHaveText(/^Fits \d+$/)
  await expect(validation.getByRole("listitem")).toHaveCount(0)
  await expect(runButton).toBeEnabled()
  // A reference cell that is not six numbers: the field's shape, in words.
  await form.getByRole("button", { name: "Overrides" }).click()
  const cell = form.getByLabel("Reference cell", { exact: true })
  await cell.fill("0.35, 90")
  await expect(validation).toContainText(
    "Reference cell: Value error, must be six numbers: a, b, c (nm) and alpha, beta, gamma (degrees)"
  )
  await expect(runButton).toBeDisabled()
  await cell.fill("")
  await expect(validation.getByRole("listitem")).toHaveCount(0)
  await expect(runButton).toBeEnabled()

  // Refine 1: the default step's first pattern, refined now; nothing is stored.
  const refine = page.getByRole("region", { name: "Refine 1" })
  await refine.getByRole("button", { name: "Refine 1" }).click()
  const refined = page.getByRole("region", { name: "Strain fit" })
  await expect(refined).toBeVisible({ timeout: 30_000 })
  await expect(refined.getByRole("heading")).toHaveText(
    /^Refine 1: step \d+, pattern 0$/
  )
  await expect(
    refined.getByRole("region", { name: "Reflections" })
  ).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath("strain-form-light.png"),
    fullPage: true,
    animations: "disabled",
  })
  const runsBefore = await page.request.get(
    "/api/v1/indexing-runs/1/strain-runs"
  )
  expect(((await runsBefore.json()) as { runs: unknown[] }).runs).toEqual([])

  // Run Strain with every pattern: the run tops the runs table, in the URL, and finishes on the strain slot.
  await form.getByLabel("Label", { exact: true }).fill("e2e grain")
  await choose(page, "Patterns", "All")
  await expect(validation.getByRole("status")).toHaveText(/^Fits \d+$/)
  await runButton.click()
  await expect(page).toHaveURL(/[?&]strain=\d+/)
  const strainId = Number(new URL(page.url()).searchParams.get("strain"))
  const table = page.getByRole("region", { name: "Strain runs" })
  const row = table.getByRole("row").filter({ hasText: `S${String(strainId)}` })
  await expect(row).toContainText("e2e grain")
  await expect(row).toContainText("all · 0.5° · 110111 · beamline")
  await expect(row).toContainText("Finished", { timeout: RUN_TIMEOUT })
  await expect(row.getByRole("link", { name: /^Job \d+$/ })).toBeVisible()
  await expect(row).toContainText(/\d+ \/ \d+/)
  await page.screenshot({
    path: testInfo.outputPath("strain-runs-light.png"),
    fullPage: true,
    animations: "disabled",
  })

  // On the Color Map, Goodness, then Strain: the URL names the run shown; Manage… opens the Strain tab.
  await page.getByRole("tab", { name: "Color Map" }).click()
  await expect(plot2d(page)).toBeVisible()
  await choose(page, "Color by", "Goodness")
  await expect(page).toHaveURL((url) =>
    hasSearch(url.toString(), { color: "goodness" })
  )
  await source(page).getByRole("button", { name: "Strain" }).click()
  await expect(page).toHaveURL((url) =>
    hasSearch(url.toString(), { color: "strain", strain: String(strainId) })
  )
  await page.getByRole("button", { name: "Manage…" }).click()
  await expect(page).toHaveURL((url) =>
    hasSearch(url.toString(), { tab: "strain" })
  )

  // View on Color Map: the Strain colour, the run, von Mises by default, the side panel's Strain tab.
  await row.getByRole("button", { name: "View on Color Map" }).click()
  const onMap = { tab: "map", color: "strain", strain: String(strainId) }
  await expect(page).toHaveURL((url) => hasSearch(url.toString(), onMap))
  await expect(plot2d(page)).toBeVisible()
  await expect(
    source(page).getByRole("button", { name: "Strain" })
  ).toHaveAttribute("aria-pressed", "true")
  await expect(
    page.getByRole("combobox", { name: "Strain run" })
  ).toContainText(`S${String(strainId)} · e2e grain`)
  await expect(colourScale(page)).toContainText("Von Mises (ε_vM) ×10⁻³")
  await expect(
    page.getByRole("group", { name: "Filter", exact: true })
  ).toBeVisible()
  const panel = sidePanel(page)
  await expect(panel.getByRole("tab", { name: "Strain" })).toHaveAttribute(
    "aria-selected",
    "true"
  )
  await expect(panel.locator('dl[aria-label="Strain summary"]')).toContainText(
    /Fits\s*\d+\s*Converged\s*\d+/
  )
  await expect(panel).toContainText(
    "Click a point on the map to inspect its strain fit."
  )

  // A signed quantity: a diverging scale centred on 0, its legend's range symmetric.
  await choose(page, "Quantity", "ε₃ (min)")
  await expect(colourScale(page)).toContainText("ε₃ (min) ×10⁻³")
  await expect(
    page.getByRole("group", { name: "Frame", exact: true })
  ).toHaveCount(0)
  await expect(async () => {
    const [lo, hi] = await colourRange(page)
    expect(hi).toBeGreaterThan(0)
    expect(lo).toBeCloseTo(-hi, 9)
  }).toPass()
  // Linear only: the other scales would move 0 off the palette's middle.
  const scaleSelect = colourScale(page).getByRole("combobox", { name: "Scale" })
  await expect(scaleSelect).toContainText("Linear")
  await scaleSelect.click()
  await expect(
    page.getByRole("option", { name: "Log (linear only for signed)" })
  ).toHaveAttribute("aria-disabled", "true")
  await page.keyboard.press("Escape")
  // A tensor component: its frame, named in the colorbar's title as drawn.
  await choose(page, "Quantity", "εxy")
  await expect(colourScale(page)).toContainText("εxy ×10⁻³ (Beamline)")
  const frame = page.getByRole("group", { name: "Frame", exact: true })
  await expect(frame).toBeVisible()
  await frame.getByRole("button", { name: "Crystal" }).click()
  await expect(frame.getByRole("button", { name: "Crystal" })).toHaveAttribute(
    "aria-pressed",
    "true"
  )
  await expect(colourScale(page)).toContainText("εxy ×10⁻³ (Crystal)")
  await choose(page, "Quantity", "Von Mises (ε_vM)")
  await expect(
    page.getByRole("group", { name: "Frame", exact: true })
  ).toHaveCount(0)

  // A clicked point: its fit in the Strain panel, with the tensor and the reflections.
  const fit = await aFit(page)
  await page.mouse.click(fit.x, fit.y)
  const fitSection = panel.getByRole("region", { name: "Strain fit" })
  await expect(fitSection).toBeVisible()
  await expect(fitSection.getByRole("heading")).toHaveText(/^Step \d+/)
  await expect(
    fitSection.getByRole("region", { name: "Deviatoric tensor" })
  ).toBeVisible()
  await expect(
    fitSection.getByRole("region", { name: "Reflections" })
  ).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath("strain-map-light.png"),
    fullPage: true,
    animations: "disabled",
  })

  // Back to Indexing, across the Strain tab's visit: the mode before Strain (Goodness), not the URL's.
  await source(page).getByRole("button", { name: "Indexing" }).click()
  await expect(page.getByRole("combobox", { name: "Color by" })).toContainText(
    "Goodness"
  )
  await expect(page).toHaveURL((url) =>
    hasSearch(url.toString(), { color: "goodness" })
  )
  // Beside another colour, the open Strain panel names its run in the URL too (and so in a copied link).
  await page.goto(`${I1}?tab=map&color=goodness`)
  await expect(panel.locator('dl[aria-label="Strain summary"]')).toBeVisible()
  await expect(page).toHaveURL((url) =>
    hasSearch(url.toString(), {
      color: "goodness",
      strain: String(strainId),
    })
  )
  await source(page).getByRole("button", { name: "Strain" }).click()
  await expect(page).toHaveURL((url) => hasSearch(url.toString(), onMap))

  // Step 1 has two fits (two grains at one position): each is inspectable by its pattern, kept in the URL.
  await page.goto(
    `${I1}?tab=map&color=strain&strain=${String(strainId)}&point=1`
  )
  const switcher = panel.getByRole("group", { name: "Pattern", exact: true })
  await expect(switcher.getByRole("button")).toHaveText(["0", "1"])
  await expect(
    switcher.getByRole("button", { name: "Pattern 0", exact: true })
  ).toHaveAttribute("aria-pressed", "true")
  await switcher.getByRole("button", { name: "Pattern 1", exact: true }).click()
  await expect(page).toHaveURL((url) =>
    hasSearch(url.toString(), { point: "1", pattern: "1" })
  )
  const fitPattern = panel
    .getByRole("region", { name: "Strain fit" })
    .getByRole("definition")
    .nth(1)
  await expect(fitPattern).toHaveText("1")
  // Opened again from its URL, the same pattern.
  await page.reload()
  await expect(fitPattern).toHaveText("1")
  // Pattern 0 only (the scope's default) leaves step 1's pattern 1 off the map: one click loads it.
  const kept = page
    .getByRole("group", { name: "Filter", exact: true })
    .getByRole("status")
  await expect(kept).toHaveText("3 of 3 kept")
  await expect(panel).toContainText("3 of 4 fits on the map (pattern 0 only)")
  // The von Mises range of the three pattern-0 fits; step 1's pattern 1 strains more (ε_vM ≈ 0.26).
  await expect.poll(async () => (await colourRange(page))[1]).toBeGreaterThan(0)
  const [, hiPattern0] = await colourRange(page)
  expect(hiPattern0).toBeLessThan(0.25)
  const loadAll = panel.getByRole("button", { name: "Load all patterns" })
  await loadAll.click()
  await expect(kept).toHaveText("4 of 4 kept")
  await expect(loadAll).toHaveCount(0)
  await expect(panel).not.toContainText("pattern 0 only")
  // Pattern 1's fit joins the map: the colour range grows to hold its strain.
  await expect
    .poll(async () => (await colourRange(page))[1])
    .toBeGreaterThan(0.25)

  // The dark theme: the same map, colorbar and panel.
  await page.emulateMedia({ colorScheme: "dark" })
  await expect(page.locator("html")).toHaveClass(/\bdark\b/)
  await expect(plot2d(page)).toBeVisible()
  await expect(colourScale(page)).toBeVisible()
  await expect(panel.locator('dl[aria-label="Strain summary"]')).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath("strain-map-dark.png"),
    fullPage: true,
    animations: "disabled",
  })

  await page.emulateMedia({ colorScheme: "light" })

  // Strain filter steps (Clip & Filter): the run's fields beside the map's, strain in ×10⁻³.
  const strainValues = async (quantity: string) => {
    const response = await page.request.get(
      `/api/v1/strain-runs/${String(strainId)}/map?quantity=${quantity}`
    )
    const body = (await response.json()) as { values: (number | null)[] }
    return body.values
      .filter((value): value is number => value !== null)
      .sort((a, b) => a - b)
  }
  const between = (low: number | undefined, high: number | undefined) =>
    String(((low ?? 0) + (high ?? 0)) / 2)
  const fieldsRead = (frame: string) =>
    page.waitForResponse((response) => {
      const url = new URL(response.url())
      return (
        url.pathname === `/api/v1/strain-runs/${String(strainId)}/fields` &&
        (url.searchParams.get("frame") ?? "beamline") === frame
      )
    })
  const filterTab = panel.getByRole("tab", { name: "Clip & Filter" })
  const stepField = panel.getByRole("combobox", { name: "Step 1 field" })
  const stepValue = panel.getByRole("textbox", { name: "Step 1 value" })
  const stepKept = panel.getByRole("cell", { name: "Step 1 kept" })
  const setValue = async (value: string) => {
    await stepValue.fill(value)
    await stepValue.press("Enter")
  }
  const frameButton = (name: string) =>
    page
      .getByRole("group", { name: "Frame", exact: true })
      .getByRole("button", { name })
  await expect(kept).toHaveText("4 of 4 kept")
  // Von Mises shows no Frame toggle: the fields are read in the frame stored, Crystal (chosen above).
  await expect(
    page.getByRole("group", { name: "Frame", exact: true })
  ).toHaveCount(0)
  const crystalFields = fieldsRead("crystal")
  await filterTab.click()
  expect((await crystalFields).status()).toBe(200)
  await expect(panel.getByLabel("Strain fields")).toHaveText(
    new RegExp(`^Strain fields: S${String(strainId)} · e2e grain \\(×10⁻³\\)$`)
  )
  // In the Strain colour, Add step offers RMS Kept first.
  await panel.getByRole("button", { name: "Add step" }).click()
  await expect(stepField).toContainText("RMS Kept (°)")
  const rms = await strainValues("rms_kept")
  expect(rms).toHaveLength(4)
  await choose(page, "Step 1 comparison", "≤")
  await setValue(between(rms[1], rms[2]))
  await expect(stepKept).toHaveText("2")
  await expect(kept).toHaveText("2 of 4 kept")
  // Von Mises in ×10⁻³: between the two largest keeps step 1's pattern 1 only.
  await choose(page, "Step 1 field", "Von Mises")
  await choose(page, "Step 1 comparison", "≥")
  const vonMises = (await strainValues("von_mises")).map((v) => v * 1e3)
  await setValue(between(vonMises[2], vonMises[3]))
  await expect(stepKept).toHaveText("1")
  await expect(kept).toHaveText("1 of 4 kept")
  const filteredOut = page
    .getByRole("group", { name: "Filter", exact: true })
    .getByRole("group", { name: "Filtered out" })
  await filteredOut.getByRole("button", { name: "Hide" }).click()
  await expect(
    filteredOut.getByRole("button", { name: "Hide" })
  ).toHaveAttribute("aria-pressed", "true")
  await expect(plot2d(page)).toBeVisible()
  await filteredOut.getByRole("button", { name: "Dim" }).click()

  // An Indexing colour (Cubic IPF) keeps the strain step, and a link without the run names it.
  await source(page).getByRole("button", { name: "Indexing" }).click()
  await choose(page, "Color by", "Cubic IPF")
  // Cubic IPF is the default colour: the URL leaves it out.
  const cubicIpf = (url: URL) =>
    (url.searchParams.get("color") ?? "cubic_ipf") === "cubic_ipf"
  await expect(page.getByRole("combobox", { name: "Color by" })).toContainText(
    "Cubic IPF"
  )
  await expect(page).toHaveURL(cubicIpf)
  await expect(stepField).toContainText("Von Mises")
  await expect(stepKept).toHaveText("1")
  await expect(kept).toHaveText("1 of 4 kept")
  await page.goto(`${I1}?tab=map&color=cubic_ipf`)
  await expect(page).toHaveURL(
    (url) =>
      cubicIpf(url) && hasSearch(url.toString(), { strain: String(strainId) })
  )
  await expect(kept).toHaveText("1 of 4 kept")

  // A tensor component in the stored frame (Crystal), then in Beamline: the step names the frame,
  // and its bounds' range follows it.
  await source(page).getByRole("button", { name: "Strain" }).click()
  // Switching to Strain shows the side panel's Strain tab: back to the steps.
  await expect(panel.getByRole("tab", { name: "Strain" })).toHaveAttribute(
    "aria-selected",
    "true"
  )
  await filterTab.click()
  await choose(page, "Quantity", "εxy")
  await expect(frameButton("Crystal")).toHaveAttribute("aria-pressed", "true")
  await choose(page, "Step 1 field", /^εxy \(Crystal\)$/)
  await expect(stepField).toContainText("εxy (Crystal)")
  await expect(stepValue).toHaveAttribute("placeholder", /\d/)
  const crystalMin = await stepValue.getAttribute("placeholder")
  await setValue("-1e9")
  await expect(stepKept).toHaveText("4")
  const beamlineFields = fieldsRead("beamline")
  await frameButton("Beamline").click()
  expect((await beamlineFields).status()).toBe(200)
  await expect(stepField).toContainText("εxy (Beamline)")
  await expect(stepKept).toHaveText("4")
  await setValue("")
  await expect
    .poll(() => stepValue.getAttribute("placeholder"))
    .not.toBe(crystalMin)
  await setValue("1e9")
  await expect(stepKept).toHaveText("0")
  await expect(kept).toHaveText("0 of 4 kept")
  await page.screenshot({
    path: testInfo.outputPath("strain-filter-light.png"),
    fullPage: true,
    animations: "disabled",
  })
  // Back to no step and Von Mises, for the links below.
  await panel.getByRole("button", { name: "Remove step 1" }).click()
  await expect(kept).toHaveText("4 of 4 kept")
  await choose(page, "Quantity", "Von Mises (ε_vM)")

  // The run's job page: its strain file opens the Color Map in Strain, its S<id> the Strain tab.
  const runs = (await (
    await page.request.get("/api/v1/indexing-runs/1/strain-runs")
  ).json()) as { runs: { strain_id: number; job: { job_id: number } }[] }
  const jobId = runs.runs.find((run) => run.strain_id === strainId)?.job.job_id
  await page.goto(`/jobs/${String(jobId)}`)
  const viewer = page.locator('[data-artifact="strain"]').getByRole("link")
  await expect(viewer).toHaveAttribute("href", /^\/indexing\/1\?/)
  expect(hasSearch((await viewer.getAttribute("href")) ?? "", onMap)).toBe(true)
  const runLink = page.getByRole("link", { name: /^S\d+$/ }).first()
  await expect(runLink).toHaveAttribute(
    "href",
    `/indexing/1?tab=strain&strain=${String(strainId)}`
  )
  await viewer.click()
  await expect(page).toHaveURL((url) => hasSearch(url.toString(), onMap))
  await expect(plot2d(page)).toBeVisible()
  await expect(colourScale(page)).toContainText("Von Mises (ε_vM) ×10⁻³")

  expect(errors).toEqual([])
})
