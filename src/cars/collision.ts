/**
 * Pure 2D collision math for M6 car-vs-car detection (PLAN.md §5.6). Ground plane is (x, z);
 * everything is scalar math — zero allocations, no dependencies.
 */

/** Below this squared length a segment is treated as a degenerate point. */
const SEGMENT_EPSILON_SQ = 1e-12
/** Cross products smaller than this in magnitude are treated as parallel / collinear. */
const CROSS_EPSILON = 1e-9

function clamp01(value: number): number {
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

/**
 * Squared minimum distance between two closed 2D segments A (a0 → a1) and B (b0 → b1).
 * Closest-point parameter solve (clamped); intersecting or touching segments return ~0.
 */
export function segmentDistanceSq(
  ax0: number,
  az0: number,
  ax1: number,
  az1: number,
  bx0: number,
  bz0: number,
  bx1: number,
  bz1: number,
): number {
  const d1x = ax1 - ax0
  const d1z = az1 - az0
  const d2x = bx1 - bx0
  const d2z = bz1 - bz0
  const rx = ax0 - bx0
  const rz = az0 - bz0
  const a = d1x * d1x + d1z * d1z
  const e = d2x * d2x + d2z * d2z
  const f = d2x * rx + d2z * rz

  let s: number
  let t: number
  if (a <= SEGMENT_EPSILON_SQ && e <= SEGMENT_EPSILON_SQ) {
    // Both segments are points.
    return rx * rx + rz * rz
  }
  if (a <= SEGMENT_EPSILON_SQ) {
    // A is a point: project it onto B.
    s = 0
    t = clamp01(f / e)
  } else {
    const c = d1x * rx + d1z * rz
    if (e <= SEGMENT_EPSILON_SQ) {
      // B is a point: project it onto A.
      t = 0
      s = clamp01(-c / a)
    } else {
      const b = d1x * d2x + d1z * d2z
      const denom = a * e - b * b
      if (denom > SEGMENT_EPSILON_SQ * a * e) {
        s = clamp01((b * f - c * e) / denom)
      } else {
        // Parallel: anchor at A's start; the endpoint clamps below find the best pair.
        s = 0
      }
      t = (b * s + f) / e
      if (t < 0) {
        t = 0
        s = clamp01(-c / a)
      } else if (t > 1) {
        t = 1
        s = clamp01((b - c) / a)
      }
    }
  }

  const dx = ax0 + d1x * s - (bx0 + d2x * t)
  const dz = az0 + d1z * s - (bz0 + d2z * t)
  return dx * dx + dz * dz
}

/**
 * Sign of the 2D cross product u × v = ux·vz − uz·vx: +1 when v lies to the +heading side of u
 * (the side a +1 spin direction rotates toward), −1 for the other side, 0 when parallel.
 */
export function crossSign(ux: number, uz: number, vx: number, vz: number): number {
  const cross = ux * vz - uz * vx
  if (cross > CROSS_EPSILON) return 1
  if (cross < -CROSS_EPSILON) return -1
  return 0
}
