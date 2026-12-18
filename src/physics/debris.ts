import * as THREE from 'three'
import { CAR_ANCHOR, type Brick } from '../cars/model'
import { config } from '../config'
import { PALETTE, type PaletteId } from '../palette'
import type { RoadBuilder } from '../world/roadBuilder'

/**
 * Crash debris system (M7, PLAN.md §5.7, §6, §7, edge cases #16, #17, #19).
 *
 * The car's own bricks (1:1 with its merged geometry, ART.md §2) are handed to this preallocated
 * pool and explode out of the car's world transform:
 *   - Each brick starts at the car's position + Ry(yaw) · local brick centre, oriented with the
 *     car, carrying `carVelocity · debrisInheritFactor` plus a radial impulse from the crash point
 *     (±30% random) and `debrisUpImpulse` upward, with a random fixed spin axis and rate.
 *   - Fixed-step integration: gravity, constant-axis spin, ground bounce (restitution), horizontal
 *     friction and spin damping per bounce. Bricks never collide with each other.
 *   - Road-aware rest plane: a brick centre settles at y = 1.5 on a road cell (road top y = 1) and
 *     y = 0.5 on open ground (ground y = 0). Road lookup happens ONLY at candidate contact moments
 *     (crossing y = 1.5 downward or reaching y = 0.5), never per airborne frame.
 *   - Timeline: ONE shared hold timer counted from the LAST crash: bricks tumble for
 *     config.crashFadeDelayMs, fade over config.fadeOutDurationMs via the shared material opacity,
 *     then the pool clears and `settled` becomes true. A new crash resets the hold timer.
 *
 * One THREE.InstancedMesh (unit box geometry + own MeshLambertMaterial with per-instance colours);
 * free-list slots like the voxel pool. Zero per-step allocations: per-slot state lives in typed
 * arrays and matrix composition uses preallocated scratch objects.
 */

/** Brick-centre rest height on open ground (ground surface y = 0; unit brick spans y 0→1). */
const GROUND_REST_CENTER_Y = 0.5
/** Brick-centre rest height on a road cell (road top y = 1; unit brick spans y 1→2). */
const ROAD_REST_CENTER_Y = 1.5
/** Post-bounce vertical speed below this (u/s) settles the brick instead of hopping again. */
const REST_BOUNCE_SPEED = 1.2
/** Horizontal velocity retained per ground bounce (coulomb-ish sliding loss). */
const GROUND_FRICTION_PER_BOUNCE = 0.65
/** Spin rate retained per ground bounce. */
const SPIN_DAMPING_PER_BOUNCE = 0.55
/** Random-radial impulse spread: ±30% around config.debrisRadialImpulse. */
const RADIAL_MIN_FACTOR = 0.7
const RADIAL_SPREAD = 0.6
/** Spin rate range as a fraction of config.debrisSpinMaxRadPerSec (always visibly tumbling). */
const SPIN_MIN_FACTOR = 0.35
const SPIN_SPREAD = 0.65
/** Guards fixed-step floating-point drift so timers fire on their nominal step. */
const EPSILON_MS = 1e-6
const TWO_PI = Math.PI * 2

export class DebrisSystem {
  /** The single instanced mesh for all debris (add it to the scene once). */
  readonly mesh: THREE.InstancedMesh

  private readonly capacity: number
  private readonly material: THREE.MeshLambertMaterial
  /** Free slot stack: the next slot to hand out is at the end. */
  private readonly freeSlots: number[] = []
  private readonly alive: Uint8Array
  private readonly resting: Uint8Array

  // Per-slot state (typed arrays — zero runtime allocation).
  private readonly px: Float64Array
  private readonly py: Float64Array
  private readonly pz: Float64Array
  private readonly vx: Float64Array
  private readonly vy: Float64Array
  private readonly vz: Float64Array
  private readonly qx: Float64Array
  private readonly qy: Float64Array
  private readonly qz: Float64Array
  private readonly qw: Float64Array
  private readonly axisX: Float64Array
  private readonly axisY: Float64Array
  private readonly axisZ: Float64Array
  private readonly spin: Float64Array

  private readonly colors: Record<PaletteId, THREE.Color>
  private readonly hidden = new THREE.Matrix4().makeScale(0, 0, 0)
  // Preallocated scratch for per-brick matrix composition.
  private readonly tmpPosition = new THREE.Vector3()
  private readonly tmpQuaternion = new THREE.Quaternion()
  private readonly tmpScale = new THREE.Vector3(1, 1, 1)
  private readonly tmpMatrix = new THREE.Matrix4()

  /** Road map consulted only at candidate ground-contact moments (wired by GameState). */
  private roads: RoadBuilder | null = null

  private countValue = 0
  /** Shared tumble timer (ms) since the last crash, while not yet fading. */
  private holdElapsedMs = 0
  private fading = false
  private fadeElapsedMs = 0

