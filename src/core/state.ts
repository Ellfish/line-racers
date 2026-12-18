import { CarController } from '../cars/carController'
import { crossSign, segmentDistanceSq } from '../cars/collision'
import { shuffleCarOrder } from '../cars/registry'
import type { BurnoutSmoke } from '../cars/burnout'
import type { CarSpawner } from '../cars/spawn'
import { config } from '../config'
import { conditionStroke } from '../path/condition'
import {
  StrokeBuilder,
  isStrokeLongEnough,
  type GroundPoint,
  type Stroke,
} from '../path/stroke'
import type { DebrisSystem } from '../physics/debris'
import type { VoxelPool } from '../render/voxelRenderer'
import type { LineGlow } from '../world/lineGlow'
import { RoadBuilder } from '../world/roadBuilder'

export interface GameStateCallbacks {
  /** Called once per page session, when the first stroke receives its first move point. */
  onFirstStrokeMove?(): void
}

interface ActiveStroke {
  builder: StrokeBuilder
  /** LineGlow slot handle for the live ribbon. */
  slot: number
}

/** Guards fixed-step floating-point drift so timers fire exactly on their nominal step. */
const TIMER_EPSILON_MS = 1e-6
/** Car body height in world units (ART.md §1: footprint 5 wide × 10 long, height 6). */
const CAR_HEIGHT_UNITS = 6
/** Shared no-op callback for LineGlow fades (the state owns the round-end fade timing). */
const NOOP = (): void => {}

/**
 * Round phases (PLAN.md §4, §5.8). M5 scope — DRAW → SPAWN → DRIVE → FADE → DRAW:
 *   DRAW  — draw up to config.maxLines valid strokes; each conditioned stroke becomes a road that
 *           paves in as voxel bricks (M3). Input accepted only in this state.
 *   SPAWN — starts once the last road build has finished: one car per road drops in, bounces and
 *           revs at the road's start (staggered, all within config.spawnStepTotalMs). Input blocked.
 *   DRIVE — M5: once all revs are finished, one CarController per car starts on the same fixed step
 *           and drives its own conditioned polyline (slot-car speed model, PLAN.md §5.5). M6: each
 *           fixed step sweeps every DRIVING car's prev → cur segment and crashes any pair whose
 *           segment-to-segment distance is below config.collisionDistanceUnits (§5.6). Each car
 *           finishes straight off its road end, or explodes into debris on a crash (M7, §5.7).
 *           Input blocked.
 *   FADE  — runs once EVERY car is resolved (edge case #19: the round waits for the last car),
 *           and after any crash round also once the shared debris timeline has fully settled
 *           (hold + fade + pool clear, M7). Glow ribbons + road bricks + cars fade out together
 *           over config.roadFadeDurationMs, then everything is cleared and the state returns to
 *           an empty DRAW (drawing works again).
 */
type RoundPhase = 'DRAW' | 'SPAWN' | 'DRIVE' | 'FADE'

/**
 * Game state machine (PLAN.md §4, §5.1, §5.3, §5.4, §5.5, §5.8, §10 edge cases #1, #2, #7–#9,
 * #11–#13, #19, #20).
 *
 * DRAW rules:
 * - Up to config.maxLines valid completed strokes per round; a stroke shorter than
 *   config.strokeMinLengthUnits is discarded (doesn't count as a line, its ribbon fades out fast).
 * - Each valid stroke is conditioned (src/path/condition.ts) into its road polyline and paves in
 *   as voxel road bricks (src/world/roadBuilder.ts). Its glow ribbon fades out over the same
 *   paving window (handoff from line to road).
 * - Input stays allowed while earlier roads are still paving (up to maxLines).
 * - Idle timer config.drawIdleTimeoutMs: armed ONLY when ≥1 stroke is complete, no stroke is
 *   active, AND every road has finished paving. A new stroke suspends/resets it; it re-arms on
 *   stroke end (the roads must finish first). Zero lines → no timer (waits indefinitely).
 * - When maxLines is reached or the idle timer fires with ≥1 line, onRoundShouldEnd() fires —
 *   the real DRAW → SPAWN trigger. Input is ignored from that moment on (including while road
 *   builds finish, during SPAWN, DRIVE and FADE), so a 4th stroke attempt is silently dropped.
 * - Spacebar skips the draw wait (§12.14): with ≥1 road it requests the round end immediately;
 *   in other phases it does nothing.
 */
