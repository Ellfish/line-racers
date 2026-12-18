import type * as THREE from 'three'
import { config } from '../config'
import { emit } from '../core/events'
import { damp } from '../core/math'
import type { Stroke } from '../path/stroke'
import type { DebrisSystem } from '../physics/debris'
import type { RoadBuilder } from '../world/roadBuilder'
import { Burnout, type BurnoutSmoke } from './burnout'
import type { Brick } from './model'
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
 *     Brakes are deliberately weak (§12.12): brakeAccel is 10% of the F1 pass, so overshooting
 *     corners is common — the careen formula decides the consequences, not the brakes.
 *   - Careen-off risk (§12.12): the tighter the bend combined with the higher the speed, the more
 *     likely the car flies off. Uses the tightest radius at the car's CURRENT position (O(1)):
 *       ratio = v² / (maxLateralAccel · R)   — 1.0 = at the grip limit
 *     Overspeed distance accumulates while ratio > 1 (resets below); risk accrues only once it
 *     exceeds careenMinSustainUnits — single conditioned tremor kinks (§12.9) never sustain long
 *     enough to qualify, genuinely drawn corners do. Then per step:
 *       P(careen) = 1 − e^(−careenSensitivityPerSec · (ratio − 1) · dt)
 *     Bend-careen consequence (§12.17): CAREENED — slide off along the momentum tangent while
 *     spinning out into the corner's turn direction (asymptotic ≤ careenMaxSpinRad, §12.16),
 *     following the surface height (road top over road cells, ground elsewhere — §12.17), fading
 *     as it goes. Bend careens do NOT explode.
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
 * Collision / debris-hit exits (M6/M7, §12.17): crashFromCollision(...) and crashIntoDebris(...)
 * explode the car's bricks at the contact midpoint / struck brick — car-vs-car and
 * car-into-debris are the explosive deaths; detection runs in the state machine
 * (src/core/state.ts) each fixed step (PLAN.md §5.6, §5.7).
 *
 * Launch burnout (§12.13, ART.md §10): construction IS the launch-from-rest trigger (all cars
 * enter DRIVE on the same fixed step). A per-car `Burnout` scheduler is armed here and advanced
 * from update() until done — rear-wheel smoke puffs (shared BurnoutSmoke mesh) and progressive
 * rubber strips in the road pool over the first rubberLengthUnits of travel. Never re-armed
 * mid-round.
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
  /** Flew off a bend (careen, §12.12/§12.17): momentum slide + spin + fade. */
  Careened: 2,
  Resolved: 3,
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
  private readonly bricks: readonly Brick[]
  private readonly debris: DebrisSystem
  private readonly roads: RoadBuilder
  /** Launch burnout (§12.13): non-null until its (bounded) timeline is over, then dropped. */
  private burnout: Burnout | null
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
  /** Arc length at which the current straight-line coast began (road end, or the careen point). */
  private coastS0 = 0
  /** Coast anchor: the world position where the straight-line coast began. */
  private coastX = 0
  private coastZ = 0
  /** Sustained overspeed distance (world units) feeding the careen formula (§12.12). */
  private overspeedDist = 0
  /** Careen spin-out (§12.16): unwrapped tangent angle at the moment of flying off (momentum). */
  private careenBaseTangent = 0
  /** Careen spin-out (§12.16): spin direction — +1 continues the corner's turn direction. */
  private careenSpinDir = 1
  /** Careen spin-out (§12.16): ms since flying off, driving the asymptotic spin. */
  private careenSpinElapsedMs = 0
  /** Coast height (damped toward the surface: road top vs ground, §12.17). */
  private coastY = 1
  private fadeElapsedMs = 0

  // Dev-only tuning log state (rate-limited; never touched in production builds).
  private logElapsedMs = 0
  private lastVLimit = Infinity
  private lastTarget = 0

  constructor(
    car: SpawnedCarHandle,
    carIndex: number,
    debris: DebrisSystem,
    roads: RoadBuilder,
    burnoutSmoke: BurnoutSmoke,
  ) {
    this.holder = car.holder
    this.mesh = car.mesh
    this.material = car.material
    this.bricks = car.bricks
    this.debris = debris
    this.roads = roads
    this.coastY = CAR_REST_Y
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

    // Launch burnout (§12.13, ART.md §10): armed here because controller construction IS the
    // launch-from-rest trigger (all cars enter DRIVE on the same fixed step). Both halves are
    // config-disable-able; a fully disabled burnout reports inactive on the first step below.
    this.burnout = new Burnout(burnoutSmoke, roads, this.points, this.cum, n)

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

  /** True while DRIVING — the substate that follows its road (M6). */
  get isDriving(): boolean {
    return this.state === CAR_STATE.Driving
  }

  /** True while the car is still in motion — DRIVING its road, or FINISHED and coasting past the
   *  end (§12.23): both participate in car-vs-car and car-vs-debris collisions. Careened cars are
   *  already crash exits (§12.17) and never participate. */
  get isMoving(): boolean {
    return this.state === CAR_STATE.Driving || this.state === CAR_STATE.Finished
  }

  /** World x of the car's centre (M6 swept-segment collision detection). */
  get positionX(): number {
    return this.holder.position.x
  }

  /** World z of the car's centre (M6 swept-segment collision detection). */
  get positionZ(): number {
    return this.holder.position.z
  }

  /** World y of the car's base (debris-hit detection, §12.17). */
  get positionY(): number {
    return this.holder.position.y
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
        // Careen check after the pose update: it reads the car's CURRENT segment/radius (§12.12).
        this.careenCheck(stepSeconds)
      }
    } else {
      // FINISHED / CAREENED: keep coasting straight along the captured direction at final speed.
      this.s += this.v * stepSeconds
      if (this.state === CAR_STATE.Careened) this.updateCareenSpin(stepSeconds)
      this.updateFinishedPose(stepSeconds)
    }

    // Exploded this step (collision / debris hit): the debris system owns the consequence.
    // (Cast: TypeScript narrows `state` across the branches and can't see the crash methods' mutation.)
    if ((this.state as number) === CAR_STATE.Resolved) return

    // Launch burnout (§12.13): advance smoke + rubber while it has scheduled work, then drop it.
    if (this.burnout !== null) {
      if (this.burnout.active) {
        this.burnout.advance(
          dtMs,
          this.holder.position.x,
          this.holder.position.z,
          this.holder.position.y,
          this.holder.rotation.y,
          this.s,
        )
      } else {
        this.burnout = null
      }
    }

    if (this.state === CAR_STATE.Finished || this.state === CAR_STATE.Careened) {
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
   *  With config.brakeForCorners false (§12.12) the bend-SPEED path is bypassed — no vLimit, no
   *  braking toward it — pure flat-out. The careen formula stays active in BOTH modes: corners
   *  taken too fast still fly off. */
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

    // No overspeed clamp: with weak brakes (§12.12) overshooting corners is expected, and the
    // careen formula (careenCheck) decides the consequence — stay glued, or fly off the road.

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

    // Slip clamp (§12.16): the damped nose may trail the tangent, but never absurdly — through a
    // max-speed hairpin the raw lag approaches 90°+; a real chassis tracks its momentum.
    const slip = this.headingAngle - this.tangentAngle
    if (slip > config.carMaxSlipRad) this.headingAngle = this.tangentAngle + config.carMaxSlipRad
    else if (slip < -config.carMaxSlipRad) {
      this.headingAngle = this.tangentAngle - config.carMaxSlipRad
    }
  }

  /** FINISHED / CAREENED pose: straight along the captured direction from the coast anchor.
   *  Height follows the surface (§12.17): road top over road cells, ground elsewhere — damped
   *  with careenSurfaceTauMs so the car slides across the ground like resting debris bricks,
   *  never falling through a road it crosses and never popping between levels. */
  private updateFinishedPose(stepSeconds: number): void {
    const over = this.s - this.coastS0
    const x = this.coastX + this.finalDx * over
    const z = this.coastZ + this.finalDz * over
    const surfaceY = this.roads.isRoadAt(x, z) ? CAR_REST_Y : 0
    const surfaceTau = Math.max(config.careenSurfaceTauMs, EPSILON_MS) / 1000
    this.coastY = damp(this.coastY, surfaceY, stepSeconds, surfaceTau)
    this.holder.position.set(x, this.coastY, z)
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

    this.coastS0 = this.totalLength
    this.coastX = this.points[lastO]
    this.coastZ = this.points[lastO + 1]

    // Own-material fade: same pattern as the round fade in spawn.ts.
    this.material.transparent = true
    this.material.opacity = 1
    this.material.needsUpdate = true

    if (this.devLogEnabled) {
      console.log(`${this.label} FINISHED s=${this.s.toFixed(1)} v=${this.v.toFixed(2)}`)
    }
    this.logElapsedMs = 0
  }

  /**
   * Car-vs-car collision exit (M6/M7, PLAN.md §5.6, §5.7, §12.17): explodes the car's bricks at
   * the contact midpoint `(crashX, crashZ)` passed by the state machine, carrying this car's own
   * momentum (its current segment tangent × speed). `_partnerSideSign` is retained from the M6
   * collision pairing; the debris burst is symmetric per brick. No-op unless the car is still in
   * motion (DRIVING, or FINISHED coasting past the end — §12.23), so a car that already
   * crashed/exited this step is never triggered twice (edge #16).
   */
  crashFromCollision(_partnerSideSign: number, crashX: number, crashZ: number): void {
    if (!this.isMoving) return
    this.explodeNow('CRASHED (collision)', crashX, crashZ)
  }

  /**
   * Car-into-debris exit (§12.17): a DRIVING car that reached a live brick explodes at that
   * brick's position — the radial burst emanates from the struck brick, and the car's own bricks
   * join the pile (cascading pile-ups). No-op unless the car is still in motion (§12.23).
   */
  crashIntoDebris(brickX: number, brickZ: number): void {
    if (!this.isMoving) return
    this.explodeNow('CRASHED (debris)', brickX, brickZ)
  }

  /**
   * Careen-off risk (PLAN.md §5.5, decision §12.12): the tighter the bend and the faster the car,
   * the more likely it flies off. Per fixed step, using the tightest radius at the car's CURRENT
   * position (O(1), no lookahead state):
   *   ratio = v² / (maxLateralAccel · R)      — 1.0 = at the physical grip limit.
   * Overspeed distance accumulates while ratio > 1 and resets otherwise; risk accrues only once it
   * exceeds careenMinSustainUnits, which protects single conditioned tremor kinks (§12.9) while
   * genuinely drawn corners sustain long enough to qualify. Then:
   *   P(careen this step) = 1 − e^(−careenSensitivityPerSec · (ratio − 1) · dt)
   */
  private careenCheck(stepSeconds: number): void {
    if (!config.careenEnabled) return
    // Active in BOTH brake modes (§12.12): disabling braking makes careens MORE likely, never
    // impossible — braking off simply means the car arrives at every bend at full speed.
    const radiusNow = Math.min(this.vertexRadius[this.seg], this.vertexRadius[this.seg + 1] ?? Infinity)
    if (!Number.isFinite(radiusNow)) {
      this.overspeedDist = 0
      return
    }
    const ratio = (this.v * this.v) / (config.maxLateralAccel * radiusNow)
    if (ratio <= 1) {
      this.overspeedDist = 0
      return
    }
    this.overspeedDist += this.v * stepSeconds
    if (this.overspeedDist < config.careenMinSustainUnits) return
    const p = 1 - Math.exp(-config.careenSensitivityPerSec * (ratio - 1) * stepSeconds)
    if (Math.random() < p) {
      // Bend careen (edge #17, §12.17): slide off — NOT an explosion.
      this.enterCareened()
    }
  }

  /**
   * Flew off a bend (careen formula §12.12, consequence per §12.17): slide off along the
   * MOMENTUM tangent while spinning out into the corner's turn direction (asymptotic ≤
   * careenMaxSpinRad, §12.16), following the surface height while fading out. The bricks stay
   * in the car — only collisions and debris hits explode (§12.17).
   */
  private enterCareened(): void {
    this.state = CAR_STATE.Careened
    this.fadeElapsedMs = 0
    // Momentum (§12.16): the car's position was following the polyline, so its velocity at the
    // moment of departure is the current segment tangent.
    this.careenBaseTangent = this.tangentAngle
    this.finalDx = Math.cos(this.tangentAngle)
    this.finalDz = Math.sin(this.tangentAngle)
    this.setTangentTarget(this.tangentAngle)
    this.careenSpinDir = this.turnDirectionAt(this.seg)
    this.careenSpinElapsedMs = 0
    this.coastS0 = this.s
    this.coastX = this.holder.position.x
    this.coastZ = this.holder.position.z
    this.coastY = this.holder.position.y
    this.overspeedDist = 0

    this.material.transparent = true
    this.material.opacity = 1
    this.material.needsUpdate = true

    if (this.devLogEnabled) {
      console.log(`${this.label} CAREENED OFF s=${this.s.toFixed(1)} v=${this.v.toFixed(2)}`)
    }
    this.logElapsedMs = 0
  }

  /**
   * Careen spin-out (§12.16): the heading target sweeps from the momentum tangent into the
   * corner's turn direction, asymptotically toward careenMaxSpinRad with time constant
   * careenSpinTauMs — a rapid spin that eases off, carrying the corner's angular momentum,
   * never a snap.
   */
  private updateCareenSpin(stepSeconds: number): void {
    this.careenSpinElapsedMs += stepSeconds * 1000
    const tauMs = Math.max(config.careenSpinTauMs, EPSILON_MS)
    const spin = config.careenMaxSpinRad * (1 - Math.exp(-this.careenSpinElapsedMs / tauMs))
    this.setTangentTarget(this.careenBaseTangent + this.careenSpinDir * spin)
  }

  /** Turn direction at a segment: +1 continues increasing heading (cross ≥ 0), −1 otherwise. */
  private turnDirectionAt(seg: number): number {
    if (seg + 2 > this.pointCount - 1) return 1
    const ux = this.points[(seg + 1) * 2] - this.points[seg * 2]
    const uz = this.points[(seg + 1) * 2 + 1] - this.points[seg * 2 + 1]
    const vx = this.points[(seg + 2) * 2] - this.points[(seg + 1) * 2]
    const vz = this.points[(seg + 2) * 2 + 1] - this.points[(seg + 1) * 2 + 1]
    const cross = ux * vz - uz * vx
    return cross >= 0 ? 1 : -1
  }

  /**
   * Collision / debris-hit exit (§5.6, §5.7, §12.17): the car bursts into its own bricks via the
   * shared debris system. Bricks inherit the car's momentum at departure (current segment
   * tangent × speed), plus a radial burst from `(crashX, crashZ)` (collision: contact midpoint;
   * debris hit: the struck brick). The debris pool owns the tumble/bounce/hold/fade timeline;
   * here the car mesh is released, 'carCrashed' is emitted at the crash moment and the
   * controller is resolved immediately.
   */
  private explodeNow(cue: string, crashX: number, crashZ: number): void {
    const posX = this.holder.position.x
    const posY = this.holder.position.y
    const posZ = this.holder.position.z
    const yaw = this.holder.rotation.y
    const velX = Math.cos(this.tangentAngle) * this.v
    const velZ = Math.sin(this.tangentAngle) * this.v

    this.debris.explodeCar(this.bricks, posX, posZ, posY, yaw, velX, velZ, crashX, crashZ)

    // M7 event semantics: the crash is counted when it happens (not after a fade), the mesh is
    // disposed at once (its bricks now live in the debris pool), and the controller is resolved.
    this.state = CAR_STATE.Resolved
    this.overspeedDist = 0
    this.mesh.geometry.dispose()
    this.material.dispose()
    this.holder.removeFromParent()
    if (this.devLogEnabled) {
      console.log(`${this.label} ${cue} s=${this.s.toFixed(1)} v=${this.v.toFixed(2)}`)
    }
    emit('carCrashed')
  }

  /** Faded out after finishing or careening off: release resources, emit the outcome event. */
  private resolve(): void {
    const careened = this.state === CAR_STATE.Careened
    this.state = CAR_STATE.Resolved
    this.material.opacity = 0
    this.mesh.geometry.dispose()
    this.material.dispose()
    this.holder.removeFromParent()
    if (this.devLogEnabled) console.log(`${this.label} resolved`)
    // M9 counter hooks: 'carCrashed' for cars that flew off a bend, 'carFinished' for road-enders.
    emit(careened ? 'carCrashed' : 'carFinished')
  }

  /** DEV-only, rate-limited tuning log (vLimit / target / v per car). Dead code in production. */
  private devLog(dtMs: number): void {
    if (!this.devLogEnabled) return
    this.logElapsedMs += dtMs
    if (this.logElapsedMs < DEV_LOG_INTERVAL_MS) return
    this.logElapsedMs = 0
    const limit = Number.isFinite(this.lastVLimit) ? this.lastVLimit.toFixed(1) : '∞'
    const phase =
      this.state === CAR_STATE.Finished
        ? 'FINISHED'
        : this.state === CAR_STATE.Careened
          ? 'CAREENED'
          : 'DRIVING'
    console.log(
      `${this.label} ${phase} s=${this.s.toFixed(1)} v=${this.v.toFixed(1)} vLimit=${limit} target=${this.lastTarget.toFixed(1)}`,
    )
  }
}
