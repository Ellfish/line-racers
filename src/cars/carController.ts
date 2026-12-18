import type * as THREE from 'three'
import { config } from '../config'
import { emit } from '../core/events'
import { damp } from '../core/math'
import type { Stroke } from '../path/stroke'
import { CAR_REST_Y, type SpawnedCarHandle } from './spawn'

/**
 * Per-car driving controller (M5, PLAN.md §4, §5.5, §5.8, edge cases #3, #19, #20).
 *
 * DRIVING — slot-car following of the car's own conditioned polyline:
 *   - Arc-length parameter s (cumulative chord lengths of the 1-unit samples; linear interpolation
 *     between samples). The car stays glued to the polyline at y = CAR_REST_Y; road bricks are
 *     visuals only.
 *   - Speed model, every constant from config.ts (PLAN.md §5.5):
 *       vLimit = sqrt(maxLateralAccel · turnRadius)
 *       target = min(maxSpeed, vLimit · bendSlowFactor)
 *       v     += clamp(target − v, −brakeAccel·dt, +accel·dt)
 *     `turnRadius` is the minimum Menger circumradius of the consecutive sample triples whose
 *     centre lies in the lookahead window [s, s + cornerLookaheadUnits]. A bend therefore enters
 *     the window BEFORE the car reaches it, dropping vLimit and making the car brake early; the
 *     tighter the bend, the lower vLimit. An empty/straight window gives radius ∞ (no limit).
 *   - M5 has no crashes: v is hard-clamped to vLimit · bendCrashFactor. M7 replaces this clamp with
 *     the bend-crash trigger. The car aims below the physical limit (bendSlowFactor); if it could
 *     not brake in time it corners slightly over the limit, stuck to the road — forgiving.
 *   - Heading: the tangent at s is the damping target (unwrapped angle so it never jumps at ±π);
 *     the visible heading follows it through core/math.ts damp() with config.carHeadingTauMs, so
 *     the nose lags a touch through bends — the slight drift feel of PLAN.md §4 / §5.5.
 *
 * FINISHED — end of road (PLAN.md §5.8):
 *   - Once s reaches the stroke length, the car continues STRAIGHT along the final polyline
 *     tangent at the speed it had at that moment, ignoring every road (edge case #20). The polyline
 *     is never re-entered, so a closed loop (edge case #3) is simply driven once end-to-end and
 *     exited straight at the shared anchor.
 *   - While coasting it fades linearly over config.endFadeDurationMs via its own material opacity
 *     (same transparent pattern as the round fade in spawn.ts). When fully faded: geometry +
 *     material disposed, holder detached from the scene graph, resolved = true and the
 *     'carFinished' event is emitted.
 *
 * Fixed-step only: the state machine calls update() once per 60 Hz simulation step. update() does
 * not allocate — only preallocated arrays (cumulative lengths, per-sample turn radii) and scalars.
 * A DEV-only, rate-limited console log reports vLimit/target/v for tuning (none in production).
 */

const TWO_PI = Math.PI * 2
/** Guards fixed-step floating-point drift so the fade resolves on its nominal step. */
const EPSILON_MS = 1e-6
/** Tolerance for "s reached the stroke length". */
const END_EPSILON = 1e-9
/** Dev-only console tuning log interval (ms). Diagnostics only — not a gameplay tunable. */
const DEV_LOG_INTERVAL_MS = 250

const CAR_STATE = {
  Driving: 0,
  Finished: 1,
  Resolved: 2,
} as const
type CarState = (typeof CAR_STATE)[keyof typeof CAR_STATE]

/** Menger circumradius of the triple centred on sample i of a flat x,z polyline; ∞ when collinear. */
function circumradiusAt(points: Float32Array, i: number): number {
  const o = i * 2
  const ax = points[o - 2]
  const az = points[o - 1]
  const bx = points[o]
  const bz = points[o + 1]
  const cx = points[o + 2]
  const cz = points[o + 3]
  const cross = Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax))
  if (cross < 1e-12) return Infinity
  const ab = Math.hypot(bx - ax, bz - az)
  const bc = Math.hypot(cx - bx, cz - bz)
  const ca = Math.hypot(cx - ax, cz - az)
  return (ab * bc * ca) / (2 * cross)
}

