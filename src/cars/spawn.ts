import * as THREE from 'three'
import { config } from '../config'
import type { Stroke } from '../path/stroke'
import { buildCarMesh } from './build'
import { parseCarModel, type Brick } from './model'
import { pickCarModel } from './registry'

/**
 * Cars-appear step (M4, PLAN.md §4, §5.4; ART.md §1, §2, §8).
 *
 * One car per road, built with the M1 builder (src/cars/build.ts):
 *   - seated at the conditioned stroke's first sample (conditioning anchors sample 0 to where the
 *     player pressed down), bottom face at world y = 1 (road top; car brick y = 1 + authored y);
 *   - yawed so local +x (the nose: splitter, valance, grille) leads along the road's initial
 *     tangent (dx, dz): Ry(yaw)·(1,0,0) = (cos yaw, 0, −sin yaw) = (dx, dz) ⇒ yaw = atan2(−dz, dx).
 *
 * Per-car timeline (PLAN.md §4):
 *   WAITING (hidden until its drop begins — no floating wait)
 *     → DROPPING (accelerating, exponentially damped fall from carDropHeightUnits, then a subtle
 *       squash-and-rebound landing)
 *     → REVVING (rapid small roll/rock wobble for carRevDurationMs)
 *     → IDLE (parked at the spawn point; the M5 CarController takes over from here and drives).
 *     The spawner exposes each car's holder/mesh/material/stroke via spawnedCars.
 *
 * Timing (all from config, so the LAST car finishes revving within spawnStepTotalMs):
 *   lastStart = spawnStepTotalMs − carDropDurationMs − carRevDurationMs
 *   stagger   = lastStart / max(1, carCount − 1)
 *   start(i)  = i · stagger            (first car always at 0)
 *
 * The holder node carries world position + yaw only; the mesh child carries the local animation
 * (roll about local x, pitch about local z, scale), so the animation axes stay aligned with the
 * car's heading. The update loop allocates nothing: scalar math plus direct mesh property writes.
 */

/** World y of a car's bottom face on a road (ART.md §1: road bricks occupy y 0→1, car = 1 + authored y). */
export const CAR_REST_Y = 1
/** Guards fixed-step floating-point drift so phase boundaries fire on their nominal step. */
const EPSILON_MS = 1e-6
const TWO_PI = Math.PI * 2

/** Per-car appear substates. */
const CAR_PHASE = {
  Waiting: 0,
  Dropping: 1,
  Revving: 2,
  Idle: 3,
} as const
type CarPhase = (typeof CAR_PHASE)[keyof typeof CAR_PHASE]

/** What a driving controller (M5) needs from a spawned car: its nodes, material and road. */
export interface SpawnedCarHandle {
  /** Yaw-only holder: world position on the road + heading. */
  readonly holder: THREE.Group
  /** Mesh built by the M1 builder; child of holder, carries the local roll/pitch/squash animation. */
  readonly mesh: THREE.Mesh
  readonly material: THREE.MeshLambertMaterial
  /** The conditioned stroke/road this car spawned on (the polyline it drives in M5). */
  readonly stroke: Stroke
  /** Parsed model bricks (1:1 with the merged geometry) — debris spawn data for crashes (M7). */
  readonly bricks: readonly Brick[]
}

interface SpawnedCar extends SpawnedCarHandle {
  /** This car's start offset on the spawn timeline (ms). */
  readonly startMs: number
  phase: CarPhase
}

/** Owns the round's car meshes and their appear/fade animations (one car per road, max maxLines). */
export class CarSpawner {
  /** Scene-graph root for every car of the round — add it to the scene once. */
  readonly root = new THREE.Group()

  private readonly cars: SpawnedCar[] = []
  /** Milliseconds since the spawn step began (advances every fixed step). */
  private timelineMs = 0
  /** Timeline time at which the last car finishes revving (all cars are parked afterwards). */
  private lastCarDoneMs = 0
  /** Airborne part of DROPPING (ms): carDropDurationMs minus the landing bounce window. */
  private fallMs = 0

  private fading = false
  private fadeDone = false
  private fadeDurationMs = 0
  private fadeRemainingMs = 0

  /** Number of cars in the round. */
  get count(): number {
    return this.cars.length
  }

  /** True once every car has finished revving and is parked (idle). */
  get allRevsFinished(): boolean {
    return this.timelineMs >= this.lastCarDoneMs - EPSILON_MS
  }

