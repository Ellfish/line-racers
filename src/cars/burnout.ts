import * as THREE from 'three'
import { config } from '../config'
import { PALETTE } from '../palette'
import type { RoadBuilder } from '../world/roadBuilder'
import { CAR_REST_Y } from './spawn'

/**
 * Launch burnout (§12.13, ART.md §10): the brief rear-wheel burnout a car does when it
 * launches from rest at the DRIVE entry (all cars launch together, on the same fixed step —
 * the trigger is CarController construction). Launch-only: cars never re-burnout mid-round.
 *
 * TWO halves, both config-driven and independently disable-able:
 *
 * SMOKE (BurnoutSmoke + per-car scheduling in Burnout) — small grey puffs rising from behind
 * each rear wheel, expanding and fading over ~0.4s with a slight per-wheel stagger. ONE shared
 * THREE.InstancedMesh (32 slots, own material, frustumCulled = false, one draw call) — NOT
 * permanent pool bricks and NOT the debris system. Per-puff opacity is not natively supported
 * on InstancedMesh, so the sanctioned cheap trick on this additive-friendly black scene is used:
 * per-instance COLOR fades toward black with THREE.AdditiveBlending — a puff vanishing into the
 * black background reads as fading out. Puffs rise (constant upward speed + random drift) and
 * expand (per-instance scale via matrix compose like debris does). Slot reuse via a free list;
 * zero per-step allocations (per-slot state lives in typed arrays; matrix composition uses
 * preallocated scratch).
 *
 * RUBBER (Burnout, stamped through RoadBuilder.addSurfaceDecal) — dark thin flat bricks just
 * above the road top (palette `black`, spanning y 1.02 → 1.08) at the wheel-track laterals
 * (±2 from the car's centreline, ART.md §8), laid PROGRESSIVELY as the car travels its first
 * rubberLengthUnits: each stamp happens on the fixed step the car's arc passes that point, so
 * a strip appears behind the car as it passes. Strips are stamped as overlapping square pads
 * (spacing < width) along the path — the codebase rasterizes rather than rotates (see the
 * sub-voxel curbs), and the road VoxelPool composes translation × scale only. They live in the
 * existing road pool, so they clear with the round at reset and fade with the roads.
 */

/** Shared smoke capacity: sized for maxLines (3) cars × 2 wheels × puffsPerWheel (4) = 24 live
 *  puffs with headroom. Over-budget spawns are silently dropped (a puff is transient garnish). */
const SMOKE_CAPACITY = 32
/** Guards fixed-step floating-point drift so timers fire on their nominal step. */
const EPSILON_MS = 1e-6
const ARC_EPSILON = 1e-6
const TWO_PI = Math.PI * 2

/**
 * The shared burnout smoke pool: one InstancedMesh of unit cubes with an own additive
 * MeshBasicMaterial (lighting-independent colour; per-instance colour fades toward black).
 * Add it to the scene once; GameState advances and clears it alongside the other pools.
 */
export class BurnoutSmoke {
  /** The single instanced mesh for all burnout smoke (add it to the scene once). */
  readonly mesh: THREE.InstancedMesh

  private readonly alive: Uint8Array
  /** Free slot stack: the next slot to hand out is at the end. */
  private readonly freeSlots: number[] = []
  /** Per-slot puff state (typed arrays — zero runtime allocation). */
  private readonly px: Float64Array
  private readonly py: Float64Array
  private readonly pz: Float64Array
  private readonly vx: Float64Array
  private readonly vy: Float64Array
  private readonly vz: Float64Array
  private readonly ageMs: Float64Array
  private readonly lifeMs: Float64Array
  private readonly startScale: Float64Array
  private readonly endScale: Float64Array

  private readonly baseColor: THREE.Color
  private readonly hidden = new THREE.Matrix4().makeScale(0, 0, 0)
  // Preallocated scratch for per-puff matrix composition.
  private readonly tmpPosition = new THREE.Vector3()
  private readonly tmpScale = new THREE.Vector3()
  private readonly tmpQuaternion = new THREE.Quaternion() // identity — puffs never rotate
  private readonly tmpMatrix = new THREE.Matrix4()
  private readonly tmpColor = new THREE.Color()

  private countValue = 0