export class CarController {
  private readonly holder: THREE.Group
  private readonly mesh: THREE.Mesh
  private readonly material: THREE.MeshLambertMaterial
  private readonly points: Float32Array
  private readonly pointCount: number
  /** Cumulative arc length at each sample: cum[0] = 0, cum[pointCount − 1] = total length. */
  private readonly cum: Float64Array
  /** Turn radius at each interior sample (Menger circumradius of its triple; ∞ at ends/collinear). */
  private readonly vertexRadius: Float64Array
  private readonly totalLength: number
  private readonly fadeDurationMs: number
  private readonly headingTauSeconds: number
  private readonly devLogEnabled: boolean
  private readonly label: string

  private state: CarState = CAR_STATE.Driving
  /** Arc length along the polyline; past totalLength it is the straight-line distance past the end. */
  private s = 0
  /** Speed (u/s); held constant at its end-of-road value while FINISHED. */
  private v = 0
  /** Unwrapped raw tangent angle (rad, atan2(dz, dx) convention) — the heading damping target. */
  private tangentAngle = 0
  /** Damped heading angle (rad, same convention); the holder's yaw is −headingAngle. */
  private headingAngle = 0
  /** Segment cursor while DRIVING: cum[seg] ≤ s ≤ cum[seg + 1]. */
  private seg = 0
  /** Final unit tangent (x, z) captured at the road end — the FINISHED straight-line direction. */
  private finalDx = 1
  private finalDz = 0
  private fadeElapsedMs = 0

  // Dev-only tuning log state (rate-limited; never touched in production builds).
  private logElapsedMs = 0
  private lastVLimit = Infinity
  private lastTarget = 0

  constructor(car: SpawnedCarHandle, carIndex: number) {
    this.holder = car.holder
    this.mesh = car.mesh
    this.material = car.material
    const stroke: Stroke = car.stroke
    this.points = stroke.points
    this.pointCount = stroke.pointCount
    this.fadeDurationMs = Math.max(config.endFadeDurationMs, EPSILON_MS)
    this.headingTauSeconds = Math.max(config.carHeadingTauMs, EPSILON_MS) / 1000
    this.devLogEnabled = import.meta.env?.DEV === true
    this.label = `[car.drive #${carIndex}]`

    const n = this.pointCount
    this.cum = new Float64Array(n)
    for (let i = 1; i < n; i++) {
      const o = i * 2
      this.cum[i] =
        this.cum[i - 1] +
        Math.hypot(this.points[o] - this.points[o - 2], this.points[o + 1] - this.points[o - 1])
    }
    this.totalLength = n > 0 ? this.cum[n - 1] : 0

    this.vertexRadius = new Float64Array(n).fill(Infinity)
    for (let i = 1; i < n - 1; i++) {
      this.vertexRadius[i] = circumradiusAt(this.points, i)
    }

    // Initial tangent = first sample segment (same heading the spawner parked the car at).
    let dx = 1
    let dz = 0
    if (n >= 2) {
      const sx = this.points[2] - this.points[0]
      const sz = this.points[3] - this.points[1]
      const len = Math.hypot(sx, sz)
      if (len > 1e-9) {
        dx = sx / len
        dz = sz / len
      }
    }
    this.finalDx = dx
    this.finalDz = dz
    this.tangentAngle = Math.atan2(dz, dx)
    this.headingAngle = this.tangentAngle
    if (n > 0) {
      this.holder.position.set(this.points[0], CAR_REST_Y, this.points[1])
    }
    this.holder.rotation.y = -this.headingAngle
  }

  /** True once the car has faded out, disposed its GPU resources and emitted 'carFinished'. */
  get resolved(): boolean {
    return this.state === CAR_STATE.Resolved
  }

  /** Current speed in world units per second (for tests / future collision work). */
  get speed(): number {
    return this.v
  }

  /** Current arc-length position along its own road (for tests). */
  get distanceAlongRoad(): number {
    return this.s
  }

