// The Color Map's filter steps and clip: which records they keep, the count after each, the clip's
// plane in the plotted axes, and the 3D view's presets. Pure functions of the map product, the
// map fields product (`GET …/map/fields`, the same records in the same order) and the settings.
import type { MapFields, MapProduct } from "@/api"
import type { CameraView, CloudPlane, GuideLine, SelectionPair } from "@/viz"
import type { ClipSettings, FilterStep } from "./viewer-slices"

const S2 = Math.SQRT1_2

/**
 * The plane normals made of two axes (lauelab's definitions): H = (Y + Z)/√2 along the sample
 * surface and F = (−Y + Z)/√2 normal to it, for the motors and for the lab frame.
 */
const DERIVED_NORMALS: Record<string, Record<string, number>> = {
  Hlab: { Ylab: S2, Zlab: S2 },
  Flab: { Ylab: -S2, Zlab: S2 },
  H: { Y: S2, Z: S2 },
  F: { Y: -S2, Z: S2 },
}

/** A normal's weights on the plotted axes (one per axis), or null when it cannot be made of them. */
export function normalWeights(
  name: string,
  axes: readonly string[]
): number[] | null {
  const k = axes.indexOf(name)
  if (k >= 0) return axes.map((_, i) => (i === k ? 1 : 0))
  const derived = DERIVED_NORMALS[name]
  if (!derived) return null
  const weights = axes.map(() => 0)
  for (const [axis, w] of Object.entries(derived)) {
    const j = axes.indexOf(axis)
    if (j < 0) return null
    weights[j] = w
  }
  return weights
}

/** The clip's normals for these axes: each plotted axis, then H and F where they can be made. */
export function normalChoices(axes: readonly string[]): string[] {
  return [
    ...axes,
    ...Object.keys(DERIVED_NORMALS).filter(
      (name) => !axes.includes(name) && normalWeights(name, axes) !== null
    ),
  ]
}

/** The clip's normal: the chosen one when these axes make it, else the last plotted axis. */
export function clipNormal(
  clip: ClipSettings,
  axes: readonly string[]
): string {
  return clip.normal !== null && normalWeights(clip.normal, axes) !== null
    ? clip.normal
    : (axes[axes.length - 1] ?? "")
}

/** The fields product describes the map's records: the same count and keys, in order. */
export function fieldsMatch(
  fields: MapFields | undefined,
  product: MapProduct
): fields is MapFields {
  if (!fields || fields.length !== product.length) return false
  for (let i = 0; i < fields.length; i++)
    if (
      fields.step[i] !== product.step[i] ||
      fields.patternIndex[i] !== product.patternIndex[i]
    )
      return false
  return true
}

/** Each record's coordinate along the clip's normal (µm), and their finite range. */
export interface Projection {
  values: Float64Array
  range: [number, number] | null
}

export function projectRecords(
  product: MapProduct,
  weights: readonly number[]
): Projection {
  const columns = [product.x, product.y, product.z]
  const values = new Float64Array(product.length)
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i < product.length; i++) {
    let s = 0
    for (let k = 0; k < weights.length; k++) {
      const w = weights[k] as number
      if (w !== 0) s += w * (columns[k]?.[i] ?? NaN)
    }
    values[i] = s
    if (Number.isFinite(s)) {
      if (s < lo) lo = s
      if (s > hi) hi = s
    }
  }
  return { values, range: lo <= hi ? [lo, hi] : null }
}

/** The plane's position: the stored one when it names this run and normal, else the middle of the range. */
export function clipPosition(
  clip: ClipSettings,
  indexingId: number,
  normal: string,
  range: [number, number] | null
): number | null {
  if (
    clip.position &&
    clip.position.indexingId === indexingId &&
    clip.position.normal === normal
  )
    return clip.position.value
  return range ? (range[0] + range[1]) / 2 : null
}

/**
 * A step's test. A step without a typed bound keeps every record; otherwise a record without the
 * value (NaN) is left out, and a bound not typed yet (one of "in") passes.
 */
export function passes(step: FilterStep, value: number): boolean {
  const { op, low, high } = step
  const typed = (op !== "le" && low !== null) || (op !== "ge" && high !== null)
  if (!typed) return true
  if (!Number.isFinite(value)) return false
  if ((op === "ge" || op === "in") && low !== null && value < low) return false
  if ((op === "le" || op === "in") && high !== null && value > high)
    return false
  return true
}

export interface FilterResult {
  /** 1 per kept record. */
  keep: Uint8Array
  /** The records kept after each step and every step above it; null for a step that is off or cannot apply. */
  stepCounts: (number | null)[]
  /** Kept after the clip too; null when the clip is off. */
  clipCount: number | null
  kept: number
  /**
   * Every step that is on applied: false while one's field has no values (its fields load, failed,
   * or do not describe the map), so the kept records are not yet what the steps ask for.
   */
  complete: boolean
}

/**
 * The records the steps (in order) and then the clip keep. A step whose field the fields product
 * lacks, or every step while the fields do not match the map, applies to no record (its count is
 * null, and the result is not `complete`). The clip keeps the records within thickness / 2 of the plane (a slab) or on the side its
 * normal points to (a half-space), the others when inverted.
 */