export class GameState {
  private readonly glow: LineGlow
  private readonly roads: RoadBuilder
  private readonly cars: CarSpawner
  private readonly debris: DebrisSystem
  /** Shared burnout smoke pool (§12.13): advanced/cleared alongside the other pools. */
  private readonly burnoutSmoke: BurnoutSmoke
  private readonly callbacks: GameStateCallbacks
  /** Valid completed (conditioned) strokes of the current round, in draw order (max maxLines). */
  private readonly strokes: Stroke[] = []
  private active: ActiveStroke | null = null
  private phase: RoundPhase = 'DRAW'
  /** True from the round-end trigger until SPAWN begins (waits for in-flight road builds). */
  private spawnPending = false
  /** One driving controller per spawned car, created together on entering DRIVE (M5). */
  private readonly controllers: CarController[] = []
  /** Milliseconds counted toward the idle timeout (only accumulates while ≥1 line & no active stroke). */
  private idleElapsedMs = 0
  private firstMoveNotified = false

  // M6 collision detection scratch, sized config.maxLines in the constructor — zero allocations
  // per fixed step (PLAN.md §5.6: ≤3 cars ⇒ ≤3 pairs).
  private readonly segPrevX: Float64Array
  private readonly segPrevZ: Float64Array
  private readonly segCurX: Float64Array
  private readonly segCurZ: Float64Array
  /** Was the car in motion (driving or coasting-finished) when the step began? (M6/§12.23.) */
  private readonly segMovingBefore: Uint8Array
  private readonly segActive: Uint8Array
  private readonly pairA: Int32Array
  private readonly pairB: Int32Array
  private readonly pairSideA: Int8Array
  private readonly pairSideB: Int8Array

  constructor(
    glow: LineGlow,
    pool: VoxelPool,
    cars: CarSpawner,
    debris: DebrisSystem,
    burnoutSmoke: BurnoutSmoke,
    callbacks: GameStateCallbacks = {},
  ) {
    this.glow = glow
    this.roads = new RoadBuilder(pool)
    this.cars = cars
    this.debris = debris
    this.burnoutSmoke = burnoutSmoke
    // M7: debris consults the round's road map only at ground-contact moments (road rest plane).
    this.debris.setRoads(this.roads)
    this.callbacks = callbacks
    const capacity = Math.max(1, config.maxLines)
    this.segPrevX = new Float64Array(capacity)
    this.segPrevZ = new Float64Array(capacity)
    this.segCurX = new Float64Array(capacity)
    this.segCurZ = new Float64Array(capacity)
    this.segMovingBefore = new Uint8Array(capacity)
    this.segActive = new Uint8Array(capacity)
    this.pairA = new Int32Array(capacity * capacity)
    this.pairB = new Int32Array(capacity * capacity)
    this.pairSideA = new Int8Array(capacity * capacity)
    this.pairSideB = new Int8Array(capacity * capacity)
  }

  /** Valid completed (conditioned) strokes of the current round, in draw order. */
  get completedStrokes(): readonly Stroke[] {
    return this.strokes
  }

  /** Number of roads currently in the round (M4 spawns one car per road). */
  get roadCount(): number {
    return this.roads.roadCount
  }

  /** Primary pointer went down: begin a new stroke if DRAW is accepting input. */
  onStrokeStart(point: GroundPoint): void {
    if (!this.acceptsInput() || this.active !== null) return
    const slot = this.glow.beginStroke()
    if (slot === null) return
    // A new stroke starting suspends/resets the idle timer (edge case #12: it can't fire mid-stroke).
    this.idleElapsedMs = 0
    const builder = new StrokeBuilder()
    builder.addPoint(point.x, point.z)
    this.active = { builder, slot }
    this.glow.syncStroke(slot, builder.points, builder.sampleCount)
  }

  /** Primary pointer moved past the min-move filter: extend the active stroke polyline + ribbon. */
  onStrokeMove(point: GroundPoint): void {
    if (!this.acceptsInput() || this.active === null) return
    if (!this.firstMoveNotified) {
      this.firstMoveNotified = true
      this.callbacks.onFirstStrokeMove?.()
    }
    const { builder, slot } = this.active
    builder.addPoint(point.x, point.z)
    this.glow.syncStroke(slot, builder.points, builder.sampleCount)
  }