  /** Advance one fixed simulation step (dt = stepSeconds). Allocation-free hot path. */
  update(stepSeconds: number): void {
    if (this.state === CAR_STATE.Resolved) return
    const dtMs = stepSeconds * 1000

    if (this.state === CAR_STATE.Driving) {
      this.updateSpeed(stepSeconds)
      this.s += this.v * stepSeconds
      if (this.s >= this.totalLength - END_EPSILON) {
        // Road end reached: switch to FINISHED and carry this step's overshoot straight ahead.
        this.enterFinished()
        this.updateFinishedPose(stepSeconds)
      } else {
        this.updateDrivingPose(stepSeconds)
      }
    } else {
      // FINISHED: keep coasting straight along the final tangent at the final speed.
      this.s += this.v * stepSeconds
      this.updateFinishedPose(stepSeconds)
    }

    if (this.state === CAR_STATE.Finished) {
      this.fadeElapsedMs += dtMs
      const opacity = 1 - this.fadeElapsedMs / this.fadeDurationMs
      this.material.opacity = opacity > 0 ? opacity : 0
      if (this.fadeElapsedMs >= this.fadeDurationMs - EPSILON_MS) {
        this.resolve()
        return
      }
    }

    this.devLog(dtMs)
  }

  /** PLAN.md §5.5 speed model: lookahead curvature → vLimit → target → clamped accel/brake.
   *  With config.brakeForCorners false (A/B experiment, §12.12) the whole bend-speed path is
   *  bypassed: no vLimit, no braking toward it, no overspeed clamp — flat-out everywhere. */
  private updateSpeed(stepSeconds: number): void {
    const cornering = config.brakeForCorners
    const turnRadius = cornering ? this.minTurnRadiusInLookahead() : Infinity
    // Straight window → ∞ radius → vLimit ∞ → target clamps to maxSpeed, overspeed clamp inactive.
    const vLimit = Number.isFinite(turnRadius) ? Math.sqrt(config.maxLateralAccel * turnRadius) : Infinity
    const target = Math.min(config.maxSpeed, vLimit * config.bendSlowFactor)

    let dv = target - this.v
    const maxAccel = config.accel * stepSeconds
    const maxBrake = config.brakeAccel * stepSeconds
    if (dv > maxAccel) dv = maxAccel
    else if (dv < -maxBrake) dv = -maxBrake
    this.v += dv

    // M5 has NO crashes: hard-clamp at the overspeed factor so a car that could not brake in time
    // corners slightly over the physical limit but stays glued to the road. M7 replaces this clamp
    // with the bend-crash trigger: v > vLimit · bendCrashFactor → CRASHED (bend overspeed).
    if (cornering) {
      const clampSpeed = vLimit * config.bendCrashFactor
      if (this.v > clampSpeed) this.v = clampSpeed
    }

    if (this.devLogEnabled) {
      this.lastVLimit = vLimit
      this.lastTarget = target
    }
  }

  /**
   * Tightest turn radius among the interior polyline samples inside the lookahead window
   * [s, s + cornerLookaheadUnits] (∞ when none — straight road or past the last bend).
   */
  private minTurnRadiusInLookahead(): number {
    const lastInterior = this.pointCount - 2
    const windowEnd = this.s + config.cornerLookaheadUnits
    let minRadius = Infinity
    // The segment cursor puts s in [cum[seg], cum[seg + 1]], so the first sample centre at or
    // ahead of s is seg + 1 (interior samples start at 1).
    for (let i = Math.max(1, this.seg + 1); i <= lastInterior; i++) {
      if (this.cum[i] > windowEnd) break
      const radius = this.vertexRadius[i]
      if (radius < minRadius) minRadius = radius
    }
    return minRadius
  }