  constructor(capacity: number = config.debrisBrickBudget) {
    this.capacity = Math.max(1, Math.floor(capacity))
    this.alive = new Uint8Array(this.capacity)
    this.resting = new Uint8Array(this.capacity)
    this.px = new Float64Array(this.capacity)
    this.py = new Float64Array(this.capacity)
    this.pz = new Float64Array(this.capacity)
    this.vx = new Float64Array(this.capacity)
    this.vy = new Float64Array(this.capacity)
    this.vz = new Float64Array(this.capacity)
    this.qx = new Float64Array(this.capacity)
    this.qy = new Float64Array(this.capacity)
    this.qz = new Float64Array(this.capacity)
    this.qw = new Float64Array(this.capacity)
    this.axisX = new Float64Array(this.capacity)
    this.axisY = new Float64Array(this.capacity)
    this.axisZ = new Float64Array(this.capacity)
    this.spin = new Float64Array(this.capacity)

    this.colors = {} as Record<PaletteId, THREE.Color>
    for (const id of Object.keys(PALETTE) as PaletteId[]) {
      this.colors[id] = new THREE.Color(PALETTE[id])
    }

    const geometry = new THREE.BoxGeometry(1, 1, 1)
    this.material = new THREE.MeshLambertMaterial()
    this.mesh = new THREE.InstancedMesh(geometry, this.material, this.capacity)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.mesh.frustumCulled = false

    const empty = new THREE.Color(PALETTE.background)
    for (let slot = 0; slot < this.capacity; slot++) {
      this.mesh.setMatrixAt(slot, this.hidden)
      this.mesh.setColorAt(slot, empty)
      this.freeSlots.push(this.capacity - 1 - slot)
    }
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  /** Wire the round's road map (called once by GameState after constructing RoadBuilder). */
  setRoads(roads: RoadBuilder): void {
    this.roads = roads
  }

  /** Number of live debris bricks currently in the pool. */
  get count(): number {
    return this.countValue
  }

  /**
   * First live brick within `radiusSq` (2D) of (x, z) whose vertical span overlaps
   * [carBottomY, carTopY] (§12.17). Returns its slot, or −1 when nothing is hit. Scalar loop
   * over live slots with an early-out for an empty pool; capacity is 512, so ≤3 cars × 512
   * checks per fixed step is trivial. Zero allocations.
   */
  hitWithin(x: number, z: number, radiusSq: number, carBottomY: number, carTopY: number): number {
    if (this.countValue === 0) return -1
    for (let slot = 0; slot < this.capacity; slot++) {
      if (this.alive[slot] === 0) continue
      const dx = this.px[slot] - x
      const dz = this.pz[slot] - z
      if (dx * dx + dz * dz > radiusSq) continue
      // Brick spans py ± 0.5; require vertical overlap with the car's span.
      if (this.py[slot] - 0.5 < carTopY && this.py[slot] + 0.5 > carBottomY) return slot
    }
    return -1
  }

  /** World x of a live brick (slot as returned by hitWithin). */
  liveBrickX(slot: number): number {
    return this.px[slot]
  }

  /** World z of a live brick (slot as returned by hitWithin). */
  liveBrickZ(slot: number): number {
    return this.pz[slot]
  }

  /** True while the shared fade-out is running. */
  get isFading(): boolean {
    return this.fading
  }

  /**
   * True once the shared debris timeline is over (pool cleared after the fade). True initially and
   * for a no-crash round; GameState waits for this before entering FADE when a crash happened.
   */
  get settled(): boolean {
    return this.countValue === 0 && !this.fading
  }

  /**
   * Explode a car's bricks at the crash moment.
   *
   * `posX/posZ/posY` = holder world position (posY = road rest height, 1), `yaw` = holder rotation
   * about Y; `velX/velZ` = car world velocity (tangent × speed) at the crash step; `crashX/crashZ`
   * = world crash point the radial burst emanates from (bend: the car's position; collision: the
   * contact midpoint). The caller disposes the car mesh; this pool owns the bricks from here on.
   */
  explodeCar(
    bricks: readonly Brick[],
    posX: number,
    posZ: number,
    posY: number,
    yaw: number,
    velX: number,
    velZ: number,
    crashX: number,
    crashZ: number,
  ): void {
    const cosYaw = Math.cos(yaw)
    const sinYaw = Math.sin(yaw)
    // Initial orientation = Ry(yaw) quaternion: leaves the bricks oriented exactly with the car.
    const halfYaw = yaw * 0.5
    const q0x = 0
    const q0y = Math.sin(halfYaw)
    const q0z = 0
    const q0w = Math.cos(halfYaw)

    const inheritX = velX * config.debrisInheritFactor
    const inheritZ = velZ * config.debrisInheritFactor
    const radialBase = config.debrisRadialImpulse
    const upImpulse = config.debrisUpImpulse
    const spinMax = config.debrisSpinMaxRadPerSec

    // One shared timer from the LAST crash (§5.7): a new crash restarts the hold and cancels any
    // in-progress fade (the shared material opacity returns to 1 for all live debris).
    this.holdElapsedMs = 0
    this.fading = false
    this.fadeElapsedMs = 0
    this.material.opacity = 1
    if (this.material.transparent) {
      this.material.transparent = false
      this.material.needsUpdate = true
    }

    let wroteAny = false
    for (let k = 0; k < bricks.length; k++) {
      const slot = this.freeSlots.pop()
      if (slot === undefined) break // hard budget reached (impossible in normal play)
      const brick = bricks[k]
      // Local brick centre: authored brick spans [x,x+1)×[y,y+1)×[z,z+1), anchor (8,0,4.5).
      const lx = brick.x + 0.5 - CAR_ANCHOR.x
      const ly = brick.y + 0.5 - CAR_ANCHOR.y
      const lz = brick.z + 0.5 - CAR_ANCHOR.z
      // Ry(yaw): (lx, lz) → (lx·cos + lz·sin, −lx·sin + lz·cos) — matches the nose convention.
      const wx = posX + lx * cosYaw + lz * sinYaw
      const wy = posY + ly
      const wz = posZ - lx * sinYaw + lz * cosYaw

      // Radial burst direction: horizontal unit vector crash point → brick (random if degenerate).
      let dx = wx - crashX
      let dz = wz - crashZ
      const dist = Math.hypot(dx, dz)
      if (dist < 1e-6) {
        const angle = Math.random() * TWO_PI
        dx = Math.cos(angle)
        dz = Math.sin(angle)
      } else {
        dx /= dist
        dz /= dist
      }
      const radial = radialBase * (RADIAL_MIN_FACTOR + RADIAL_SPREAD * Math.random())

      // Random fixed spin axis (uniform on the unit sphere) + spin rate ≤ debrisSpinMaxRadPerSec.
      const cosTheta = Math.random() * 2 - 1
      const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta))
      const phi = Math.random() * TWO_PI
      const ax = sinTheta * Math.cos(phi)
      const ay = cosTheta
      const az = sinTheta * Math.sin(phi)
      const spinRate = spinMax * (SPIN_MIN_FACTOR + SPIN_SPREAD * Math.random())

      this.alive[slot] = 1
      this.resting[slot] = 0
      this.px[slot] = wx
      this.py[slot] = wy
      this.pz[slot] = wz
      this.vx[slot] = inheritX + dx * radial
      this.vy[slot] = upImpulse
      this.vz[slot] = inheritZ + dz * radial
      this.qx[slot] = q0x
      this.qy[slot] = q0y
      this.qz[slot] = q0z
      this.qw[slot] = q0w
      this.axisX[slot] = ax
      this.axisY[slot] = ay
      this.axisZ[slot] = az
      this.spin[slot] = spinRate

      this.writeMatrix(slot, wx, wy, wz, q0x, q0y, q0z, q0w)
      this.mesh.setColorAt(slot, this.colors[brick.c])
      this.countValue += 1
      wroteAny = true
    }