  /** Stroke ended (pointerup / pointercancel / pointer left the window): validate and finalize. */
  onStrokeEnd(): void {
    if (!this.acceptsInput() || this.active === null) return
    const { builder, slot } = this.active
    this.active = null
    const stroke = builder.finish()
    this.glow.syncStroke(slot, stroke.points, stroke.pointCount)

    if (!isStrokeLongEnough(stroke.lengthUnits)) {
      // Tap / too-short stroke (edge case #1): discarded, doesn't count as a line; ribbon fades fast.
      this.glow.discardStroke(slot)
    } else {
      // Handoff from line to road (M3): the glow ribbon fades out over the paving window while the
      // conditioned polyline paves in as voxel road bricks.
      this.glow.fadeAll(config.roadBuildAnimMaxMs, NOOP)
      const conditioned = conditionStroke(stroke)
      this.roads.addRoad(conditioned)
      this.strokes.push(conditioned)
    }

    // Stroke ended: the idle timer re-arms from zero once every road build has finished.
    this.idleElapsedMs = 0

    // Reaching maxLines triggers the round end, which waits for in-flight road builds first.
    if (this.strokes.length >= config.maxLines) {
      this.onRoundShouldEnd()
    }
  }

  /** Fixed-step update, driven from the loop in src/core/loop.ts. */
  update(stepSeconds: number): void {
    this.glow.update(stepSeconds)
    this.roads.update(stepSeconds)
    this.cars.update(stepSeconds)
    this.debris.update(stepSeconds)
    // Launch burnout smoke (§12.13): puffs keep rising/fading even after their car resolved.
    this.burnoutSmoke.update(stepSeconds)

    const dtMs = stepSeconds * 1000

    // Round-end trigger fired (input already blocked): SPAWN begins as soon as the last in-flight
    // road build has finished paving (edge case #13: cars appear right after the 3rd road).
    if (this.spawnPending) {
      if (this.roads.allBuildsFinished) {
        this.spawnPending = false
        this.phase = 'SPAWN'
        // §12.21: reshuffle the car deal every round — the blue car isn't always first.
        shuffleCarOrder()
        this.cars.spawn(this.strokes)
      }
      return
    }

    if (this.phase === 'DRAW') {
      // Idle timer is suspended while drawing, at 0 lines (edge case #11), and while any road is
      // still paving its build animation (M3 — the idle timeout arms only once paving finishes).
      if (this.active !== null || this.strokes.length === 0 || !this.roads.allBuildsFinished) return

      // 3rd line: round end begins right after the last road's build animation finishes (#13).
      if (this.strokes.length >= config.maxLines) {
        this.onRoundShouldEnd()
        return
      }

      this.idleElapsedMs += dtMs
      if (this.idleElapsedMs >= config.drawIdleTimeoutMs - TIMER_EPSILON_MS) {
        this.onRoundShouldEnd()
      }
      return
    }

    if (this.phase === 'SPAWN') {
      // SPAWN ends when every car has dropped, bounced, revved and settled (within spawnStepTotalMs).
      if (!this.cars.allRevsFinished) return
      // M5 DRIVE: one controller per car (each with its own holder/mesh/material + conditioned
      // stroke). All are created here and take their first fixed step together below, so every
      // car starts driving on the same tick ("starting at the same time", PLAN.md §4).
      this.phase = 'DRIVE'
      this.controllers.length = 0
      const spawned = this.cars.spawnedCars
      for (let i = 0; i < spawned.length; i++) {
        this.controllers.push(new CarController(spawned[i], i, this.debris, this.roads, this.burnoutSmoke))
      }
      // Fall through: DRIVE advances the controllers on this same fixed step.
    }

    if (this.phase === 'DRIVE') {
      const controllers = this.controllers
      const count = controllers.length
      // M6/§12.23: snapshot every controller's position BEFORE advancing; the post-step positions
      // close each car's swept segment for this fixed step (PLAN.md §5.6). Cars still in MOTION
      // (driving, or finished and coasting past the end, §12.23) can participate; anything else
      // is flagged out before it moves (edge #18).
      for (let i = 0; i < count; i++) {
        const controller = controllers[i]
        this.segPrevX[i] = controller.positionX
        this.segPrevZ[i] = controller.positionZ
        this.segMovingBefore[i] = controller.isMoving ? 1 : 0
      }
      let allResolved = true
      for (let i = 0; i < count; i++) {
        const controller = controllers[i]
        controller.update(stepSeconds)
        if (!controller.resolved) allResolved = false
      }
      // M6: swept segment-to-segment pair check; colliding pairs explode (both cars).
      this.resolveCollisions(count)
      // §12.17/§12.23: a car in motion that reached live debris explodes too (cascading pile-ups).
      this.resolveDebrisHits(count)
      // Edge case #19: the round waits for the last car to finish (or crash). M7: if any crash
      // happened this round, the debris timeline (hold from the last crash + fade + pool clear)
      // must be fully settled before the round-end FADE begins. No crashes → settled is already
      // true and the round flows exactly as before.
      if (!allResolved || !this.debris.settled) return
      // Every car resolved and debris settled: round-end fade — glow + road bricks fade out
      // together over roadFadeDurationMs (finished cars already faded themselves off their ends).
      this.phase = 'FADE'
      this.glow.fadeAll(config.roadFadeDurationMs, NOOP)
      this.roads.startFade(config.roadFadeDurationMs)
      this.cars.startFade(config.roadFadeDurationMs)
      return
    }

    // FADE: once every fade has finished, clear roads/cars/strokes and return to an empty DRAW.
    if (this.roads.fadeComplete && this.cars.fadeComplete) {
      this.resetRound()
    }
  }