  /** Handles to the round's spawned cars (one per valid stroke, in spawn order) for the DRIVE phase. */
  get spawnedCars(): readonly SpawnedCarHandle[] {
    return this.cars
  }

  /** True once a startFade() fade has run to completion. */
  get fadeComplete(): boolean {
    return this.fadeDone
  }

  /**
   * Spawn one car per conditioned stroke/road and start the staggered appear timeline.
   * Cars stay hidden until their own drop begins.
   */
  spawn(strokes: readonly Stroke[]): void {
    this.clear()
    this.timelineMs = 0
    this.lastCarDoneMs = 0
    this.fallMs = Math.max(config.carDropDurationMs - config.carDropBounceMs, EPSILON_MS)

    const count = strokes.length
    const lastStartMs = Math.max(
      0,
      config.spawnStepTotalMs - config.carDropDurationMs - config.carRevDurationMs,
    )
    const staggerMs = lastStartMs / Math.max(1, count - 1)

    for (let i = 0; i < count; i++) {
      const stroke = strokes[i]
      const pts = stroke.points
      if (stroke.pointCount < 2 || pts.length < 4) continue

      // Spawn at the conditioned stroke's first sample (anchored start of the drawn line).
      const x0 = pts[0]
      const z0 = pts[1]
      // Initial path tangent from sample 0 → sample 1.
      let dx = pts[2] - x0
      let dz = pts[3] - z0
      if (dx * dx + dz * dz < 1e-12) {
        dx = 1
        dz = 0
      }

      const model = pickCarModel(i)
      const bricks = parseCarModel(model)
      const mesh = buildCarMesh(bricks)
      const material = mesh.material as THREE.MeshLambertMaterial
      const holder = new THREE.Group()
      holder.position.set(x0, CAR_REST_Y + config.carDropHeightUnits, z0)
      // Yaw that aims local +x (nose) along the initial ground tangent (dx, dz).
      holder.rotation.y = Math.atan2(-dz, dx)
      holder.visible = false // WAITING: hidden until this car's drop begins
      holder.add(mesh)
      this.root.add(holder)

      const startMs = i * staggerMs
      this.cars.push({
        holder,
        mesh,
        material,
        stroke,
        bricks,
        startMs,
        phase: CAR_PHASE.Waiting,
      })
      const doneMs = startMs + config.carDropDurationMs + config.carRevDurationMs
      if (doneMs > this.lastCarDoneMs) this.lastCarDoneMs = doneMs
    }
  }

  /** Advance every car's appear animation and the round-end fade by one fixed step. */
  update(stepSeconds: number): void {
    const dtMs = stepSeconds * 1000
    this.timelineMs += dtMs

    const dropMs = config.carDropDurationMs
    const revMs = config.carRevDurationMs
    const dropRevMs = dropMs + revMs

    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i]
      if (car.phase === CAR_PHASE.Idle) continue
      const t = this.timelineMs - car.startMs
      if (t < 0) continue // WAITING: stays hidden

      if (car.phase === CAR_PHASE.Waiting) {
        car.phase = CAR_PHASE.Dropping
        car.holder.visible = true
      }

