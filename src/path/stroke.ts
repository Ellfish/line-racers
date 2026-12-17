import { config } from '../config'

/** A point on the y = 0 ground plane (world units). */
export interface GroundPoint {
  x: number
  z: number
}

/** Smoothed, arc-length-resampled polyline of a finished stroke (M3 turns it into a voxel road). */
export interface Stroke {
  /** Resampled ground points as flat x,z pairs: [x0, z0, x1, z1, ...]. First = start, last = end. */
  readonly points: Float32Array
  /** Number of points in `points` (`points` holds pointCount * 2 numbers). */
  readonly pointCount: number
  /** Total arc length of the smoothed polyline in world units, after max-length truncation. */
  readonly lengthUnits: number
}

/** Validation rule (PLAN.md §5.1, edge case #1): shorter strokes are discarded, not counted. */
export function isStrokeLongEnough(lengthUnits: number): boolean {
  return lengthUnits >= config.strokeMinLengthUnits
}

// Algorithm precision constants (not gameplay tunables).
/** Sub-samples evaluated per sample step when measuring arc length along a Catmull-Rom segment. */
const ARC_SUBDIVISIONS_PER_STEP = 8
/** Lower bound for knot intervals (guards divide-by-zero on coincident control points). */
const KNOT_EPSILON = 1e-6
/** Arc remainder below which the curve end is already covered by the last fixed-step sample. */
const END_EPSILON = 1e-4

/**
 * Incremental stroke polyline builder (PLAN.md §5.1):
 * raw filtered pointer points → centripetal Catmull-Rom smooth curve → resampled at the fixed
 * arc-length step config.strokeSampleStepUnits. Equivalent to THREE.CatmullRomCurve3's default
 * centripetal curve, but evaluated segment-by-segment so:
 *   - the live ribbon can grow while dragging (points are only appended, no per-event geometry rebuild),
 *   - the final polyline is identical to a full-stroke resample,
 *   - no allocations happen per pointer event (preallocated typed arrays, scalar math).
 *
 * Catmull-Rom is local: the curve segment raw[i]→raw[i+1] is final as soon as raw[i+2] exists
 * (with phantom endpoints reflected across the first/last raw points). The newest segment is kept
 * provisional with a phantom end point so the live ribbon reaches the pointer, and is rolled back
 * and re-emitted when the next raw point arrives.
 *
 * The curve is truncated at config.strokeMaxLengthUnits (edge case #2); points after the cap are ignored.
 */
export class StrokeBuilder {
  /** Resampled flat x,z polyline (preallocated); valid entries are [0, sampleCount * 2). */
  readonly points: Float32Array

  private readonly step: number
  private readonly maxLength: number
  private readonly capacity: number
  /** Raw filtered pointer points, flat x,z pairs (preallocated). */
  private readonly raw: Float32Array
  private readonly rawCapacity: number
  private rawCount = 0

  /** Number of valid points currently in `points`. */
  private outputCount = 0
  /** Curve arc length processed so far (clamped to `maxLength`). */
  private arcLength = 0
  /** Arc position of the next fixed-step interior sample. */
  private nextSampleS: number
  /** Arc position of the most recently emitted sample. */
  private lastSampleS = 0
  /** Current provisional/final curve end point and its arc position. */
  private endX = 0
  private endZ = 0
  private endS = 0
  private reachedMax = false
  /** State saved after the last committed (non-provisional) segment, restored to drop the provisional one. */
  private snapOutputCount = 0
  private snapArcLength = 0
  private snapNextSampleS: number
  private snapLastSampleS = 0
  private snapEndX = 0
  private snapEndZ = 0
  private snapEndS = 0
  private snapReachedMax = false
  private finished = false
  private finalLength = 0

  constructor() {
    this.step = config.strokeSampleStepUnits
    this.maxLength = config.strokeMaxLengthUnits
    // Worst case: samples at 0, step, 2·step, ..., ≤ maxLength, plus the curve end point.
    this.capacity = Math.floor(this.maxLength / this.step) + 2
    this.points = new Float32Array(this.capacity * 2)
    // Raw points are at least strokeMinMoveUnits apart; the margin covers any spline overshoot.
    this.rawCapacity = Math.ceil(this.maxLength / config.strokeMinMoveUnits) + 64
    this.raw = new Float32Array(this.rawCapacity * 2)
    this.nextSampleS = this.step
    this.snapNextSampleS = this.step
  }

