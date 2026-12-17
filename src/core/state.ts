import { config } from '../config'
import {
  StrokeBuilder,
  isStrokeLongEnough,
  type GroundPoint,
  type Stroke,
} from '../path/stroke'
import type { LineGlow } from '../world/lineGlow'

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

/**
 * Game state machine — M2 scope: the DRAW state only, plus an M2 placeholder for the end of a round
 * (PLAN.md §4, §5.1, §10 edge cases #1, #2, #7–#9, #11, #12). Later states (SPAWN / DRIVE / RESET)
 * are not built yet.
 *
 * DRAW rules:
 * - Up to config.maxLines valid completed strokes per round; a stroke shorter than
 *   config.strokeMinLengthUnits is discarded (doesn't count as a line, its ribbon fades out fast).
 * - Idle timer config.drawIdleTimeoutMs: armed ONLY when ≥1 stroke is complete and no stroke is
 *   active. A new stroke starting suspends/resets it; it re-arms on stroke end. Zero lines → no
 *   timer (waits indefinitely). Mid-stroke timeout is impossible (edge case #12).
 * - When maxLines is reached (immediately after that stroke ends) or the idle timer fires with ≥1
 *   line, onRoundShouldEnd() runs — for M2 that's a placeholder that fades all lines out over
 *   config.roadFadeDurationMs and resets to an empty DRAW state.
 * - Input while strokes are pending at maxLines, during the placeholder fade, or otherwise not in
 *   DRAW is ignored, so a 4th stroke attempt is silently dropped.
 */
export class GameState {
  private readonly glow: LineGlow
  private readonly callbacks: GameStateCallbacks
  /** Valid completed strokes of the current round, in draw order (max config.maxLines). */
  private readonly strokes: Stroke[] = []
  private active: ActiveStroke | null = null
  /** True while the M2 placeholder round-end fade is running. */
  private endingRound = false
  /** Milliseconds counted toward the idle timeout (only accumulates while ≥1 line & no active stroke). */
  private idleElapsedMs = 0
  private firstMoveNotified = false

  constructor(glow: LineGlow, callbacks: GameStateCallbacks = {}) {
    this.glow = glow
    this.callbacks = callbacks
  }

  /** Valid completed strokes of the current round (M3 turns these into voxel roads). */
  get completedStrokes(): readonly Stroke[] {
    return this.strokes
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
      this.glow.commitStroke(slot)
      this.strokes.push(stroke)
    }

    // Stroke ended: the idle timer re-arms from zero (update() runs it only when ≥1 line is pending).
    this.idleElapsedMs = 0

    // Reaching maxLines ends the round immediately after that stroke completes.
    if (this.strokes.length >= config.maxLines) {
      this.onRoundShouldEnd()
    }
  }

  /** Fixed-step update, driven from the loop in src/core/loop.ts. */
  update(stepSeconds: number): void {
    this.glow.update(stepSeconds)

    // No timer at 0 lines (waits indefinitely, edge case #11), no timer while the placeholder fade
    // runs, and the timer is suspended for the whole duration of an active stroke (edge case #12).
    if (this.endingRound || this.active !== null || this.strokes.length === 0) return

    this.idleElapsedMs += stepSeconds * 1000
    if (this.idleElapsedMs >= config.drawIdleTimeoutMs - TIMER_EPSILON_MS) {
      this.onRoundShouldEnd()
    }
  }

  /** Input is accepted only in DRAW, while no round-end fade is running and fewer than maxLines are pending. */
  private acceptsInput(): boolean {
    return !this.endingRound && this.strokes.length < config.maxLines
  }

  /**
   * End of a round. M2 PLACEHOLDER: fades all lines out over config.roadFadeDurationMs and resets
   * to an empty DRAW state. M4 replaces this with the transition to the cars-appear (SPAWN) step.
   */
  private onRoundShouldEnd(): void {
    if (this.endingRound) return
    this.endingRound = true
    this.idleElapsedMs = 0
    this.glow.fadeAll(config.roadFadeDurationMs, () => {
      this.resetRound()
    })
  }

  /** Clear the round and return to an empty DRAW state (no timer: waits for the first stroke). */
  private resetRound(): void {
    this.strokes.length = 0
    this.active = null
    this.idleElapsedMs = 0
    this.endingRound = false
  }
}