  constructor() {
    this.alive = new Uint8Array(SMOKE_CAPACITY)
    this.px = new Float64Array(SMOKE_CAPACITY)
    this.py = new Float64Array(SMOKE_CAPACITY)
    this.pz = new Float64Array(SMOKE_CAPACITY)
    this.vx = new Float64Array(SMOKE_CAPACITY)
    this.vy = new Float64Array(SMOKE_CAPACITY)
    this.vz = new Float64Array(SMOKE_CAPACITY)
    this.ageMs = new Float64Array(SMOKE_CAPACITY)
    this.lifeMs = new Float64Array(SMOKE_CAPACITY)
    this.startScale = new Float64Array(SMOKE_CAPACITY)
    this.endScale = new Float64Array(SMOKE_CAPACITY)
    this.baseColor = new THREE.Color(PALETTE.smokeGrey)

    const geometry = new THREE.BoxGeometry(1, 1, 1)
    const material = new THREE.MeshBasicMaterial({
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    })
    this.mesh = new THREE.InstancedMesh(geometry, material, SMOKE_CAPACITY)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    // Puffs are spawned dynamically all over the round's roads — never cull the mesh as a whole.
    this.mesh.frustumCulled = false

    const black = new THREE.Color(PALETTE.background)
    for (let slot = 0; slot < SMOKE_CAPACITY; slot++) {
      this.mesh.setMatrixAt(slot, this.hidden)
      this.mesh.setColorAt(slot, black)
      this.freeSlots.push(SMOKE_CAPACITY - 1 - slot)
    }
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  /** Number of live puffs. */
  get count(): number {
    return this.countValue
  }

  /**
   * Spawn one puff at (x, y, z): constant rise speed + random horizontal drift, expanding from
   * puffStartScale to puffEndScale over puffLifeMs while its instance colour fades toward black.
   * Silently dropped when all 32 slots are live (sized so this cannot happen in normal play).
   */
  spawn(x: number, y: number, z: number): void {
    const slot = this.freeSlots.pop()
    if (slot === undefined) return
    const smoke = config.burnout.smoke

    this.alive[slot] = 1
    this.px[slot] = x
    this.py[slot] = y
    this.pz[slot] = z
    const drift = smoke.puffDriftUnitsPerSec * Math.random()
    const angle = Math.random() * TWO_PI
    this.vx[slot] = Math.cos(angle) * drift
    this.vy[slot] = smoke.puffRiseSpeedUnitsPerSec
    this.vz[slot] = Math.sin(angle) * drift
    this.ageMs[slot] = 0
    this.lifeMs[slot] = Math.max(smoke.puffLifeMs, EPSILON_MS)
    this.startScale[slot] = smoke.puffStartScale
    this.endScale[slot] = smoke.puffEndScale

    this.tmpPosition.set(x, y, z)
    this.tmpScale.set(smoke.puffStartScale, smoke.puffStartScale, smoke.puffStartScale)
    this.tmpMatrix.compose(this.tmpPosition, this.tmpQuaternion, this.tmpScale)
    this.mesh.setMatrixAt(slot, this.tmpMatrix)
    this.mesh.setColorAt(slot, this.baseColor)
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
    this.countValue += 1
  }

  /** Advance every live puff (rise, expand, fade) by one fixed step. Allocation-free. */
  update(stepSeconds: number): void {
    if (this.countValue === 0) return
    const dtMs = stepSeconds * 1000
    let changed = false

    for (let slot = 0; slot < SMOKE_CAPACITY; slot++) {
      if (this.alive[slot] === 0) continue
      const age = this.ageMs[slot] + dtMs
      const life = this.lifeMs[slot]
      if (age >= life - EPSILON_MS) {
        // Expired: hide the instance and return the slot to the free list.
        this.alive[slot] = 0
        this.mesh.setMatrixAt(slot, this.hidden)
        this.freeSlots.push(slot)
        this.countValue -= 1
        changed = true
        continue
      }

      this.ageMs[slot] = age
      const t = age / life
      this.px[slot] += this.vx[slot] * stepSeconds
      this.py[slot] += this.vy[slot] * stepSeconds
      this.pz[slot] += this.vz[slot] * stepSeconds
      const scale = this.startScale[slot] + (this.endScale[slot] - this.startScale[slot]) * t

      this.tmpPosition.set(this.px[slot], this.py[slot], this.pz[slot])
      this.tmpScale.set(scale, scale, scale)
      this.tmpMatrix.compose(this.tmpPosition, this.tmpQuaternion, this.tmpScale)
      this.mesh.setMatrixAt(slot, this.tmpMatrix)
      // Additive fade: the instance colour eases toward black, so the puff melts into the
      // black background exactly like an opacity fade — without per-instance opacity support.
      this.tmpColor.copy(this.baseColor).multiplyScalar(1 - t)
      this.mesh.setColorAt(slot, this.tmpColor)
      changed = true
    }

    if (changed) {
      this.mesh.instanceMatrix.needsUpdate = true
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
    }
  }

  /** Hide every puff instantly and return every slot to the free list (round reset). */
  clear(): void {
    let removed = false
    for (let slot = 0; slot < SMOKE_CAPACITY; slot++) {
      if (this.alive[slot] === 1) {
        this.alive[slot] = 0
        this.mesh.setMatrixAt(slot, this.hidden)
        removed = true
      }
      this.freeSlots[slot] = SMOKE_CAPACITY - 1 - slot
    }
    this.freeSlots.length = SMOKE_CAPACITY
    if (removed) this.mesh.instanceMatrix.needsUpdate = true
    this.countValue = 0
  }
}

/**
 * Per-car launch burnout scheduler: smoke puff timing + progressive rubber stamping. One
 * instance per CarController, constructed at the launch moment (the controller's construction)
 * and advanced once per fixed step from CarController.update() until `active` turns false.
 * Pure scalar state — no per-step allocations.
 */
export class Burnout {
  private readonly smoke: BurnoutSmoke
  private readonly roads: RoadBuilder
  /** The car's conditioned polyline (arc-position source for rubber stamps). */
  private readonly points: Float32Array
  private readonly cum: Float64Array
  private readonly pointCount: number

