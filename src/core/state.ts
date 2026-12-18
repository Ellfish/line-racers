import { CarController } from '../cars/carController'
import type { CarSpawner } from '../cars/spawn'
import { config } from '../config'
import { conditionStroke } from '../path/condition'
import {
  StrokeBuilder,
  isStrokeLongEnough,
  type GroundPoint,
  type Stroke,
} from '../path/stroke'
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
/** Shared no-op callback for LineGlow fades (the state owns the round-end fade timing). */
const NOOP = (): void => {}

/**
 * Round phases (PLAN.md §4, §5.8). M5 scope — DRAW → SPAWN → DRIVE → FADE → DRAW:
 *   DRAW  — draw up to config.maxLines valid strokes; each conditioned stroke becomes a road that
 *           paves in as voxel bricks (M3). Input accepted only in this state.
 *   SPAWN — starts once the last road build has finished: one car per road drops in, bounces and
 *           revs at the road's start (staggered, all within config.spawnStepTotalMs). Input blocked.
 *   DRIVE — M5: once all revs are finished, one CarController per car starts on the same fixed step
 *           and drives its own conditioned polyline (slot-car speed model, PLAN.md §5.5). Each car
 *           finishes straight off its road end, fading over config.endFadeDurationMs. Input blocked.
 *   FADE  — runs once EVERY car is resolved (edge case #19: the round waits for the last car):
 *           glow ribbons + road bricks + cars fade out together over config.roadFadeDurationMs,
 *           then everything is cleared and the state returns to an empty DRAW (drawing works again).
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

  constructor(
    glow: LineGlow,
    pool: VoxelPool,
    cars: CarSpawner,
    callbacks: GameStateCallbacks = {},
  ) {
    this.glow = glow
    this.roads = new RoadBuilder(pool)
    this.cars = cars
    this.callbacks = callbacks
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

    const dtMs = stepSeconds * 1000

    // Round-end trigger fired (input already blocked): SPAWN begins as soon as the last in-flight
    // road build has finished paving (edge case #13: cars appear right after the 3rd road).
    if (this.spawnPending) {
      if (this.roads.allBuildsFinished) {
        this.spawnPending = false
        this.phase = 'SPAWN'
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
        this.controllers.push(new CarController(spawned[i], i))
      }
      // Fall through: DRIVE advances the controllers on this same fixed step.
    }

    if (this.phase === 'DRIVE') {
      let allResolved = true
      for (let i = 0; i < this.controllers.length; i++) {
        const controller = this.controllers[i]
        controller.update(stepSeconds)
        if (!controller.resolved) allResolved = false
      }
      // Edge case #19: the round waits for the last car to finish (or crash, from M7) and fade.
      if (!allResolved) return
      // Every car resolved: round-end fade — glow + road bricks fade out together over
      // roadFadeDurationMs (finished cars already faded themselves off their road ends).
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

  /** Input is accepted only in DRAW, while no round-end path is running and fewer than maxLines are pending. */
  private acceptsInput(): boolean {
    return this.phase === 'DRAW' && !this.spawnPending && this.strokes.length < config.maxLines
  }

  /**
   * Spacebar: skip the draw-phase wait (decision §12.14). With ≥1 completed road, immediately
   * requests the round end — cars drop and race once in-flight paving finishes (≤ 700ms). Any
   * active stroke is ended first, exactly like lifting the pointer; with 0 roads nothing happens.
   */
  onSkipRequested(): void {
    if (this.phase !== 'DRAW' || this.spawnPending) return
    if (this.active !== null) this.onStrokeEnd()
    if (this.strokes.length === 0) return
    this.onRoundShouldEnd()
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
    this.roads.clear()
    this.cars.clear()
    this.strokes.length = 0
    this.active = null
    this.idleElapsedMs = 0
    this.spawnPending = false
    this.controllers.length = 0
    this.phase = 'DRAW'
  }
}
