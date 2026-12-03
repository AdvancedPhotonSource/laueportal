// The strain colouring's logic, in pure functions: the quantities (groups, labels, scales, colours),
// the values' formatting (strain in ×10⁻³), the colour range (symmetric around 0 for a signed
// quantity), a strain map joined onto the Color Map's records, a run's filter fields joined onto
// them and merged with the map's, the runs (which one is shown, their polling, their settings as one
// line) and the run form's request.
import {
  GetStrainMapQuantity,
  RunStatus,
  StrainArtifactState,
  StrainParamsV1Coordinates,
  type MapField,
  type MapFields,
  type ProblemItem,
  type StrainFields,
  type StrainMap,
  type StrainRunItem,
} from "@/api"
import { backoff, isGone } from "@/lib/polling"
import { runStatusText } from "@/lib/run-status"
import {
  appliedSettings,
  colorScaleOf,
  resolveRange,
  type ColorScale,
  type AutoRangeId,
  type ColorbarSettings,
  type ColormapName,
  type Distribution,
  type Range,
} from "@/viz"

export type StrainQuantity = GetStrainMapQuantity

/** The frames a tensor component and fit tensor are shown in. */
export const STRAIN_FRAMES = ["beamline", "crystal", "sample"] as const
export type StrainFrame = (typeof STRAIN_FRAMES)[number]

export const FRAME_LABELS: Record<StrainFrame, string> = {
  beamline: "Beamline",
  crystal: "Crystal",
  sample: "Sample",
}

function isStrainFrame(value: unknown): value is StrainFrame {
  return STRAIN_FRAMES.some((frame) => frame === value)
}
export const STRAIN_QUANTITIES = Object.values(GetStrainMapQuantity)

export function isStrainQuantity(value: unknown): value is StrainQuantity {
  return STRAIN_QUANTITIES.some((quantity) => quantity === value)
}

/** The quantity selector's groups, in its order. */
export const QUANTITY_GROUPS: readonly {
  label: string
  quantities: readonly StrainQuantity[]
}[] = [
  { label: "Invariants", quantities: ["von_mises", "max_shear"] },
  { label: "Principal", quantities: ["e1", "e2", "e3"] },
  {
    label: "Tensor components",
    quantities: ["exx", "eyy", "ezz", "exy", "exz", "eyz"],
  },
  {
    label: "Quality",
    quantities: ["rms_kept", "rms_all", "n_kept", "trim_skipped"],
  },
]

/** The principal strains are ordered ε₁ ≥ ε₂ ≥ ε₃ (the API's `e1 >= e2 >= e3`). */
export const QUANTITY_LABELS: Record<StrainQuantity, string> = {
  von_mises: "Von Mises (ε_vM)",
  max_shear: "Max Shear (γ_max)",
  e1: "ε₁ (max)",
  e2: "ε₂ (mid)",
  e3: "ε₃ (min)",
  exx: "εxx",
  eyy: "εyy",
  ezz: "εzz",
  exy: "εxy",
  exz: "εxz",
  eyz: "εyz",
  rms_kept: "RMS Kept (°)",
  rms_all: "RMS All (°)",
  n_kept: "Kept Reflections",
  trim_skipped: "Trim Skipped",
}

const SIGNED = new Set<StrainQuantity>([
  "e1",
  "e2",
  "e3",
  "exx",
  "eyy",
  "ezz",
  "exy",
  "exz",
  "eyz",
])
const TENSOR = new Set<StrainQuantity>([
  "exx",
  "eyy",
  "ezz",
  "exy",
  "exz",
  "eyz",
])
const STRAIN = new Set<StrainQuantity>(["von_mises", "max_shear", ...SIGNED])

/** Strain is shown in ×10⁻³ (millistrain): the map's values and the inspector's. */
export const STRAIN_SCALE = 1e3
export const STRAIN_UNIT = "×10⁻³"