  /**
   * Car-vs-car collision detection for the current fixed step (M6, PLAN.md §5.6, §10 #15, #16,
   * #18). Each active car carries its swept segment prev → cur for this step; any pair whose
   * segment-to-segment distance is below config.collisionDistanceUnits crashes both cars.
   *   - Time-aware by construction: cars crossing the same point on different steps never share
   *     a step's segments, so near misses pass cleanly (edge #15).
   *   - A car that was not DRIVING before the step, or careened/finished/resolved during it, is
   *     inactive — parked/dropping/faded cars never collide (edge #18, no double-trigger).
   *   - All pairs are evaluated before any crash is applied, so a 3-car meeting crashes all three
   *     (edge #16); at apply time a car already crashed by an earlier pair is skipped.
   * Scalar math only, using the preallocated scratch arrays — zero per-step allocations.
   */
  private resolveCollisions(count: number): void {
    const controllers = this.controllers
    for (let i = 0; i < count; i++) {
      const controller = controllers[i]
      if (this.segMovingBefore[i] === 1 && controller.isMoving) {
        this.segCurX[i] = controller.positionX
        this.segCurZ[i] = controller.positionZ
        this.segActive[i] = 1
      } else {
        this.segActive[i] = 0
      }
    }

    const thresholdSq = config.collisionDistanceUnits * config.collisionDistanceUnits
    let pairCount = 0
    for (let i = 0; i < count - 1; i++) {
      if (this.segActive[i] === 0) continue
      for (let j = i + 1; j < count; j++) {
        if (this.segActive[j] === 0) continue
        const d2 = segmentDistanceSq(
          this.segPrevX[i],
          this.segPrevZ[i],
          this.segCurX[i],
          this.segCurZ[i],
          this.segPrevX[j],
          this.segPrevZ[j],
          this.segCurX[j],
          this.segCurZ[j],
        )
        if (d2 >= thresholdSq) continue

        // Partner side per car: sign of cross(this step direction, this centre → partner centre),
        // taken at the swept-segment midpoints (doubled offsets — sign unchanged).
        const dirIx = this.segCurX[i] - this.segPrevX[i]
        const dirIz = this.segCurZ[i] - this.segPrevZ[i]
        const dirJx = this.segCurX[j] - this.segPrevX[j]
        const dirJz = this.segCurZ[j] - this.segPrevZ[j]
        const relX =
          this.segCurX[j] + this.segPrevX[j] - (this.segCurX[i] + this.segPrevX[i])
        const relZ =
          this.segCurZ[j] + this.segPrevZ[j] - (this.segCurZ[i] + this.segPrevZ[i])
        let sideI = crossSign(dirIx, dirIz, relX, relZ)
        let sideJ = crossSign(dirJx, dirJz, -relX, -relZ)
        // Collinear / dead-ahead partner: spin them apart instead of both the same way.
        if (sideI === 0 && sideJ === 0) {
          sideI = 1
          sideJ = -1
        } else if (sideI === 0) {
          sideI = -sideJ
        } else if (sideJ === 0) {
          sideJ = -sideI
        }

        this.pairA[pairCount] = i
        this.pairB[pairCount] = j
        this.pairSideA[pairCount] = sideI
        this.pairSideB[pairCount] = sideJ
        pairCount++
      }
    }

    for (let p = 0; p < pairCount; p++) {
      const a = this.pairA[p]
      const b = this.pairB[p]
      const ci = controllers[a]
      const cj = controllers[b]
      // M7: radial debris burst origin = contact midpoint between the two cars at the crash step.
      const crashX = (this.segCurX[a] + this.segCurX[b]) * 0.5
      const crashZ = (this.segCurZ[a] + this.segCurZ[b]) * 0.5
      if (ci.isMoving) ci.crashFromCollision(this.pairSideA[p], crashX, crashZ)
      if (cj.isMoving) cj.crashFromCollision(this.pairSideB[p], crashX, crashZ)
    }
  }

