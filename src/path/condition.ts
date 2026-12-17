import { config } from '../config'
import type { Stroke } from './stroke'

/**
 * Path conditioning — the forgiveness stage (PLAN.md §5.1, §12.9).
 *
 * Turns a finished M2 stroke polyline into a road polyline that a young player can actually drive:
 *   Stage A — Gaussian smoothing along arc length (window config.strokeSmoothWindowUnits) kills
 *             hand tremor / jitter.
 *   Stage B — curvature floor: every turn tighter than config.minTurnRadiusUnits is relaxed up to
 *             the floor, while turns already looser than the floor are left with their real radius
 *             (a deliberately drawn hairpin stays tight and crash-capable).
 * Endpoints are anchored: sample 0 and the last sample never move (M4 spawns the car at sample 0).
 * The result is re-resampled at config.strokeSampleStepUnits.
 *
 * Stage B works in heading space (turn angles between unit-length segments) because that keeps
 * the stroke's arc length and shape intact:
 *   - Each turn tighter than the floor has its excess "spilled" into neighbouring turns (local
 *     diffusion). A tight arc therefore spreads into a wider, gentler arc of the floor radius,
 *     while total turning is preserved and untouched parts of the stroke keep their turn angles.
 *   - The spilled headings are integrated and the small endpoint drift is closed with a damped
 *     minimum-norm heading correction, alternating with the diffusion until both agree.
 * If a small closed loop is too short to hold its total turning at the floor radius, its geometry
 * is inflated about the shared anchor so the extra length can carry the wider loop.
 */

/** Internal mutable ground-plane point [x, z]. */
type Pt = [number, number]

// Algorithm precision constants (not gameplay tunables).
/** Safety factor on the radius floor: discrete resampling can shave a few percent off a radius. */
const FLOOR_SAFETY = 1.05
/** Damped Gauss-Newton gain for the endpoint-closing heading correction (1 oscillates). */
const ENDPOINT_GAIN = 0.5
/** Endpoint drift tolerance in world units; the exact anchors are written back afterwards. */
const ENDPOINT_TOLERANCE = 1e-4
/** Outer diffusion ↔ endpoint-correction passes cap. */
const MAX_OUTER_PASSES = 400
/** Spill passes cap per diffusion call (each pass resolves one violating turn). */
const MAX_SPILL_PASSES = 10000
/** Endpoint drift below this counts as a closed loop for the inflation fallback (world units). */
const CLOSED_LOOP_TOLERANCE = 0.75
/** Inflated-loop retry cap and extra-length cushions. */
const MAX_INFLATE_TRIES = 8
const INFLATE_MIN_SCALE = 1.35
const INFLATE_LENGTH_FACTOR = 1.35
/** Below this radius difference the heading matrix is treated as singular. */
const MATRIX_EPSILON = 1e-9

/**
 * Condition a finished stroke (Stage A smoothing + Stage B curvature floor) and return the road
 * polyline as a new Stroke, resampled at config.strokeSampleStepUnits with anchored endpoints.
 */