    if (wroteAny) {
      this.mesh.instanceMatrix.needsUpdate = true
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
    }
  }

  /** Advance all live debris physics, the shared hold timer and the fade by one fixed step. */
  update(stepSeconds: number): void {
    if (this.countValue === 0) return

    const dtMs = stepSeconds * 1000
    const gravity = config.debrisGravity
    const restitution = config.debrisRestitution
    const roads = this.roads
    let matrixChanged = false

    for (let slot = 0; slot < this.capacity; slot++) {
      if (this.alive[slot] === 0) continue
      if (this.resting[slot] === 1) continue

      let px = this.px[slot]
      let py = this.py[slot]
      let pz = this.pz[slot]
      let vx = this.vx[slot]
      let vy = this.vy[slot]
      let vz = this.vz[slot]
      let qx = this.qx[slot]
      let qy = this.qy[slot]
      let qz = this.qz[slot]
      let qw = this.qw[slot]
      let spin = this.spin[slot]
      let isResting = false

      const prevY = py
      vy -= gravity * stepSeconds

      // Constant-axis spin: q ← dq(axis, spin · dt) ⊗ q.
      if (spin !== 0) {
        const half = spin * stepSeconds * 0.5
        const s = Math.sin(half)
        const c = Math.cos(half)
        const ax = this.axisX[slot] * s
        const ay = this.axisY[slot] * s
        const az = this.axisZ[slot] * s
        const nqx = c * qx + ax * qw + ay * qz - az * qy
        const nqy = c * qy - ax * qz + ay * qw + az * qx
        const nqz = c * qz + ax * qy - ay * qx + az * qw
        const nqw = c * qw - ax * qx - ay * qy - az * qz
        const invLen = 1 / Math.sqrt(nqx * nqx + nqy * nqy + nqz * nqz + nqw * nqw)
        qx = nqx * invLen
        qy = nqy * invLen
        qz = nqz * invLen
        qw = nqw * invLen
      }

      px += vx * stepSeconds
      py += vy * stepSeconds
      pz += vz * stepSeconds

      // Ground / road contact: road lookups ONLY when reaching a candidate contact plane, never
      // per airborne frame. Dropping past y = 1.5 (downward) is a possible road-top contact; y =
      // 0.5 is always a contact (road if the cell is on a road, otherwise open ground).
      if (vy <= 0) {
        let planeY = 0
        let contact = false
        if (py <= GROUND_REST_CENTER_Y) {
          contact = true
          planeY =
            roads !== null && roads.isRoadAt(px, pz) ? ROAD_REST_CENTER_Y : GROUND_REST_CENTER_Y
        } else if (py <= ROAD_REST_CENTER_Y && prevY > ROAD_REST_CENTER_Y) {
          if (roads !== null && roads.isRoadAt(px, pz)) {
            contact = true
            planeY = ROAD_REST_CENTER_Y
          }
        }

        if (contact && py <= planeY) {
          py = planeY
          const bounceVy = -vy * restitution
          if (bounceVy < REST_BOUNCE_SPEED) {
            // Settled: stop integrating this brick (rest flag) until the shared fade clears it.
            vy = 0
            vx = 0
            vz = 0
            spin = 0
            isResting = true
          } else {
            vy = bounceVy
            vx *= GROUND_FRICTION_PER_BOUNCE
            vz *= GROUND_FRICTION_PER_BOUNCE
            spin *= SPIN_DAMPING_PER_BOUNCE
          }
        }
      }

      this.px[slot] = px
      this.py[slot] = py
      this.pz[slot] = pz
      this.vx[slot] = vx
      this.vy[slot] = vy
      this.vz[slot] = vz
      this.qx[slot] = qx
      this.qy[slot] = qy
      this.qz[slot] = qz
      this.qw[slot] = qw
      this.spin[slot] = spin
      if (isResting) this.resting[slot] = 1

      this.writeMatrix(slot, px, py, pz, qx, qy, qz, qw)
      matrixChanged = true
    }

    if (matrixChanged) this.mesh.instanceMatrix.needsUpdate = true

    // Shared timeline from the LAST crash (§5.7): hold, then fade all live debris together.
    if (!this.fading) {
      this.holdElapsedMs += dtMs
      if (this.holdElapsedMs >= config.crashFadeDelayMs - EPSILON_MS) {
        this.fading = true
        this.fadeElapsedMs = 0
        this.material.transparent = true
        this.material.opacity = 1
        this.material.needsUpdate = true
      }
    } else {
      this.fadeElapsedMs += dtMs
      const durationMs = Math.max(config.fadeOutDurationMs, EPSILON_MS)
      if (this.fadeElapsedMs >= durationMs - EPSILON_MS) {
        // Fade complete: return every brick to the pool (settled becomes true).
        this.clear()
      } else {
        const opacity = 1 - this.fadeElapsedMs / durationMs
        this.material.opacity = opacity > 0 ? opacity : 0
      }
    }
  }

  /** Remove every live brick (hide its instance), reset the timeline, restore the material. */
  clear(): void {
    let removed = false
    for (let slot = 0; slot < this.capacity; slot++) {
      if (this.alive[slot] === 1) {
        this.alive[slot] = 0
        this.resting[slot] = 0
        this.mesh.setMatrixAt(slot, this.hidden)
        removed = true
      }
      this.freeSlots[slot] = this.capacity - 1 - slot
    }
    this.freeSlots.length = this.capacity
    if (removed) this.mesh.instanceMatrix.needsUpdate = true
    this.countValue = 0
    this.holdElapsedMs = 0
    this.fading = false
    this.fadeElapsedMs = 0
    this.material.opacity = 1
    if (this.material.transparent) {
      this.material.transparent = false
      this.material.needsUpdate = true
    }
  }

  /** Compose position + orientation into the instanced matrix of `slot` (preallocated scratch). */
  private writeMatrix(
    slot: number,
    x: number,
    y: number,
    z: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number,
  ): void {
    this.tmpPosition.set(x, y, z)
    this.tmpQuaternion.set(qx, qy, qz, qw)
    this.tmpMatrix.compose(this.tmpPosition, this.tmpQuaternion, this.tmpScale)
    this.mesh.setMatrixAt(slot, this.tmpMatrix)
  }
}