export interface QuantityInfo {
  /** A diverging scale, symmetric around 0 while the range is automatic. */
  signed: boolean
  /** A tensor component: its frame (beamline or crystal) is chosen. */
  tensor: boolean
  /** The factor from the API's values to the shown ones (`STRAIN_SCALE` for strain). */
  scale: number
  /** The shown values' unit ("" for counts and flags). */
  unit: string
  colormap: ColormapName
  /** The colorbar's automatic range by default. */
  defaultAuto: AutoRangeId
}

export function quantityInfo(quantity: StrainQuantity): QuantityInfo {
  const signed = SIGNED.has(quantity)
  const strain = STRAIN.has(quantity)
  return {
    signed,
    tensor: TENSOR.has(quantity),
    scale: strain ? STRAIN_SCALE : 1,
    unit: strain
      ? STRAIN_UNIT
      : quantity === "rms_kept" || quantity === "rms_all"
        ? "°"
        : "",
    colormap: signed ? "rdbu_r" : "viridis",
    // Strain maps have outliers (fits that barely converge): the 5th to 95th percentile shows the
    // field; the quality values show their whole range.
    defaultAuto: strain ? "p5-95" : "minmax",
  }
}

/**
 * The colorbar's title: the quantity and its unit ("Von Mises (ε_vM) ×10⁻³"), and a tensor
 * component's frame when given ("εxy ×10⁻³ (Crystal)": the map's, not the one chosen, while the
 * next loads).
 */
export function quantityTitle(
  quantity: StrainQuantity,
  frame?: string | null
): string {
  const { unit, tensor } = quantityInfo(quantity)
  const title =
    unit === STRAIN_UNIT
      ? `${QUANTITY_LABELS[quantity]} ${unit}`
      : QUANTITY_LABELS[quantity]
  return tensor && isStrainFrame(frame)
    ? `${title} (${FRAME_LABELS[frame]})`
    : title
}

/** A strain in ×10⁻³ with three decimals ("1.234"); "—" for null or a value that is not finite. */
export function formatStrain(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—"
  const shown = value * STRAIN_SCALE
  // No "-0.000" for a value that rounds to zero.
  return (Math.abs(shown) < 0.0005 ? 0 : shown).toFixed(3)
}

/** An angle in degrees with four decimals; "—" for null. */
export function formatDegrees(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value)
    ? "—"
    : value.toFixed(4)
}

/**
 * The colour range of a quantity's values: the colorbar's (`resolveRange`), symmetric around 0 for a
 * signed quantity while it is automatic (a range the user set applies as given); null without data.
 * The ColorBar given `symmetric` resolves the same range, so the map and its legend agree.
 */
export function strainRange(
  settings: ColorbarSettings,
  distribution: Distribution,
  signed: boolean
): Range | null {
  return resolveRange(settings, distribution, signed)
}

/**
 * The colour scale a quantity's colours use: linear for a signed quantity (0 stays at the
 * diverging palette's middle), the colorbar's otherwise; the ColorBar given `symmetric` shows the
 * same.
 */
export function strainScale(
  settings: ColorbarSettings,
  signed: boolean
): ColorScale {
  return colorScaleOf(appliedSettings(settings, signed))
}

// ---------------------------------------------------------------------------
// A strain map on the Color Map's records

/** One refined fit of a step, as the Strain panel lists it. */
export interface StepStrainFit {
  /** Its position in the strain map's columns. */
  index: number
  /** Its row in `strain.h5` (`GET …/point?row=`). */
  row: number
  patternIndex: number
  converged: boolean
  trimSkipped: boolean
}

/** A strain map joined onto the Color Map's records by step (the fit's frame) and pattern. */
export interface StrainJoin {
  /** Per record: its fit's value as shown (×10⁻³ for strain); NaN without a fit or a value. */
  values: Float64Array
  /** Per record: 1 where its value is finite (the rest is drawn in the non-indexed style). */
  indexed: Uint8Array
  /** Per record: its fit's index in the strain map's columns, -1 without one. */
  fitIndexByRecord: Int32Array
  /** The records with a fit. */
  matchedFits: number
  /** Every fit of the strain map by step, the map shows the step or not, in pattern order. */
  fitsByStep: Map<number, StepStrainFit[]>
}

