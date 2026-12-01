// The 3D view's per-point data, as plain arrays for VTK.js: which points are drawn, their
// positions and colours, and the linked selection mapped onto them (the selected ringed, the
// others dimmed, as the 2D views do).

/** A dimmed point shows its colour at this alpha over the background (opacity 0.2). */
export const DIM_ALPHA = 0.2

/** The points to draw: a visible colour (alpha > 0 in the packed colour) and finite x, y, z. */
export function drawnPoints(
  packed: Uint32Array,
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  z: ArrayLike<number>
): Int32Array {
  const out = new Int32Array(packed.length)
  let n = 0
  for (let i = 0; i < packed.length; i++) {
    if (
      (packed[i] as number) >>> 24 !== 0 &&
      Number.isFinite(x[i]) &&
      Number.isFinite(y[i]) &&
      Number.isFinite(z[i])
    )
      out[n++] = i
  }
  return out.slice(0, n)
}

/** x, y, z interleaved (VTK.js's points). */
export function interleave(
  x: ArrayLike<number>,
  y: ArrayLike<number>,
  z: ArrayLike<number>
): Float32Array {
  const out = new Float32Array(3 * x.length)
  for (let i = 0; i < x.length; i++) {
    out[3 * i] = x[i] as number
    out[3 * i + 1] = y[i] as number
    out[3 * i + 2] = z[i] as number
  }
  return out
}

/** [xmin, xmax, ymin, ymax, zmin, zmax] */
export type Bounds = [number, number, number, number, number, number]

/** The bounds of the drawn points; null without points. */
export function boundsOf(xyz: Float32Array, ids: Int32Array): Bounds | null {
  if (ids.length === 0) return null
  const b: Bounds = [
    Infinity,
    -Infinity,
    Infinity,
    -Infinity,
    Infinity,
    -Infinity,
  ]
  for (const i of ids) {
    for (let k = 0; k < 3; k++) {
      const v = xyz[3 * i + k] as number
      if (v < (b[2 * k] as number)) b[2 * k] = v
      if (v > (b[2 * k + 1] as number)) b[2 * k + 1] = v
    }
  }
  return b
}

/** VTK.js vertex cells for these points: [1, id, 1, id, …]. */
export function vertexCells(ids: Int32Array): Uint32Array {
  const out = new Uint32Array(2 * ids.length)
  for (let k = 0; k < ids.length; k++) {
    out[2 * k] = 1
    out[2 * k + 1] = ids[k] as number
  }
  return out
}

/**
 * Per point r, g, b bytes from the packed colours (0xAABBGGRR, as the scatter packs them). With a
 * selection (1 = selected), the other points are dimmed: their colour at DIM_ALPHA over the
 * background (opaque, so depth sorting stays exact).
 */
export function pointRgb(
  packed: Uint32Array,
  selected: Uint8Array | null,
  background: readonly [number, number, number]
): Uint8Array {
  const out = new Uint8Array(3 * packed.length)
  const [br, bg, bb] = background
  for (let i = 0; i < packed.length; i++) {
    const c = packed[i] as number
    const r = c & 0xff
    const g = (c >>> 8) & 0xff
    const b = (c >>> 16) & 0xff
    if (selected && !selected[i]) {
      out[3 * i] = Math.round(r * DIM_ALPHA + br * (1 - DIM_ALPHA))
      out[3 * i + 1] = Math.round(g * DIM_ALPHA + bg * (1 - DIM_ALPHA))
      out[3 * i + 2] = Math.round(b * DIM_ALPHA + bb * (1 - DIM_ALPHA))
    } else {
      out[3 * i] = r
      out[3 * i + 1] = g
      out[3 * i + 2] = b
    }
  }
  return out
}

/** The drawn points that are selected (they get a ring). */
export function ringedPoints(
  drawn: Int32Array,
  selected: Uint8Array | null
): Int32Array {
  if (!selected) return new Int32Array(0)
  return drawn.filter((i) => selected[i] === 1)
}

/** A point a filter leaves out shows its colour at this alpha over the background (opacity 0.15). */
export const FILTERED_ALPHA = 0.15

/**
 * The drawn points split by a filter's `keep` (1 kept): the kept ones, and the others. Without a
 * filter (or one of another length) every drawn point is kept.
 */