  /** Number of resampled points currently available (grows while dragging). */
  get sampleCount(): number {
    return this.outputCount
  }

  /** Final arc length in world units (meaningful after finish()). */
  get lengthUnits(): number {
    return this.finalLength
  }

  /**
   * Append one raw (already min-move-filtered) pointer point. Returns false once the stroke is
   * finished, truncated at the max-length cap, or out of raw capacity (point ignored).
   */
  addPoint(x: number, z: number): boolean {
    if (this.finished) return false

    if (this.rawCount === 0) {
      this.raw[0] = x
      this.raw[1] = z
      this.rawCount = 1
      // First sample sits exactly on the stroke start (arc length 0).
      this.points[0] = x
      this.points[1] = z
      this.outputCount = 1
      this.endX = x
      this.endZ = z
      this.saveSnapshot()
      return true
    }

    // Truncated at strokeMaxLengthUnits, or raw safety capacity reached: ignore further input.
    if (this.reachedMax || this.rawCount >= this.rawCapacity) return false

    const rawBase = this.rawCount * 2
    this.raw[rawBase] = x
    this.raw[rawBase + 1] = z
    this.rawCount += 1
    const n = this.rawCount

    // Drop the previous provisional segment, then finalize the segment that just got its lookahead.
    this.restoreSnapshot()
    if (n >= 3) {
      const i = n - 3
      let p0x: number
      let p0z: number
      if (i === 0) {
        // Phantom start point reflected across raw[0]: 2·raw[0] − raw[1].
        p0x = 2 * this.raw[0] - this.raw[2]
        p0z = 2 * this.raw[1] - this.raw[3]
      } else {
        p0x = this.raw[(i - 1) * 2]
        p0z = this.raw[(i - 1) * 2 + 1]
      }
      const iBase = i * 2
      this.emitSegment(
        p0x,
        p0z,
        this.raw[iBase],
        this.raw[iBase + 1],
        this.raw[iBase + 2],
        this.raw[iBase + 3],
        this.raw[iBase + 4],
        this.raw[iBase + 5],
      )
      this.saveSnapshot()
    }

    // Provisional last segment raw[n-2] → raw[n-1] with a phantom end point, so the live ribbon
    // reaches the pointer. It becomes final (identical curve) if the stroke ends now.
    const j = n - 2
    const jBase = j * 2
    const a1x = this.raw[jBase]
    const a1z = this.raw[jBase + 1]
    const a2x = this.raw[jBase + 2]
    const a2z = this.raw[jBase + 3]
    let a0x: number
    let a0z: number
    if (j === 0) {
      a0x = 2 * a1x - a2x
      a0z = 2 * a1z - a2z
    } else {
      a0x = this.raw[jBase - 2]
      a0z = this.raw[jBase - 1]
    }
    this.emitSegment(a0x, a0z, a1x, a1z, a2x, a2z, 2 * a2x - a1x, 2 * a2z - a1z)
    return true
  }

  /**
   * Finalize the stroke and return its resampled polyline. The provisional last segment already
   * uses the phantom end point, so finishing only appends the exact curve end point (if not
   * already on the last fixed-step sample).
   */
  finish(): Stroke {
    if (!this.finished) {
      this.finished = true
      if (this.rawCount >= 2) {
        if (this.outputCount > 0 && this.endS - this.lastSampleS > END_EPSILON) {
          this.appendSample(this.endX, this.endZ, this.endS)
        }
        this.finalLength = this.endS
      } else {
        this.finalLength = 0
      }
    }
    const count = this.outputCount
    return {
      points: this.points.slice(0, count * 2),
      pointCount: count,
      lengthUnits: this.finalLength,
    }
  }

  private saveSnapshot(): void {
    this.snapOutputCount = this.outputCount
    this.snapArcLength = this.arcLength
    this.snapNextSampleS = this.nextSampleS
    this.snapLastSampleS = this.lastSampleS
    this.snapEndX = this.endX
    this.snapEndZ = this.endZ
    this.snapEndS = this.endS
    this.snapReachedMax = this.reachedMax
  }