export function conditionStroke(stroke: Stroke): Stroke {
  const count = stroke.pointCount
  const input: Pt[] = []
  for (let i = 0; i < count; i++) {
    input.push([stroke.points[i * 2], stroke.points[i * 2 + 1]])
  }
  if (input.length < 3) {
    return {
      points: stroke.points.slice(0, count * 2),
      pointCount: count,
      lengthUnits: stroke.lengthUnits,
    }
  }

  const step = config.strokeSampleStepUnits
  const floor = config.minTurnRadiusUnits
  const target = floor * FLOOR_SAFETY

  // Stage A: arc-length Gaussian smoothing on the fixed-step resample, endpoints anchored.
  let pts = resampleAtStep(input, step)
  pts = gaussianSmooth(pts, config.strokeSmoothWindowUnits)

  // Stage B: heading-space curvature floor (see file header).
  let uniform = resampleUniform(pts, step)
  let solution = solveHeadings(uniform.pts, uniform.h, target)
  if (!solution.feasible) {
    // Tight loop / spiral too short for its total turning at the floor radius: inflate the shape
    // (extra length gives the diffusion room to spread turns) and solve again.
    for (let attempt = 0; attempt < MAX_INFLATE_TRIES && !solution.feasible; attempt++) {
      const totalTurn = Math.abs(solution.totalTurn)
      const neededSegments =
        totalTurn > 1e-6
          ? Math.ceil((totalTurn * INFLATE_LENGTH_FACTOR) / solution.cap) + 1
          : solution.m + 2
      const scale = Math.max(INFLATE_MIN_SCALE, neededSegments / Math.max(1, solution.m))
      pts = inflatePreservingEndpoints(pts, scale)
      uniform = resampleUniform(pts, step)
      solution = solveHeadings(uniform.pts, uniform.h, target)
    }
  }

  const output = solution.feasible ? resampleAtStep(solution.pts, step) : resampleAtStep(uniform.pts, step)
  // Anchor both endpoints exactly (M4 spawns at sample 0; the end matches the drawn stroke end).
  output[0] = [input[0][0], input[0][1]]
  output[output.length - 1] = [input[input.length - 1][0], input[input.length - 1][1]]

  const flat = new Float32Array(output.length * 2)
  let lengthUnits = 0
  for (let i = 0; i < output.length; i++) {
    flat[i * 2] = output[i][0]
    flat[i * 2 + 1] = output[i][1]
    if (i > 0) {
      lengthUnits += Math.hypot(output[i][0] - output[i - 1][0], output[i][1] - output[i - 1][1])
    }
  }

  const minRadius = minTurnRadius(output)
  if (import.meta.env?.DEV) {
    const radiusText = Number.isFinite(minRadius.radius) ? `${minRadius.radius.toFixed(2)}u` : '∞'
    console.log(
      `[path.condition] min turn radius ${radiusText} (floor ${floor}u) · length ${lengthUnits.toFixed(1)}u`,
    )
  }

  return { points: flat, pointCount: output.length, lengthUnits }
}

// ---------------------------------------------------------------------------
// Stage A — arc-length Gaussian smoothing
// ---------------------------------------------------------------------------

/** Resample a polyline at fixed `step` arc-length intervals; both endpoints are preserved exactly. */
function resampleAtStep(pts: readonly Pt[], step: number): Pt[] {
  const n = pts.length
  if (n < 2) return pts.map((p) => [p[0], p[1]])
  const cumulative = cumulativeLengths(pts)
  const total = cumulative[n - 1]
  if (total < 1e-9) return [[pts[0][0], pts[0][1]]]

  const targets: number[] = []
  for (let s = 0; s <= total - 1e-6; s += step) targets.push(s)
  if (targets.length === 0 || total - targets[targets.length - 1] > 1e-4) targets.push(total)

  const out: Pt[] = []
  let seg = 1
  for (const t of targets) {
    while (seg < n - 1 && cumulative[seg] < t) seg++
    while (seg > 1 && cumulative[seg - 1] > t) seg--
    const s0 = cumulative[seg - 1]
    const s1 = cumulative[seg]
    const f = s1 - s0 > 1e-12 ? (t - s0) / (s1 - s0) : 0
    out.push([
      pts[seg - 1][0] + (pts[seg][0] - pts[seg - 1][0]) * f,
      pts[seg - 1][1] + (pts[seg][1] - pts[seg - 1][1]) * f,
    ])
  }
  out[0] = [pts[0][0], pts[0][1]]
  out[out.length - 1] = [pts[n - 1][0], pts[n - 1][1]]
  return out
}

/**
 * Resample at a uniform spacing h = total / m with m = floor(total / step) — all segments equal,
 * so the heading-space curvature constraint is a clean bound on consecutive heading differences.
 */
