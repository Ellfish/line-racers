export interface TouchGestureInput {
  dispose(): void
}

/** Two-finger tap window: all pointers must release within this many ms of the pair forming. */
const PAIR_HOLD_MS = 300
/** Two-finger triple-tap window: taps older than this many ms no longer count. */
const TAP_GAP_MS = 900

/**
 * Two-finger triple tap — touch entry point for the developer settings menu (PLAN.md §12.15).
 *
 * Counts short down-up cycles in which two pointers were held simultaneously; three cycles
 * within TAP_GAP_MS trigger the callback, then the count resets. Listeners are on the window in
 * the CAPTURE phase so they observe every pointer regardless of the drawing capture — the tiny
 * strokes such taps create are harmlessly discarded by the state machine as too-short strokes.
 * Mouse clicks can never trigger it (a single pointer never forms a pair). If this proves
 * unreliable on a given device, a long-press detector is the drop-in alternative.
 */
export function createTwoFingerTripleTap(onTrigger: () => void): TouchGestureInput {
  const active = new Set<number>()
  /** Timestamp of the moment the 2nd pointer landed to form a pair (0 = no valid pair cycle). */
  let pairStartedAt = 0
  let taps = 0
  let lastTapAt = 0

  function onPointerDown(event: PointerEvent): void {
    active.add(event.pointerId)
    if (active.size === 2) {
      pairStartedAt = performance.now()
    } else {
      // First finger, or a third finger joining: this cycle is not the gesture.
      pairStartedAt = 0
    }
  }

  function onPointerRelease(event: PointerEvent): void {
    active.delete(event.pointerId)
    if (active.size > 0 || pairStartedAt === 0) return
    // All pointers released and a pair had formed: evaluate the cycle.
    const now = performance.now()
    const pairStarted = pairStartedAt
    pairStartedAt = 0
    if (now - pairStarted > PAIR_HOLD_MS) return // held too long: not a tap
    if (taps === 0 || now - lastTapAt > TAP_GAP_MS) taps = 1
    else taps += 1
    lastTapAt = now
    if (taps >= 3) {
      taps = 0
      onTrigger()
    }
  }

  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('pointerup', onPointerRelease, true)
  window.addEventListener('pointercancel', onPointerRelease, true)

  return {
    dispose(): void {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointerup', onPointerRelease, true)
      window.removeEventListener('pointercancel', onPointerRelease, true)
    },
  }
}