export function splitDrawn(
  drawn: Int32Array,
  keep: Uint8Array | null,
  count: number
): { kept: Int32Array; left: Int32Array } {
  if (!keep || keep.length !== count)
    return { kept: drawn, left: new Int32Array(0) }
  return {
    kept: drawn.filter((i) => keep[i] === 1),
    left: drawn.filter((i) => keep[i] !== 1),
  }
}

/** r, g, b bytes at `alpha` over the background (opaque). */
export function fadedRgb(
  rgb: Uint8Array,
  background: readonly [number, number, number],
  alpha: number
): Uint8Array {
  const out = new Uint8Array(rgb.length)
  for (let i = 0; i < rgb.length; i++)
    out[i] = Math.round(
      (rgb[i] as number) * alpha + (background[i % 3] as number) * (1 - alpha)
    )
  return out
}

type V3 = readonly [number, number, number]
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const scale3 = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const unit3 = (a: V3): V3 => scale3(a, 1 / (Math.hypot(...a) || 1))
const cross3 = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

/**
 * The plane n·p = offset cut by the box: the polygon where it crosses the box's edges, in order
 * around it; empty when the plane misses the box. A flat box (one side 0) that the plane contains
 * gives its square (`planeSquare`).
 */
export function planeCut(normal: V3, offset: number, bounds: Bounds): V3[] {
  const [x0, x1, y0, y1, z0, z1] = bounds
  const corners: V3[] = []
  for (const x of [x0, x1])
    for (const y of [y0, y1]) for (const z of [z0, z1]) corners.push([x, y, z])
  const side = corners.map((p) => dot3(normal, p) - offset)
  const size = Math.max(Math.hypot(x1 - x0, y1 - y0, z1 - z0), 1e-9)
  const eps = 1e-9 * size * (Math.hypot(...normal) || 1)
  if (side.every((d) => Math.abs(d) <= eps))
    return planeSquare(normal, offset, bounds)
  const points: V3[] = []
  const keep = (p: V3) => {
    const seen = points.some(
      (q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= 1e-9 * size
    )
    if (!seen) points.push(p)
  }
  // The 12 edges join corners that differ in one coordinate (corner index bits 4 = x, 2 = y, 1 = z).
  for (let i = 0; i < 8; i++)
    for (const bit of [4, 2, 1]) {
      const j = i | bit
      if (j === i) continue
      const p = corners[i] as V3
      const q = corners[j] as V3
      const dp = side[i] as number
      const dq = side[j] as number
      if (Math.abs(dp) <= eps) keep(p)
      if (Math.abs(dq) <= eps) keep(q)
      if ((dp < -eps && dq > eps) || (dp > eps && dq < -eps))
        keep(add3(p, scale3(add3(q, scale3(p, -1)), dp / (dp - dq))))
    }
  if (points.length < 3) return []
  const n = unit3(normal)
  const centre = scale3(points.reduce(add3, [0, 0, 0]), 1 / points.length)
  const u = unit3(add3(points[0] as V3, scale3(centre, -1)))
  const v = cross3(n, u)
  const angle = (p: V3) => {
    const d = add3(p, scale3(centre, -1))
    return Math.atan2(dot3(d, v), dot3(d, u))
  }
  return points.sort((a, b) => angle(a) - angle(b))
}

/** The plane n·p = offset as a square through the box's centre projected on it, covering the box. */
function planeSquare(normal: V3, offset: number, bounds: Bounds): V3[] {
  const len = Math.hypot(...normal) || 1
  const n = scale3(normal, 1 / len)
  const [x0, x1, y0, y1, z0, z1] = bounds
  const centre: V3 = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2]
  const size: V3 = [x1 - x0, y1 - y0, z1 - z0]
  const c = add3(centre, scale3(n, offset / len - dot3(n, centre)))
  // Two unit vectors in the plane: u from the axis least aligned with n, v = n × u.
  const axes: V3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]
  const e = axes.reduce((best, axis) =>
    Math.abs(dot3(n, axis)) < Math.abs(dot3(n, best)) ? axis : best
  )
  const u = unit3(add3(e, scale3(n, -dot3(n, e))))
  const v = cross3(n, u)
  // Each side covers the box's extent along it (a little more), so the square frames the cut.
  const extent = (w: V3) =>
    ((Math.abs(w[0]) * size[0] +
      Math.abs(w[1]) * size[1] +
      Math.abs(w[2]) * size[2]) /
      2) *
      1.04 || 1
  const hu = extent(u)
  const hv = extent(v)
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([a = 0, b = 0]) => add3(c, add3(scale3(u, hu * a), scale3(v, hv * b))))
}