function resampleUniform(pts: readonly Pt[], step: number): { pts: Pt[]; h: number } {
  const n = pts.length
  if (n < 2) return { pts: pts.map((p) => [p[0], p[1]]), h: step }
  const cumulative = cumulativeLengths(pts)
  const total = cumulative[n - 1]
  if (total < 1e-9) return { pts: [[pts[0][0], pts[0][1]]], h: step }

  const m = Math.max(1, Math.floor(total / step + 1e-9))
  const h = total / m
  const out: Pt[] = []
  let seg = 1
  for (let k = 0; k <= m; k++) {
    const t = k * h
    while (seg < n - 1 && cumulative[seg] < t) seg++
    while (seg > 1 && cumulative[seg - 1] > t) seg--
    const s0 = cumulative[seg - 1]
    const s1 = cumulative[seg]
    const f = s1 - s0 > 1e-12 ? (t - s0) / (s1 - s0) : 0
    out.push([
      pts[seg - 1][0] + (pts[seg][0] - pts[seg - 1][0]) * f,
      pts[seg - 1][1] + (pts[seg][1] - pts[seg - 1][1]) * f,
    ])
  }
  out[0] = [pts[0][0], pts[0][1]]
  out[m] = [pts[n - 1][0], pts[n - 1][1]]
  return { pts: out, h }
}

function cumulativeLengths(pts: readonly Pt[]): Float64Array {
  const n = pts.length
  const cumulative = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    cumulative[i] =
      cumulative[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  }
  return cumulative
}

/**
 * Stage A tremor filter: Gaussian weighted average along arc length with sigma = window / 2,
 * truncated at ±window units. Sample 0 and the last sample stay anchored.
 */
function gaussianSmooth(pts: readonly Pt[], windowUnits: number): Pt[] {
  const n = pts.length
  if (n < 3 || windowUnits <= 0) return pts.map((p) => [p[0], p[1]])
  const cumulative = cumulativeLengths(pts)
  const sigma = Math.max(windowUnits / 2, 1e-6)
  const out: Pt[] = []
  for (let i = 0; i < n; i++) {
    if (i === 0 || i === n - 1) {
      out.push([pts[i][0], pts[i][1]])
      continue
    }
    let sumX = 0
    let sumZ = 0
    let sumW = 0
    for (let j = 0; j < n; j++) {
      const d = cumulative[j] - cumulative[i]
      if (d > windowUnits) break
      if (d < -windowUnits) continue
      const w = Math.exp(-0.5 * (d / sigma) * (d / sigma))
      sumX += pts[j][0] * w
      sumZ += pts[j][1] * w
      sumW += w
    }
    out.push([sumX / sumW, sumZ / sumW])
  }
  return out
}

// ---------------------------------------------------------------------------
// Stage B — heading-space curvature floor
// ---------------------------------------------------------------------------

interface HeadingSolution {
  feasible: boolean
  /** Integrated uniform polyline (m + 1 points) when feasible. */
  pts: Pt[]
  /** Segment spacing h. */
  h: number
  /** Segment count m. */
  m: number
  /** Max turn per vertex at the target radius, for this spacing. */
  cap: number
  /** Signed sum of interior turn angles. */
  totalTurn: number
  /** Remaining endpoint drift. */
  residual: number
}

/** Empty (infeasible) solution carrying the values the inflation fallback needs. */
function infeasibleSolution(
  totalTurn: number,
  cap: number,
  m: number,
  h: number,
  residual: number,
): HeadingSolution {
  return { feasible: false, pts: [], h, m, cap, totalTurn, residual }
}

function wrapAngle(angle: number): number {
  let a = angle
  while (a > Math.PI) a -= 2 * Math.PI
  while (a < -Math.PI) a += 2 * Math.PI
  return a
}

/**
 * Find a uniform-segment polyline (spacing h, m segments, same endpoints as `u`) with every
 * interior turn ≤ cap = 2·asin(h / (2·target)) radii, i.e. local turn radius ≥ target.
 * Turns already inside the cap are untouched; violating turns diffuse locally to neighbours.
 */