/** The Color Map's records the join reads (a `MapProduct`'s). */
export interface MapRecords {
  step: ArrayLike<number>
  patternIndex: ArrayLike<number>
}

/**
 * Join a strain map onto the Color Map's records: a record takes the fit of its step and pattern
 * (a record without a pattern, -1, takes none). The values are scaled as shown (`quantityInfo`).
 */
export function joinStrainToMap(
  map: StrainMap,
  records: MapRecords
): StrainJoin {
  const quantity = isStrainQuantity(map.quantity) ? map.quantity : "von_mises"
  const { scale } = quantityInfo(quantity)
  const fitsByStep = new Map<number, StepStrainFit[]>()
  for (let i = 0; i < map.frame_index.length; i++) {
    const step = map.frame_index[i] as number
    const fit: StepStrainFit = {
      index: i,
      row: map.row[i] ?? i,
      patternIndex: map.pattern_index[i] ?? 0,
      converged: map.converged[i] ?? false,
      trimSkipped: map.trim_skipped[i] ?? false,
    }
    const fits = fitsByStep.get(step)
    if (fits) fits.push(fit)
    else fitsByStep.set(step, [fit])
  }
  for (const fits of fitsByStep.values()) {
    fits.sort((a, b) => a.patternIndex - b.patternIndex)
  }
  const n = records.step.length
  const values = new Float64Array(n).fill(NaN)
  const indexed = new Uint8Array(n)
  const fitIndexByRecord = new Int32Array(n).fill(-1)
  let matchedFits = 0
  for (let k = 0; k < n; k++) {
    const pattern = records.patternIndex[k] as number
    if (pattern < 0) continue
    const fit = fitsByStep
      .get(records.step[k] as number)
      ?.find((candidate) => candidate.patternIndex === pattern)
    if (!fit) continue
    fitIndexByRecord[k] = fit.index
    matchedFits += 1
    const value = map.values[fit.index]
    if (value !== null && value !== undefined && Number.isFinite(value)) {
      values[k] = value * scale
      indexed[k] = 1
    }
  }
  return { values, indexed, fitIndexByRecord, matchedFits, fitsByStep }
}

// ---------------------------------------------------------------------------
// A strain run's filter fields on the Color Map's records

/** The prefix of a strain filter field (`strain:von_mises`); the map's own fields have none. */
export const STRAIN_FIELD_PREFIX = "strain:"

export function isStrainField(field: string): boolean {
  return field.startsWith(STRAIN_FIELD_PREFIX)
}

/** The field selector's groups of strain fields, in its order. */
export type StrainFieldGroup = "quality" | "strain" | "tensor"

interface StrainFieldInfo {
  label: string
  group: StrainFieldGroup
}

const STRAIN_FIELDS: Record<string, StrainFieldInfo> = {
  "strain:rms_kept": { label: "RMS Kept (°)", group: "quality" },
  "strain:rms_all": { label: "RMS All (°)", group: "quality" },
  "strain:n_kept": { label: "Kept Reflections", group: "quality" },
  "strain:condition_number": { label: "Condition Number", group: "quality" },
  "strain:trim_skipped": { label: "Trim Skipped", group: "quality" },
  "strain:converged": { label: "Converged", group: "quality" },
  "strain:von_mises": { label: "Von Mises", group: "strain" },
  "strain:max_shear": { label: "Max Shear", group: "strain" },
  "strain:e1": { label: "ε₁ (max)", group: "strain" },
  "strain:e2": { label: "ε₂ (mid)", group: "strain" },
  "strain:e3": { label: "ε₃ (min)", group: "strain" },
  "strain:exx": { label: "εxx", group: "tensor" },
  "strain:eyy": { label: "εyy", group: "tensor" },
  "strain:ezz": { label: "εzz", group: "tensor" },
  "strain:exy": { label: "εxy", group: "tensor" },
  "strain:exz": { label: "εxz", group: "tensor" },
  "strain:eyz": { label: "εyz", group: "tensor" },
}

/** The strain fields in the selector's order. */
export const STRAIN_FIELD_NAMES = Object.keys(STRAIN_FIELDS)