export function filterRecords(
  product: MapProduct,
  fields: MapFields | null,
  steps: readonly FilterStep[],
  clip: {
    settings: ClipSettings
    projection: Projection
    position: number | null
  } | null
): FilterResult {
  const n = product.length
  const keep = new Uint8Array(n).fill(1)
  let alive = n
  const stepCounts = steps.map((step) => {
    const values = step.on ? fields?.values[step.field] : undefined
    if (!values) return null
    alive = 0
    for (let i = 0; i < n; i++)
      if (keep[i]) {
        if (passes(step, values[i] as number)) alive++
        else keep[i] = 0
      }
    return alive
  })
  let clipCount: number | null = null
  if (clip && clip.settings.on && clip.position !== null) {
    const { kind, thickness, invert } = clip.settings
    const { values } = clip.projection
    const p = clip.position
    alive = 0
    for (let i = 0; i < n; i++)
      if (keep[i]) {
        const s = values[i] as number
        let inside = kind === "slab" ? Math.abs(s - p) <= thickness / 2 : s >= p
        if (!Number.isFinite(s)) inside = false
        else if (invert) inside = !inside
        if (inside) alive++
        else keep[i] = 0
      }
    clipCount = alive
  }
  const complete = steps.every((step, i) => !step.on || stepCounts[i] !== null)
  return { keep, stepCounts, clipCount, kept: alive, complete }
}

/** The kept records' distinct (step, pattern) pairs with a pattern: "Use as selection". */
export function keptPairs(
  product: MapProduct,
  keep: Uint8Array
): SelectionPair[] {
  const seen = new Set<string>()
  const pairs: SelectionPair[] = []
  for (let i = 0; i < product.length; i++) {
    const pattern = product.patternIndex[i] as number
    if (!keep[i] || pattern < 0) continue
    const step = product.step[i] as number
    const key = `${String(step)}:${String(pattern)}`
    if (seen.has(key)) continue
    seen.add(key)
    pairs.push([step, pattern])
  }
  return pairs
}

/** The clip's plane in the 3D view: n·p = position. */
export function cloudPlane(
  weights: readonly number[],
  position: number
): CloudPlane {
  return {
    normal: [weights[0] ?? 0, weights[1] ?? 0, weights[2] ?? 0],
    offset: position,
  }
}

/** The clip seen edge-on in the 2D view: the slab's two planes (dashed) or the half-space's one. */
export function clipGuides(
  weights: readonly number[],
  kind: ClipSettings["kind"],
  position: number,
  thickness: number
): GuideLine[] {
  const [a = 0, b = 0] = weights
  if (a === 0 && b === 0) return []
  return kind === "slab"
    ? [
        { a, b, c: position - thickness / 2, dashed: true },
        { a, b, c: position + thickness / 2, dashed: true },
      ]
    : [{ a, b, c: position }]
}

/** The 3D view's automatic view: the second axis up, the third toward the right and away. */
export const HOME_VIEW: CameraView = {
  direction: [-0.55, 0.45, -0.7],
  up: [0, 1, 0],
}

/** A preset's button text and tooltip and the camera. */
export interface MapViewPreset {
  label: string
  title: string
  view: CameraView
}

/**
 * The 3D view's presets: along each plotted axis (the second axis up; from above for the second),
 * and along the sample-surface normal F when the plotted axes make it. With X lab, Y lab, Z lab
 * plotted, Y is up and the beam (Z) points right along X and Y.
 */
export function viewPresets(
  axes: readonly string[],
  labels: readonly string[]
): MapViewPreset[] {
  const name = (k: number) => labels[k] ?? axes[k] ?? ""
  const presets: MapViewPreset[] = [
    {
      label: name(0),
      title: `Look along ${name(0)}`,
      view: { direction: [-1, 0, 0], up: [0, 1, 0] },
    },
    {
      label: name(1),
      title: `Look down ${name(1)}`,
      view: { direction: [0, 1, 0], up: [1, 0, 0] },
    },
    {
      label: name(2),
      title: `Look along ${name(2)}`,
      view: { direction: [0, 0, -1], up: [0, 1, 0] },
    },
  ]
  const plotted = (axis: string) => axes.includes(axis)
  const [normal, along] =
    plotted("Flab") || plotted("F")
      ? [null, null]
      : normalWeights("Flab", axes)
        ? [normalWeights("Flab", axes), normalWeights("Hlab", axes)]
        : [normalWeights("F", axes), normalWeights("H", axes)]
  if (normal && along)
    presets.push({
      label: "⊥ surface",
      title: "Look along the sample-surface normal (F)",
      view: {
        direction: [normal[0] ?? 0, normal[1] ?? 0, normal[2] ?? 0],
        up: [along[0] ?? 0, along[1] ?? 0, along[2] ?? 0],
      },
    })
  return presets
}

/** Short axis names for buttons and tables: "X lab (um)" → "X lab". */
export function shortLabel(label: string): string {
  return label.replace(/\s*\((um|µm)\)\s*$/, "")
}

/** The field labels the filter table shows, in the summary's order (the axes as the axis menus name them). */
export function unitLabel(label: string): string {
  return label.replace("(um)", "(µm)")
}
