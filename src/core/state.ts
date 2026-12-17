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

/** Guards fixed-step floating-point drift so the timeout fires exactly on its nominal step. */
const TIMER_EPSILON_MS = 1e-6
/** Shared no-op callback for LineGlow fades (the state owns the round-end fade timing). */
const NOOP = (): void => {}

/**
 * Game state machine — M3 scope: the DRAW state plus the documented placeholder round end
 * (PLAN.md §4, §5.1, §5.3, §5.8, §10 edge cases #1, #2, #7–#9, #11–#13). Later states
 * (SPAWN / DRIVE / RESET) are not built yet.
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
 * - When maxLines is reached or the idle timer fires with ≥1 line, onRoundShouldEnd() runs — for
 *   M3 that's a placeholder that waits for in-flight road builds, fades glow ribbons + road bricks
 *   out over config.roadFadeDurationMs, then resets to an empty DRAW state.
 * - Input while at maxLines or during the round-end path (including while builds finish and
 *   during the fade) is ignored, so a 4th stroke attempt is silently dropped.
 */
export class GameState {
  private readonly glow: LineGlow
  private readonly roads: RoadBuilder
  private readonly callbacks: GameStateCallbacks
  /** Valid completed (conditioned) strokes of the current round, in draw order (max maxLines). */
  private readonly strokes: Stroke[] = []
  private active: ActiveStroke | null = null
  /** True from the moment the round end begins until the reset completes (blocks input). */
  private endingRound = false
  /** True once the end-of-round fade has started (after all road builds finished). */
  private endingFade = false
  /** Milliseconds counted toward the idle timeout (only accumulates while ≥1 line & no active stroke). */
  private idleElapsedMs = 0
  private firstMoveNotified = false

  constructor(glow: LineGlow, pool: VoxelPool, callbacks: GameStateCallbacks = {}) {
    this.glow = glow
    this.roads = new RoadBuilder(pool)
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

    // Reaching maxLines begins the round-end path, which waits for in-flight road builds first.
    if (this.strokes.length >= config.maxLines) {
      this.onRoundShouldEnd()
    }
  }

  /** Fixed-step update, driven from the loop in src/core/loop.ts. */
  update(stepSeconds: number): void {
    this.glow.update(stepSeconds)
    this.roads.update(stepSeconds)

    // Round-end path owns the state until it resets to an empty DRAW (input already blocked).
    if (this.endingRound) {
      this.onRoundShouldEnd()
      return
    }

    // Idle timer is suspended while drawing, at 0 lines (edge case #11), and while any road is
    // still paving its build animation (M3 — the idle timeout arms only once paving finishes).
    if (this.active !== null || this.strokes.length === 0 || !this.roads.allBuildsFinished) return

    // 3rd line: round end begins right after the last road's build animation finishes (#13).
    if (this.strokes.length >= config.maxLines) {
      this.onRoundShouldEnd()
      return
    }

    this.idleElapsedMs += stepSeconds * 1000
    if (this.idleElapsedMs >= config.drawIdleTimeoutMs - TIMER_EPSILON_MS) {
      this.onRoundShouldEnd()
    }
  }

  /** Input is accepted only in DRAW, while no round-end path is running and fewer than maxLines are pending. */
  private acceptsInput(): boolean {
    return !this.endingRound && this.strokes.length < config.maxLines
  }

  /**
   * ============================ ROUND END — M3 PLACEHOLDER ============================
   * M4 replaces this method with the transition to the cars-appear (SPAWN) step (PLAN.md §4,
   * §5.8). M3 behaviour, driven every fixed step once `endingRound` is set:
   *   1. First call initiates the round end (blocks input, zeroes the idle timer).
   *   2. Wait until every in-flight road build has finished paving (edge case #13).
   *   3. Fade glow ribbons + road bricks out over config.roadFadeDurationMs.
   *   4. When the fade completes, clear roads/pool and reset to an empty DRAW state.
   */
  private onRoundShouldEnd(): void {
    if (!this.endingRound) {
      this.endingRound = true
      this.idleElapsedMs = 0
      return
    }

    // 1) Wait for the last road's build animation to finish before fading anything.
    if (!this.roads.allBuildsFinished) return

    // 2) Fade glow ribbons and road bricks out together over the round fade duration.
    if (!this.endingFade) {
      this.endingFade = true
      this.glow.fadeAll(config.roadFadeDurationMs, NOOP)
      this.roads.startFade(config.roadFadeDurationMs)
      return
    }

    // 3) Fade finished: clear the voxel pool + road dedupe Map and return to empty DRAW.
    if (this.roads.fadeComplete) {
      this.resetRound()
    }
  }

  /** Clear the round and return to an empty DRAW state (no timer: waits for the first stroke). */
  private resetRound(): void {
    this.roads.clear()
    this.strokes.length = 0
    this.active = null
    this.idleElapsedMs = 0
    this.endingRound = false
    this.endingFade = false
  }
}