/** A strain field's group; null for another field. */
export function strainFieldGroup(field: string): StrainFieldGroup | null {
  return STRAIN_FIELDS[field]?.group ?? null
}

/**
 * A strain field as the filter names it: a tensor component with its frame ("εxy (Beamline)"), the
 * others as the selector lists them ("RMS Kept (°)"); null for a field that is not one.
 */
export function strainFieldLabel(
  field: string,
  frame: StrainFrame
): string | null {
  const info = STRAIN_FIELDS[field]
  if (!info) return null
  return info.group === "tensor"
    ? `${info.label} (${FRAME_LABELS[frame]})`
    : info.label
}

/** The strain fields whose values are shown in ×10⁻³ (the rest: degrees, counts and flags). */
function scaled(field: string): boolean {
  const group = STRAIN_FIELDS[field]?.group
  return group === "strain" || group === "tensor"
}

/** The fields Add step offers first in the Strain colour, in order. */
export const STRAIN_FIRST_FIELDS = [
  "strain:rms_kept",
  "strain:n_kept",
  "strain:von_mises",
]

/** A strain run's filter fields on the Color Map's records: the same records, in order. */
export interface JoinedStrainFields extends MapFields {
  /** The frame of the tensor components included; null when they are left out (another frame's). */
  tensorFrame: StrainFrame | null
}

/**
 * Join a strain run's filter fields onto the Color Map's records: a record takes the values of the
 * fit of its step and pattern; one without (a record without a pattern, -1, or a pattern not
 * refined) takes NaN. Strain is scaled to ×10⁻³ (`STRAIN_SCALE`, the colorbar's and the
 * inspector's), so a typed bound is in the shown unit; residuals (°), counts and flags are not. The
 * tensor components are left out unless the fields are in `frame` (the one chosen): a step on one
 * applies to nothing while the chosen frame's load, rather than to another frame's values.
 */
export function joinStrainFieldsToMap(
  strain: StrainFields,
  records: MapRecords,
  frame: StrainFrame
): JoinedStrainFields {
  const sameFrame = strain.frame === frame
  // A fit's position by step and pattern (a pattern rank is below 2^15).
  const fitOf = new Map<number, number>()
  for (let i = 0; i < strain.length; i++)
    fitOf.set(
      (strain.frameIndex[i] as number) * 32768 +
        (strain.patternIndex[i] as number),
      i
    )
  const n = records.step.length
  const fitByRecord = new Int32Array(n).fill(-1)
  for (let k = 0; k < n; k++) {
    const pattern = records.patternIndex[k] as number
    if (pattern < 0) continue
    fitByRecord[k] =
      fitOf.get((records.step[k] as number) * 32768 + pattern) ?? -1
  }
  const fields: MapField[] = []
  const values: Record<string, Float64Array> = {}
  for (const field of strain.fields) {
    const source = strain.values[field.value]
    if (!source || !(field.value in STRAIN_FIELDS)) continue
    if (STRAIN_FIELDS[field.value]?.group === "tensor" && !sameFrame) continue
    const factor = scaled(field.value) ? STRAIN_SCALE : 1
    const column = new Float64Array(n).fill(NaN)
    for (let k = 0; k < n; k++) {
      const fit = fitByRecord[k] as number
      if (fit >= 0) column[k] = (source[fit] as number) * factor
    }
    fields.push(field)
    values[field.value] = column
  }
  return {
    length: n,
    step: Int32Array.from(records.step),
    patternIndex: Int32Array.from(records.patternIndex),
    fields,
    values,
    tensorFrame: sameFrame ? frame : null,
  }
}

/**
 * The fields the filter steps read: the map's own (`GET …/map/fields`) and a strain run's joined
 * onto the same records, in that order; either alone when the other is not there (null for none).
 * Both describe the shown map's records, so the steps read them in any order.
 */
