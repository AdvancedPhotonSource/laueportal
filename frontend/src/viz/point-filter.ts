// A filter on a view's points, shared by the 2D scatter and the 3D view: which points it keeps, and
// how the views draw the others (faint under the kept ones, or not at all).

export type FilteredStyle = "dim" | "hide"

export interface PointFilter {
  /** 1 per kept point, 0 per point the filter leaves out; one entry per point. */
  keep: Uint8Array
  style: FilteredStyle
}

/**
 * The colours and the dimmed points a filter makes of packed colours: "hide" sets the left-out
 * points' colour to 0 (not drawn, picked or selected); "dim" keeps the colours and marks those
 * points 1 in `dimmed`. Without a filter (or one of another length) both stay as they are.
 */
export function applyPointFilter(
  colors: Uint32Array,
  filter: PointFilter | null | undefined
): { colors: Uint32Array; dimmed: Uint8Array | null } {
  if (!filter || filter.keep.length !== colors.length)
    return { colors, dimmed: null }
  const { keep } = filter
  if (filter.style === "hide") {
    const out = new Uint32Array(colors)
    for (let i = 0; i < out.length; i++) if (keep[i] === 0) out[i] = 0
    return { colors: out, dimmed: null }
  }
  const dimmed = new Uint8Array(keep.length)
  for (let i = 0; i < keep.length; i++) dimmed[i] = keep[i] === 0 ? 1 : 0
  return { colors, dimmed }
}