  private readonly smokeEnabled: boolean
  private readonly rubberEnabled: boolean
  private readonly durationMs: number
  private readonly puffIntervalMs: number
  private readonly rubberLength: number
  private readonly stripSpacing: number

  /** Smoke scheduler state: ms since launch, and the next spawn time per wheel. */
  private elapsedMs = 0
  private nextPuffAMs = 0
  private nextPuffBMs = 0
  /** Rubber state: next arc to stamp, and the segment cursor for locate(). */
  private nextRubberArc = 0
  private seg = 0
  // locate() scratch (scalars — no objects).
  private locX = 0
  private locZ = 0
  private locNx = 0
  private locNz = 1

  constructor(
    smoke: BurnoutSmoke,
    roads: RoadBuilder,
    points: Float32Array,
    cum: Float64Array,
    pointCount: number,
  ) {
    this.smoke = smoke
    this.roads = roads
    this.points = points
    this.cum = cum
    this.pointCount = pointCount

    const burnout = config.burnout
    this.smokeEnabled = burnout.burnoutDurationMs > EPSILON_MS
    this.rubberEnabled = burnout.rubberLengthUnits > ARC_EPSILON
    this.durationMs = burnout.burnoutDurationMs
    this.puffIntervalMs = Math.max(
      this.durationMs / Math.max(1, burnout.smoke.puffsPerWheel),
      EPSILON_MS,
    )
    this.nextPuffBMs = burnout.smoke.perWheelStaggerMs
    this.stripSpacing = Math.max(burnout.rubber.stripSpacingUnits, ARC_EPSILON)
    // Never stamp past the road's own end (a road shorter than rubberLengthUnits just runs out).
    const totalLength = pointCount > 0 ? cum[pointCount - 1] : 0
    this.rubberLength = Math.min(burnout.rubberLengthUnits, totalLength)
  }

  /** True while the launch burnout still has scheduled work (smoke spawns or rubber stamps). */
  get active(): boolean {
    return (
      (this.smokeEnabled && this.elapsedMs < this.durationMs) ||
      (this.rubberEnabled && this.nextRubberArc <= this.rubberLength)
    )
  }