export function mergeMapFields(
  indexing: MapFields | null,
  strain: JoinedStrainFields | null
): MapFields | null {
  if (!strain || strain.fields.length === 0) return indexing
  if (!indexing) return strain
  if (indexing.length !== strain.length) return indexing
  return {
    length: indexing.length,
    step: indexing.step,
    patternIndex: indexing.patternIndex,
    fields: [...indexing.fields, ...strain.fields],
    values: { ...indexing.values, ...strain.values },
  }
}

/**
 * The fit the Strain panel shows for a step: the clicked pattern's when the step has it, else the
 * step's first; null for a step without one.
 */
export function stepFitOf(
  fits: readonly StepStrainFit[],
  patternIndex: number | null
): StepStrainFit | null {
  return (
    fits.find((fit) => fit.patternIndex === patternIndex) ?? fits[0] ?? null
  )
}

// ---------------------------------------------------------------------------
// The runs

export function isActiveRun(run: StrainRunItem): boolean {
  return (
    run.job.status === RunStatus.queued || run.job.status === RunStatus.running
  )
}

/** A run whose `strain.h5` can be read (its map and fits). */
export function isReadyRun(run: StrainRunItem): boolean {
  return (
    run.artifact.state === StrainArtifactState.ready &&
    Boolean(run.artifact.summary)
  )
}

/**
 * The run the Color Map shows: the URL's, else the newest ready one, else the newest (the list is
 * newest first); null for none.
 */
export function activeStrainRun(
  runs: readonly StrainRunItem[],
  strainId: number | undefined
): StrainRunItem | null {
  return (
    (strainId === undefined
      ? undefined
      : runs.find((run) => run.strain_id === strainId)) ??
    runs.find(isReadyRun) ??
    runs[0] ??
    null
  )
}

/** How the Color Map uses a strain run. */
export interface StrainUse {
  /** The colour is Strain. */
  colour: boolean
  /** The side panel's Strain tab is open. */
  panel: boolean
  /** A strain filter step is on. */
  filter: boolean
}

/** The runs the Color Map reads, and the one its URL must name. */
export interface ResolvedStrainRuns {
  /** The run the Strain colour and the Strain panel show (`activeStrainRun`). */
  active: StrainRunItem | null
  /**
   * The ready run whose fields the filter steps read: the active one when ready; else, beside an
   * Indexing colour, the newest ready one (the Strain colour shows the active run only); null for none.
   */
  filterRun: StrainRunItem | null
  /** The run the URL must name instead of its `strain` (missing, absent or another); undefined when it is right. */
  urlRun: number | undefined
}

/**
 * The strain runs the Color Map reads from `runs` (newest first; undefined while they load) and its
 * URL's `strain`. The URL names the run in use, so a copied link shows the same: beside an Indexing
 * colour, a strain filter step's run (a newer run not ready yet gives way to the ready one the steps
 * read); in the Strain colour, the active run; with the Strain panel open, the active run once ready.
 * A URL run absent from `runs` (another indexing run's, or removed) is replaced by the run resolved
 * whenever one of them uses it.
 */
export function resolveStrainRuns(
  runs: readonly StrainRunItem[] | undefined,
  urlId: number | undefined,
  use: StrainUse
): ResolvedStrainRuns {
  if (!runs) return { active: null, filterRun: null, urlRun: undefined }
  const active = activeStrainRun(runs, urlId)
  const filterRun =
    active && isReadyRun(active)
      ? active
      : use.colour
        ? null
        : (runs.find(isReadyRun) ?? null)
  const absent =
    urlId !== undefined && !runs.some((run) => run.strain_id === urlId)
  let want: number | undefined
  if (use.filter && !use.colour && filterRun) want = filterRun.strain_id
  else if (use.colour && active) want = active.strain_id
  else if (use.panel && active && (isReadyRun(active) || absent))
    want = active.strain_id
  else if (use.filter && absent && active) want = active.strain_id
  return {
    active,
    filterRun,
    urlRun: want !== undefined && want !== urlId ? want : undefined,
  }
}

/**
 * The strain fields are wanted (read, and joined onto the map's records): while the Clip & Filter
 * tab is open, or while a strain step is on. A step that is off applies to nothing, so it reads none.
 */