function solveHeadings(u: readonly Pt[], h: number, target: number): HeadingSolution {
  const m = u.length - 1
  if (m < 2) {
    return { feasible: true, pts: u.map((p) => [p[0], p[1]]), h, m, cap: Math.PI, totalTurn: 0, residual: 0 }
  }
  const p0 = u[0]
  const pEnd = u[m]
  const dxEnd = pEnd[0] - p0[0]
  const dzEnd = pEnd[1] - p0[1]

  const theta = new Float64Array(m)
  for (let j = 0; j < m; j++) {
    theta[j] = Math.atan2(u[j + 1][1] - u[j][1], u[j + 1][0] - u[j][0])
  }
  const phi = new Float64Array(m - 1)
  let totalTurn = 0
  for (let j = 0; j < m - 1; j++) {
    phi[j] = wrapAngle(theta[j + 1] - theta[j])
    totalTurn += phi[j]
  }

  // Discrete curvature: three unit-spaced points turning by φ have circumradius h / (2·sin(φ/2)).
  const cap = 2 * Math.asin(Math.min(1, h / (2 * target)))
  // Local spill cannot absorb more signed turn than the whole chain can hold.
  if (Math.abs(totalTurn) > (m - 1) * cap * 0.92) {
    return infeasibleSolution(totalTurn, cap, m, h, Infinity)
  }

  let residual = Infinity
  for (let outer = 0; outer < MAX_OUTER_PASSES; outer++) {
    if (!spillTurns(phi, cap)) return infeasibleSolution(totalTurn, cap, m, h, residual)

    // Integrate headings from the anchored start point and measure the endpoint drift.
    for (let j = 1; j < m; j++) theta[j] = theta[j - 1] + phi[j - 1]
    let ex = 0
    let ez = 0
    for (let j = 0; j < m; j++) {
      ex += Math.cos(theta[j])
      ez += Math.sin(theta[j])
    }
    ex *= h
    ez *= h
    const rx = dxEnd - ex
    const rz = dzEnd - ez
    residual = Math.hypot(rx, rz)
    if (residual < ENDPOINT_TOLERANCE) {
      const out = integrate(p0, theta, h)
      out[0] = [p0[0], p0[1]]
      out[m] = [pEnd[0], pEnd[1]]
      return { feasible: true, pts: out, h, m, cap, totalTurn, residual }
    }

    // Damped minimum-norm heading correction to close the endpoint drift.
    // dF/dθ_j = h·n_j with n_j = (−sin θ_j, cos θ_j); δ_j = gain/h · n_jᵀ A⁻¹ Δ, A = Σ n_j n_jᵀ.
    let axx = 0
    let axz = 0
    let azz = 0
    for (let j = 0; j < m; j++) {
      const c = Math.cos(theta[j])
      const s = Math.sin(theta[j])
      axx += s * s
      axz += -s * c
      azz += c * c
    }
    const det = axx * azz - axz * axz
    if (Math.abs(det) < MATRIX_EPSILON) {
      return infeasibleSolution(totalTurn, cap, m, h, residual)
    }
    const yx = (azz * rx - axz * rz) / det
    const yz = (-axz * rx + axx * rz) / det
    for (let j = 0; j < m; j++) {
      const c = Math.cos(theta[j])
      const s = Math.sin(theta[j])
      theta[j] += (ENDPOINT_GAIN * (-s * yx + c * yz)) / h
    }
    for (let j = 0; j < m - 1; j++) phi[j] = wrapAngle(theta[j + 1] - theta[j])
  }
  return infeasibleSolution(totalTurn, cap, m, h, residual)
}

/**
 * Local turn diffusion: every |phi[j]| > cap spills its excess to neighbouring turns (alternating
 * left/right) until absorbed, preserving the total sum. Returns false if the excess reaches both
 * ends of the chain (the chain is too short to hold its total turning within the cap).
 */