  private restoreSnapshot(): void {
    this.outputCount = this.snapOutputCount
    this.arcLength = this.snapArcLength
    this.nextSampleS = this.snapNextSampleS
    this.lastSampleS = this.snapLastSampleS
    this.endX = this.snapEndX
    this.endZ = this.snapEndZ
    this.endS = this.snapEndS
    this.reachedMax = this.snapReachedMax
  }

  private appendSample(x: number, z: number, s: number): void {
    if (this.outputCount >= this.capacity) return
    const o = this.outputCount * 2
    this.points[o] = x
    this.points[o + 1] = z
    this.outputCount += 1
    this.lastSampleS = s
  }

  /**
   * Walk the centripetal Catmull-Rom segment P1→P2 (control points P0..P3) in fine sub-steps,
   * appending a resampled point every `step` of arc length, and update the curve end point.
   * Truncates at `maxLength`.
   */
  private emitSegment(
    p0x: number,
    p0z: number,
    p1x: number,
    p1z: number,
    p2x: number,
    p2z: number,
    p3x: number,
    p3z: number,
  ): void {
    const chord = Math.hypot(p2x - p1x, p2z - p1z)
    const subStepLength = this.step / ARC_SUBDIVISIONS_PER_STEP
    const subdivisions = Math.max(2, Math.ceil(chord / subStepLength))

    // Centripetal knots: spacing = sqrt(distance), same parameterization as THREE.CatmullRomCurve3.
    const t0 = 0
    const t1 = Math.max(Math.sqrt(Math.hypot(p1x - p0x, p1z - p0z)), KNOT_EPSILON)
    const t2 = t1 + Math.max(Math.sqrt(chord), KNOT_EPSILON)
    const t3 = t2 + Math.max(Math.sqrt(Math.hypot(p3x - p2x, p3z - p2z)), KNOT_EPSILON)
    const d10 = t1 - t0
    const d21 = t2 - t1
    const d32 = t3 - t2
    const d20 = t2 - t0
    const d31 = t3 - t1

    let prevX = p1x
    let prevZ = p1z

    for (let j = 1; j <= subdivisions; j++) {
      const t = t1 + (t2 - t1) * (j / subdivisions)

      // Barry–Goldman pyramid evaluation of the non-uniform Catmull-Rom spline.
      const a1x = ((t1 - t) * p0x + (t - t0) * p1x) / d10
      const a1z = ((t1 - t) * p0z + (t - t0) * p1z) / d10
      const a2x = ((t2 - t) * p1x + (t - t1) * p2x) / d21
      const a2z = ((t2 - t) * p1z + (t - t1) * p2z) / d21
      const a3x = ((t3 - t) * p2x + (t - t2) * p3x) / d32
      const a3z = ((t3 - t) * p2z + (t - t2) * p3z) / d32
      const b1x = ((t2 - t) * a1x + (t - t0) * a2x) / d20
      const b1z = ((t2 - t) * a1z + (t - t0) * a2z) / d20
      const b2x = ((t3 - t) * a2x + (t - t1) * a3x) / d31
      const b2z = ((t3 - t) * a2z + (t - t1) * a3z) / d31
      const qx = ((t2 - t) * b1x + (t - t1) * b2x) / d21
      const qz = ((t2 - t) * b1z + (t - t1) * b2z) / d21

      const segLen = Math.hypot(qx - prevX, qz - prevZ)
      if (segLen > 0) {
        const startArc = this.arcLength
        const endArc = startArc + segLen

        // Emit every fixed-step sample that falls inside this sub-segment.
        while (this.nextSampleS <= endArc && this.nextSampleS <= this.maxLength + KNOT_EPSILON) {
          const f = (this.nextSampleS - startArc) / segLen
          this.appendSample(
            prevX + (qx - prevX) * f,
            prevZ + (qz - prevZ) * f,
            this.nextSampleS,
          )
          this.nextSampleS += this.step
        }

        if (endArc >= this.maxLength) {
          // Truncate silently at strokeMaxLengthUnits (edge case #2).
          const f = (this.maxLength - startArc) / segLen
          this.endX = prevX + (qx - prevX) * f
          this.endZ = prevZ + (qz - prevZ) * f
          this.endS = this.maxLength
          this.arcLength = this.maxLength
          this.reachedMax = true
          return
        }
        this.arcLength = endArc
      }

      prevX = qx
      prevZ = qz
    }

    this.endX = prevX
    this.endZ = prevZ
    this.endS = this.arcLength
  }
}