export function strainFieldsWanted(
  steps: readonly { on: boolean; field: string }[],
  filterPanelOpen: boolean
): boolean {
  return (
    filterPanelOpen ||
    steps.some((step) => step.on && isStrainField(step.field))
  )
}

/** The strain fields the filter steps read: joined onto `records` while wanted, else null. */
export function strainFilterFields(
  strain: StrainFields | undefined,
  records: MapRecords | undefined,
  frame: StrainFrame,
  wanted: boolean
): JoinedStrainFields | null {
  return wanted && strain && records
    ? joinStrainFieldsToMap(strain, records, frame)
    : null
}

/** A run as its selector names it: `S4 · grain A`, or `S4`. */
export function runText(run: StrainRunItem): string {
  return run.name ? `${run.label} · ${run.name}` : run.label
}

/** Why a run's map cannot be shown, as one line; null for a ready run. */
export function artifactText(run: StrainRunItem): string | null {
  switch (run.artifact.state) {
    case StrainArtifactState.ready:
      return run.artifact.summary ? null : `${run.label} has no summary`
    case StrainArtifactState.writing:
      return `${run.label}: ${runStatusText(run.job.status)}`
    case StrainArtifactState.missing:
      return `${run.label} has no strain.h5`
    case StrainArtifactState.unreadable:
      return `${run.label}'s strain.h5 cannot be read`
    case StrainArtifactState.not_responding:
      return `${run.label}'s strain.h5 is not responding`
  }
}

/**
 * A run's form as one line (`best · 0.5° · 110111 · beamline`): its patterns, residual cutoff
 * (`no cutoff` for none), fit mask and coordinates, each left out when the form does not hold it.
 */
export function settingsText(
  parameters: Readonly<Record<string, unknown>> | null | undefined
): string {
  if (!parameters) return "—"
  const parts: string[] = []
  const { patterns, max_residual_deg, fit_mask, coordinates } = parameters
  if (typeof patterns === "string") parts.push(patterns)
  else if (Array.isArray(patterns))
    parts.push(`patterns ${patterns.map(String).join(",")}`)
  if (typeof max_residual_deg === "number")
    parts.push(`${String(max_residual_deg)}°`)
  else if ("max_residual_deg" in parameters && max_residual_deg === null)
    parts.push("no cutoff")
  if (typeof fit_mask === "string") parts.push(fit_mask)
  if (typeof coordinates === "string") parts.push(coordinates)
  return parts.length > 0 ? parts.join(" · ") : "—"
}

export const STRAIN_POLL_MS = 5_000

/**
 * How often the runs are read again: every 5 s while one is queued or running (backed off after
 * failed reads), never for an indexing run that is gone or while every run has ended.
 */
export function runsRefetchInterval(
  runs: readonly StrainRunItem[] | undefined,
  error: unknown,
  failures: number
): number | false {
  if (isGone(error)) return false
  if (failures > 0) return backoff(STRAIN_POLL_MS, failures)
  return runs?.some(isActiveRun) ? STRAIN_POLL_MS : false
}

// ---------------------------------------------------------------------------
// The run form

export const COORDINATES = Object.values(StrainParamsV1Coordinates)
export type Coordinates = StrainParamsV1Coordinates
export const PATTERN_CHOICES = ["best", "all"] as const
export type PatternChoice = (typeof PATTERN_CHOICES)[number]
/** The fit mask's digits, in its order. */
export const FIT_PARAMETERS = ["a", "b", "c", "α", "β", "γ"] as const

/** The form as typed: text, so a value that does not parse is sent as typed (the server words why). */
export interface StrainFormValues {
  label: string
  coordinates: Coordinates
  patterns: PatternChoice
  /** Degrees; blank keeps every reflection. */
  maxResidual: string
  minReflections: string
  /** Six digits 0 or 1. */
  fitMask: string
  /** a, b, c (nm), α, β, γ (°), separated by commas or spaces; blank: the crystal file's. */
  referenceCell: string
  geometryPath: string
  crystalPath: string
}