  /** Drive pose: interpolate on the polyline at s, aim the heading at the current segment tangent. */
  private updateDrivingPose(stepSeconds: number): void {
    const lastSeg = this.pointCount - 2
    let seg = this.seg
    while (seg < lastSeg && this.cum[seg + 1] < this.s) seg++
    if (seg > lastSeg) seg = lastSeg
    this.seg = seg

    const o = seg * 2
    const ax = this.points[o]
    const az = this.points[o + 1]
    const bx = this.points[o + 2]
    const bz = this.points[o + 3]
    const span = this.cum[seg + 1] - this.cum[seg]
    let f = span > 1e-12 ? (this.s - this.cum[seg]) / span : 0
    if (f < 0) f = 0
    else if (f > 1) f = 1
    this.holder.position.set(ax + (bx - ax) * f, CAR_REST_Y, az + (bz - az) * f)

    const dx = bx - ax
    const dz = bz - az
    if (dx * dx + dz * dz > 1e-18) this.setTangentTarget(Math.atan2(dz, dx))
    this.applyHeading(stepSeconds)
  }

  /** FINISHED pose: straight along the final tangent past the last sample, ignoring all roads. */
  private updateFinishedPose(stepSeconds: number): void {
    const over = this.s - this.totalLength
    const lastO = (this.pointCount - 1) * 2
    this.holder.position.set(
      this.points[lastO] + this.finalDx * over,
      CAR_REST_Y,
      this.points[lastO + 1] + this.finalDz * over,
    )
    this.applyHeading(stepSeconds)
  }

  /** Unwrap `raw` (in (−π, π]) next to the previous target so the damping delta stays shortest-arc. */
  private setTangentTarget(raw: number): void {
    let delta = raw - this.tangentAngle
    while (delta > Math.PI) delta -= TWO_PI
    while (delta < -Math.PI) delta += TWO_PI
    this.tangentAngle += delta
  }

  /** Damp the visible heading toward the tangent target (core/math.ts) and apply it as yaw. */
  private applyHeading(stepSeconds: number): void {
    this.headingAngle = damp(this.headingAngle, this.tangentAngle, stepSeconds, this.headingTauSeconds)
    // Ry(yaw)·(1,0,0) = (cos yaw, 0, −sin yaw); the car's nose leads along (cos θ, sin θ) ⇒ yaw = −θ.
    this.holder.rotation.y = -this.headingAngle
  }

  /** s reached the stroke end: lock the final tangent, switch the material to transparent fade. */
  private enterFinished(): void {
    this.state = CAR_STATE.Finished
    this.fadeElapsedMs = 0

    const lastO = (this.pointCount - 1) * 2
    const dx = this.points[lastO] - this.points[lastO - 2]
    const dz = this.points[lastO + 1] - this.points[lastO - 1]
    const len = Math.hypot(dx, dz)
    if (len > 1e-9) {
      this.finalDx = dx / len
      this.finalDz = dz / len
      this.setTangentTarget(Math.atan2(this.finalDz, this.finalDx))
    }

    // Own-material fade: same pattern as the round fade in spawn.ts.
    this.material.transparent = true
    this.material.opacity = 1
    this.material.needsUpdate = true

    if (this.devLogEnabled) {
      console.log(`${this.label} FINISHED s=${this.s.toFixed(1)} v=${this.v.toFixed(2)}`)
    }
    this.logElapsedMs = 0
  }

  /** Faded out: release GPU resources, detach from the scene graph, emit 'carFinished'. */
  private resolve(): void {
    this.state = CAR_STATE.Resolved
    this.material.opacity = 0
    this.mesh.geometry.dispose()
    this.material.dispose()
    this.holder.removeFromParent()
    if (this.devLogEnabled) console.log(`${this.label} resolved`)
    emit('carFinished')
  }

  /** DEV-only, rate-limited tuning log (vLimit / target / v per car). Dead code in production. */
  private devLog(dtMs: number): void {
    if (!this.devLogEnabled) return
    this.logElapsedMs += dtMs
    if (this.logElapsedMs < DEV_LOG_INTERVAL_MS) return
    this.logElapsedMs = 0
    const limit = Number.isFinite(this.lastVLimit) ? this.lastVLimit.toFixed(1) : '∞'
    const phase = this.state === CAR_STATE.Finished ? 'FINISHED' : 'DRIVING'
    console.log(
      `${this.label} ${phase} s=${this.s.toFixed(1)} v=${this.v.toFixed(1)} vLimit=${limit} target=${this.lastTarget.toFixed(1)}`,
    )
  }
}