function spillTurns(phi: Float64Array, cap: number): boolean {
  const k = phi.length
  const eps = 1e-12
  for (let pass = 0; pass < MAX_SPILL_PASSES; pass++) {
    let worst = -1
    let worstAbs = cap + eps
    for (let j = 0; j < k; j++) {
      const a = Math.abs(phi[j])
      if (a > worstAbs) {
        worstAbs = a
        worst = j
      }
    }
    if (worst < 0) return true

    const sign = phi[worst] > 0 ? 1 : -1
    let carry = Math.abs(phi[worst]) - cap
    phi[worst] = sign * cap
    let left = worst - 1
    let right = worst + 1
    let side = 0
    while (carry > eps) {
      if (left < 0 && right >= k) return false
      let target: number
      if (left < 0) {
        target = right
        right++
      } else if (right >= k) {
        target = left
        left--
      } else if (side === 0) {
        target = left
        left--
        side = 1
      } else {
        target = right
        right++
        side = 0
      }
      const next = phi[target] + sign * carry
      if (sign > 0 ? next > cap : next < -cap) {
        phi[target] = sign * cap
        carry = sign > 0 ? next - cap : -cap - next
      } else {
        phi[target] = next
        carry = 0
      }
    }
  }
  return false
}

function integrate(p0: Pt, theta: Float64Array, h: number): Pt[] {
  const m = theta.length
  const out: Pt[] = [[p0[0], p0[1]]]
  let x = p0[0]
  let z = p0[1]
  for (let j = 0; j < m; j++) {
    x += Math.cos(theta[j]) * h
    z += Math.sin(theta[j]) * h
    out.push([x, z])
  }
  return out
}

// ---------------------------------------------------------------------------
// Infeasible-shape fallback (tight closed loops / spirals)
// ---------------------------------------------------------------------------

/**
 * Enlarge a shape to give it more arc length while keeping both endpoints anchored:
 * closed loops scale about their shared endpoint; open curves scale their deviation from the
 * start→end chord line (the chord itself stays fixed, so both endpoints stay put).
 */
function inflatePreservingEndpoints(pts: readonly Pt[], scale: number): Pt[] {
  const n = pts.length
  const p0 = pts[0]
  const pEnd = pts[n - 1]
  const cx = pEnd[0] - p0[0]
  const cz = pEnd[1] - p0[1]
  const closed = Math.hypot(cx, cz) < CLOSED_LOOP_TOLERANCE
  let dx = 0
  let dz = 0
  if (!closed) {
    const chord = Math.hypot(cx, cz) || 1
    dx = cx / chord
    dz = cz / chord
  }
  const out: Pt[] = []
  for (let i = 0; i < n; i++) {
    const rx = pts[i][0] - p0[0]
    const rz = pts[i][1] - p0[1]
    if (closed) {
      out.push([p0[0] + rx * scale, p0[1] + rz * scale])
    } else {
      const along = rx * dx + rz * dz
      const px = along * dx
      const pz = along * dz
      out.push([p0[0] + px + (rx - px) * scale, p0[1] + pz + (rz - pz) * scale])
    }
  }
  out[0] = [p0[0], p0[1]]
  out[n - 1] = [pEnd[0], pEnd[1]]
  return out
}

// ---------------------------------------------------------------------------
// Curvature measurement (circumradius of each consecutive sample triple)
// ---------------------------------------------------------------------------

/** Menger circumradius of triangle (ax,az)-(bx,bz)-(cx,cz); Infinity when collinear. */
function circumradius(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
): number {
  const ab = Math.hypot(bx - ax, bz - az)
  const bc = Math.hypot(cx - bx, cz - bz)
  const ca = Math.hypot(cx - ax, cz - az)
  const cross = Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax))
  if (cross < 1e-12) return Infinity
  return (ab * bc * ca) / (2 * cross)
}

/** Smallest local turn radius over all interior samples (Infinity for a straight polyline). */
function minTurnRadius(pts: readonly Pt[]): { radius: number; index: number } {
  let radius = Infinity
  let index = -1
  for (let i = 1; i < pts.length - 1; i++) {
    const r = circumradius(
      pts[i - 1][0],
      pts[i - 1][1],
      pts[i][0],
      pts[i][1],
      pts[i + 1][0],
      pts[i + 1][1],
    )
    if (r < radius) {
      radius = r
      index = i
    }
  }
  return { radius, index }
}