/** The `strain/v1` defaults (`StrainParamsV1`). */
export const DEFAULT_STRAIN_FORM: StrainFormValues = {
  label: "",
  coordinates: "beamline",
  patterns: "best",
  maxResidual: "0.5",
  minReflections: "5",
  fitMask: "110111",
  referenceCell: "",
  geometryPath: "",
  crystalPath: "",
}

/** A typed number: the number, or the text as typed when it is not one. */
function numberOf(text: string): number | string {
  const trimmed = text.trim()
  const value = Number(trimmed)
  return trimmed !== "" && Number.isFinite(value) ? value : trimmed
}

/** The reference cell's six numbers, or the text as typed when it is not six numbers. */
function cellOf(text: string): number[] | string {
  const parts = text.trim().split(/[\s,]+/)
  const values = parts.map(Number)
  return values.length === 6 && values.every(Number.isFinite)
    ? values
    : text.trim()
}

/**
 * The request a form makes (`StrainParamsV1`): blank optional values left out (the server's
 * defaults), a blank residual cutoff null (no cutoff). `depthUm`, Refine 1's alone, is added when
 * given: a run uses each frame's stored depth.
 */
export function strainRequest(
  values: StrainFormValues,
  depthUm?: string
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    coordinates: values.coordinates,
    patterns: values.patterns,
    max_residual_deg:
      values.maxResidual.trim() === "" ? null : numberOf(values.maxResidual),
    min_reflections: numberOf(values.minReflections),
    fit_mask: values.fitMask,
  }
  if (values.label.trim() !== "") body.label = values.label.trim()
  if (values.referenceCell.trim() !== "")
    body.reference_cell = cellOf(values.referenceCell)
  if (values.geometryPath.trim() !== "")
    body.geometry_path = values.geometryPath.trim()
  if (values.crystalPath.trim() !== "")
    body.crystal_path = values.crystalPath.trim()
  if (depthUm !== undefined && depthUm.trim() !== "")
    body.depth_um = numberOf(depthUm)
  return body
}

/** The state of the form's check, as Run Strain reads it. */
export interface StrainCheckState {
  /** The run is being created. */
  creating: boolean
  /** The values changed since the last check, or a check is running. */
  checking: boolean
  /** The check is of the values shown (not of earlier ones). */
  checkedCurrent: boolean
  /** The report shown is an earlier check's, kept while this one runs. */
  placeholder: boolean
  /** The check waits for the network. */
  paused: boolean
  checkSucceeded: boolean
  /** The report's verdict; undefined without one. */
  valid: boolean | undefined
  /** The errors shown (the report's, or a refused submission's). */
  errors: number
}

/**
 * Run Strain is on only after a successful check of exactly the values shown that found them
 * valid: never while a check runs or waits, on an earlier check's report, after a failed check, or
 * with errors.
 */
export function canRunStrain(state: StrainCheckState): boolean {
  return (
    !state.creating &&
    !state.checking &&
    state.checkedCurrent &&
    !state.placeholder &&
    !state.paused &&
    state.checkSucceeded &&
    state.valid === true &&
    state.errors === 0
  )
}

/** The fit mask with one digit switched. */
export function toggleFitMask(mask: string, index: number): string {
  const digits = mask.padEnd(6, "0").slice(0, 6).split("")
  digits[index] = digits[index] === "1" ? "0" : "1"
  return digits.join("")
}

const FIELD_LABELS: Record<string, string> = {
  label: "Label",
  coordinates: "Coordinates",
  patterns: "Patterns",
  max_residual_deg: "Residual cutoff",
  min_reflections: "Min reflections",
  fit_mask: "Fit mask",
  reference_cell: "Reference cell",
  depth_um: "Depth",
  geometry_path: "Geometry file",
  crystal_path: "Crystal file",
}

/** An issue as one line: its field's label and the message ("Fit mask: must hold …"). */
export function issueText(issue: ProblemItem): string {
  const field = issue.loc.find(
    (part): part is string => typeof part === "string" && part in FIELD_LABELS
  )
  return field
    ? `${FIELD_LABELS[field] ?? field}: ${issue.message}`
    : issue.message
}