  /**
   * Car-into-debris detection (§12.17/§12.23, edge #30): every car IN MOTION (driving, or
   * finished and coasting past the end) is tested against live debris
   * bricks — a car that comes within config.debrisCollisionDistanceUnits of a live brick whose
   * vertical span overlaps the car explodes at that brick (the radial burst emanates from it,
   * and the car's own bricks join the pile). Cars that already crashed this step are skipped;
   * cars that exploded earlier in the round are Resolved and never checked (edge #18).
   */
  private resolveDebrisHits(count: number): void {
    if (this.debris.count === 0) return
    const radiusSq = config.debrisCollisionDistanceUnits * config.debrisCollisionDistanceUnits
    for (let i = 0; i < count; i++) {
      const controller = this.controllers[i]
      if (!controller.isMoving) continue
      const bottomY = controller.positionY
      const slot = this.debris.hitWithin(
        controller.positionX,
        controller.positionZ,
        radiusSq,
        bottomY,
        bottomY + CAR_HEIGHT_UNITS,
      )
      if (slot >= 0) {
        controller.crashIntoDebris(this.debris.liveBrickX(slot), this.debris.liveBrickZ(slot))
      }
    }
  }

  /** Input is accepted only in DRAW, while no round-end path is running and fewer than maxLines are pending. */
  private acceptsInput(): boolean {
    return this.phase === 'DRAW' && !this.spawnPending && this.strokes.length < config.maxLines
  }

  /**
   * Spacebar (decision §12.14, edge case #28): skip waits.
   * - `DRAW`: skip the draw-phase wait (≥1 road → immediate round end; an active stroke ends
   *   first, like lifting the pointer; 0 roads → nothing).
   * - `DRIVE` where EVERY controller is resolved (cars all crashed/completed — debris may still
   *   be holding/tumbling or the road fade still pending): reset the round immediately — the
   *   ~3.3s debris hold + fade wait is skipped.
   * - `FADE` (roads/glow mid-fade): reset immediately. Mid-fade glow ribbons simply finish their
   *   own ≤300ms per-slot fade in the background afterwards (harmless — LineGlow owns those
   *   fades); roads/cars/debris are cleared outright by resetRound().
   * - `SPAWN` and mid-race `DRIVE` (cars still driving): no-op, exactly as before.
   */
  onSkipRequested(): void {
    if (this.phase === 'DRIVE' && this.allControllersResolved()) {
      this.resetRound()
      return
    }
    if (this.phase === 'FADE') {
      this.resetRound()
      return
    }
    if (this.phase !== 'DRAW' || this.spawnPending) return
    if (this.active !== null) this.onStrokeEnd()
    if (this.strokes.length === 0) return
    this.onRoundShouldEnd()
  }

  /** True when zero controllers remain unresolved (cars crashed or completed). */
  private allControllersResolved(): boolean {
    for (let i = 0; i < this.controllers.length; i++) {
      if (!this.controllers[i].resolved) return false
    }
    return true
  }

  /**
   * DRAW → SPAWN trigger (3rd line completed, or idle timeout with ≥1 line). Blocks input
   * immediately, zeroes the idle timer, and requests the SPAWN step. update() enters SPAWN as soon
   * as every in-flight road build has finished paving (edge case #13).
   */
  private onRoundShouldEnd(): void {
    if (this.phase !== 'DRAW' || this.spawnPending) return
    this.spawnPending = true
    this.idleElapsedMs = 0
  }

  /** Clear the round and return to an empty DRAW state (no timer: waits for the first stroke). */
  private resetRound(): void {
    this.debris.clear()
    this.roads.clear()
    this.cars.clear()
    this.burnoutSmoke.clear()
    this.strokes.length = 0
    this.active = null
    this.idleElapsedMs = 0
    this.spawnPending = false
    this.controllers.length = 0
    this.phase = 'DRAW'
  }
}