  /**
   * Advance one fixed step. `carX/carZ/carY/yaw` = the car's current holder pose; `s` = its arc
   * position along the polyline (already advanced this step). Puffs spawn at the current
   * behind-the-wheel positions, so the plume trails behind the accelerating car; rubber stamps
   * every strip arc the car has now passed.
   */
  advance(
    dtMs: number,
    carX: number,
    carZ: number,
    carY: number,
    yaw: number,
    s: number,
  ): void {
    if (this.smokeEnabled && this.elapsedMs < this.durationMs) {
      this.elapsedMs = Math.min(this.elapsedMs + dtMs, this.durationMs)
      // Rear wheels launch together with a slight per-wheel stagger; interval = duration / puffs.
      while (this.nextPuffAMs <= this.elapsedMs && this.nextPuffAMs < this.durationMs - EPSILON_MS) {
        this.spawnWheelPuff(carX, carZ, carY, yaw, 1)
        this.nextPuffAMs += this.puffIntervalMs
      }
      while (this.nextPuffBMs <= this.elapsedMs && this.nextPuffBMs < this.durationMs - EPSILON_MS) {
        this.spawnWheelPuff(carX, carZ, carY, yaw, -1)
        this.nextPuffBMs += this.puffIntervalMs
      }
    }

    if (this.rubberEnabled && this.nextRubberArc <= this.rubberLength) {
      // Stamp every strip arc up to the arc the car has now reached — laid behind it as it goes.
      const capArc = Math.min(s, this.rubberLength)
      while (this.nextRubberArc <= capArc + ARC_EPSILON) {
        this.stampRubberRow(this.nextRubberArc)
        this.nextRubberArc += this.stripSpacing
      }
    }
  }

  /** Spawn one puff behind the given rear wheel (+1 = left track, −1 = right track). */
  private spawnWheelPuff(
    carX: number,
    carZ: number,
    carY: number,
    yaw: number,
    side: number,
  ): void {
    const cos = Math.cos(yaw)
    const sin = Math.sin(yaw)
    const lx = config.burnout.rearAxleLocalX
    const lz = side * config.burnout.wheelTrackLateralUnits
    // Ry(yaw): (lx, lz) → (lx·cos + lz·sin, −lx·sin + lz·cos) — the nose convention of spawn.ts.
    this.smoke.spawn(
      carX + lx * cos + lz * sin,
      carY + config.burnout.smoke.puffSpawnHeightUnits,
      carZ - lx * sin + lz * cos,
    )
  }

  /** Stamp one pair of rubber pads (one per wheel track) at arc `arc` along the polyline. */
  private stampRubberRow(arc: number): void {
    this.locate(arc)
    const rubber = config.burnout.rubber
    const y = CAR_REST_Y + rubber.stripBottomGapUnits + rubber.stripHeightUnits * 0.5
    for (let side = -1; side <= 1; side += 2) {
      const lateral = side * config.burnout.wheelTrackLateralUnits
      this.roads.addSurfaceDecal(
        this.locX + this.locNx * lateral,
        y,
        this.locZ + this.locNz * lateral,
        'black',
        rubber.stripWidthUnits,
        rubber.stripWidthUnits,
        rubber.stripHeightUnits,
      )
    }
  }

  /** Locate the path point + left normal at arc `arc` (same segment walk as the controller). */
  private locate(arc: number): void {
    const lastSeg = this.pointCount - 2
    let seg = this.seg
    while (seg < lastSeg && arc > this.cum[seg + 1] + ARC_EPSILON) seg++
    if (seg > lastSeg) seg = lastSeg
    this.seg = seg

    const o = seg * 2
    const ax = this.points[o]
    const az = this.points[o + 1]
    const bx = this.points[o + 2]
    const bz = this.points[o + 3]
    const span = this.cum[seg + 1] - this.cum[seg]
    let f = span > ARC_EPSILON ? (arc - this.cum[seg]) / span : 0
    if (f < 0) f = 0
    else if (f > 1) f = 1
    this.locX = ax + (bx - ax) * f
    this.locZ = az + (bz - az) * f

    let tx = 1
    let tz = 0
    if (span > ARC_EPSILON) {
      tx = (bx - ax) / span
      tz = (bz - az) / span
    }
    // Path normal in the ground plane (left side of the direction of travel).
    this.locNx = -tz
    this.locNz = tx
  }
}