      if (t < dropMs) {
        this.applyDropping(car, t)
      } else if (t < dropRevMs) {
        if (car.phase === CAR_PHASE.Dropping) car.phase = CAR_PHASE.Revving
        this.applyRevving(car, t - dropMs)
      } else {
        // Revving finished: settle exactly at rest and park.
        car.phase = CAR_PHASE.Idle
        this.applyRest(car)
      }
    }

    if (this.fading) {
      this.fadeRemainingMs -= dtMs
      if (this.fadeRemainingMs <= EPSILON_MS) {
        this.fadeRemainingMs = 0
        this.fadeDone = true
        for (let i = 0; i < this.cars.length; i++) this.cars[i].material.opacity = 0
      } else {
        const opacity = this.fadeRemainingMs / this.fadeDurationMs
        for (let i = 0; i < this.cars.length; i++) this.cars[i].material.opacity = opacity
      }
    }
  }

  /** Begin fading every car out over `durationMs` (round-end fade, alongside roads and glow). */
  startFade(durationMs: number): void {
    this.fading = true
    this.fadeDone = false
    this.fadeDurationMs = Math.max(durationMs, EPSILON_MS)
    this.fadeRemainingMs = this.fadeDurationMs
    for (let i = 0; i < this.cars.length; i++) {
      const material = this.cars[i].material
      material.transparent = true
      material.opacity = 1
      material.needsUpdate = true
    }
  }

  /** Remove every car from the scene graph and dispose its GPU resources (reset). */
  clear(): void {
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i]
      this.root.remove(car.holder)
      car.holder.remove(car.mesh)
      car.mesh.geometry.dispose()
      car.material.dispose()
    }
    this.cars.length = 0
    this.timelineMs = 0
    this.lastCarDoneMs = 0
    this.fading = false
    this.fadeDone = false
    this.fadeDurationMs = 0
    this.fadeRemainingMs = 0
  }

  /** Parked car: bottom on the road top, no roll/pitch, unit scale. */
  private applyRest(car: SpawnedCar): void {
    car.holder.position.y = CAR_REST_Y
    car.mesh.rotation.set(0, 0, 0)
    car.mesh.scale.set(1, 1, 1)
  }

  /** DROPPING (t in [0, carDropDurationMs)): damped accelerating fall, then squash-and-rebound. */
  private applyDropping(car: SpawnedCar, tMs: number): void {
    if (tMs < this.fallMs) {
      // Fall: gravity-feel target (t/fallMs)² driven through the first-order exponential smoother
      // y' = (target − y)/τ (PLAN.md §4 motion rule), solved in closed form for that target:
      //   Y(x) = x² − 2q·x + 2q²·(1 − e^(−x/q)),  x = t/fallMs,  q = τ/fallMs.
      // Normalizing by Y(1) lands the car exactly on the road at t = fallMs; Y'' ≥ 0 throughout,
      // so the motion accelerates like gravity after a gently damped start.
      const q = Math.max(config.carDropSmoothTauMs, EPSILON_MS) / this.fallMs
      const x = tMs / this.fallMs
      const raw = x * x - 2 * q * x + 2 * q * q * (1 - Math.exp(-x / q))
      const landed = 1 - 2 * q + 2 * q * q * (1 - Math.exp(-1 / q))
      const progress = raw / landed
      car.holder.position.y = CAR_REST_Y + config.carDropHeightUnits * (1 - progress)
      car.mesh.rotation.set(0, 0, 0)
      car.mesh.scale.set(1, 1, 1)
      return
    }

    // Touchdown: damped squash-and-rebound on scale y (the scale pivot is the footprint centre on
    // the bottom face, so the tyre/splitter bottoms stay exactly on the road top). The decaying
    // cosine starts fully squashed, rebounds through a slight stretch, and the normalized envelope
    // brings the squash to exactly zero at the end of the bounce window.
    const bounceMs = config.carDropBounceMs
    const b = tMs - this.fallMs
    const u = Math.min(1, Math.max(0, b / bounceMs))
    const decayMs = Math.max(config.carSquashDecayMs, EPSILON_MS)
    const tail = Math.exp(-bounceMs / decayMs)
    const envelope = (Math.exp(-b / decayMs) - tail) / (1 - tail)
    const squash =
      config.carSquashAmount * envelope * Math.cos(TWO_PI * config.carSquashCycles * u)
    const bulge = 1 + squash * config.carSquashBulgeFactor
    car.holder.position.y = CAR_REST_Y
    car.mesh.rotation.set(0, 0, 0)
    car.mesh.scale.set(bulge, 1 - squash, bulge)
  }

  /** REVVING (t in [0, carRevDurationMs)): rapid small roll/rock wobble, eased in and out. */
  private applyRevving(car: SpawnedCar, tMs: number): void {
    const u = Math.min(1, Math.max(0, tMs / Math.max(config.carRevDurationMs, EPSILON_MS)))
    const env = Math.sin(Math.PI * u)
    const window = env * env // 0 at both ends: no hard cut into or out of the wobble
    const theta = u * config.carRevDurationMs * 0.001 * TWO_PI * config.carRevFrequencyHz
    const roll = config.carRevRollRad * window * Math.sin(theta)
    const pitchAndPulse = Math.sin(2 * theta)
    const pitch = config.carRevPitchRad * window * pitchAndPulse
    const pulse = config.carRevScalePulse * window * pitchAndPulse
    car.holder.position.y = CAR_REST_Y
    car.mesh.rotation.set(roll, 0, pitch)
    car.mesh.scale.set(1, 1 + pulse, 1)
  }
}
