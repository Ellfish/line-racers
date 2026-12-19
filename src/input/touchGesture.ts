export interface TouchGestureInput {
  dispose(): void
}

/** Two-finger tap window: all pointers must release within this many ms of the pair forming. */
const PAIR_HOLD_MS = 300
/** Two-finger triple-tap window: taps older than this many ms no longer count. */
const TAP_GAP_MS = 900
/** Long-press hold duration before the menu opens (one finger, no movement). */
const LONG_PRESS_MS = 600
/** Long-press cancel threshold: total movement (px) beyond which the hold counts as a drag. */
const LONG_PRESS_MAX_MOVE_PX = 15
/** Squared long-press cancel threshold (avoid a hypot per pointermove). */
const LONG_PRESS_MAX_MOVE_SQ = LONG_PRESS_MAX_MOVE_PX * LONG_PRESS_MAX_MOVE_PX
/** How long the opening gesture's own click is swallowed after a menu trigger (ms). */
const CLICK_SWALLOW_MS = 500

/**
 * Touch entry points for the developer settings menu (PLAN.md §12.15):
 *
 * 1. TWO-FINGER TRIPLE TAP — counts short down-up cycles in which two pointers were held
 *    simultaneously; three cycles within TAP_GAP_MS trigger the callback, then the count resets.
 *    Works on Chromium-based browsers; listeners are on the window in the CAPTURE phase so they
 *    observe every pointer regardless of the drawing capture — the tiny strokes such taps create
 *    are harmlessly discarded by the state machine as too-short strokes. Mouse clicks can never
 *    trigger it (a single pointer never forms a pair).
 * 2. ONE-FINGER LONG-Press FALLBACK — holding a single pointer still for ~600 ms also opens the
 *    menu. Added after a Pixel 8 field test: Firefox for Android's multi-touch pointer events are
 *    unreliable and the pair never forms. Cancelled by movement beyond ~15 px (that's a stroke, a
 *    drag), by a second pointer joining (defer to the triple tap), an early release, or window
 *    blur. Fires the same callback; phase-independent (the menu is a dev overlay). A long-press
 *    during DRAW begins a held-dot stroke — harmless: it ends on release and is discarded as
 *    too-short.
 */
export function createTwoFingerTripleTap(onTrigger: () => void): TouchGestureInput {
  const active = new Set<number>()
  /** Timestamp of the moment the 2nd pointer landed to form a pair (0 = no valid pair cycle). */
  let pairStartedAt = 0
  let taps = 0
  let lastTapAt = 0

  // Long-press fallback state (one press at a time; 0/-1 = idle).
  let pressTimerId: number | null = null
  let pressId = -1
  let pressX = 0
  let pressY = 0

  function cancelLongPress(): void {
    if (pressTimerId !== null) {
      clearTimeout(pressTimerId)
      pressTimerId = null
    }
    pressId = -1
  }

  /**
   * Swallow the opening gesture's own (synthetic) click for a short window: press-hold-release
   * and multi-finger taps generate a click on release, which would land on the just-opened
   * backdrop and immediately dismiss the menu it just opened. The listener self-expires after
   * CLICK_SWALLOW_MS so it can never eat a later legitimate click.
   */
  function swallowNextClick(): void {
    const swallow = (event: Event): void => {
      event.preventDefault()
      event.stopPropagation()
      cleanup()
    }
    const cleanup = (): void => {
      window.removeEventListener('click', swallow, true)
      clearTimeout(expire)
    }
    const expire = setTimeout(cleanup, CLICK_SWALLOW_MS)
    window.addEventListener('click', swallow, true)
  }

  /** Fire the menu trigger, guarded against the opening gesture's own click. */
  function fire(): void {
    swallowNextClick()
    onTrigger()
  }

  function onPointerDown(event: PointerEvent): void {
    active.add(event.pointerId)
    if (active.size === 2) {
      pairStartedAt = performance.now()
      // A second finger joined: this is the triple-tap's business, not a long-press.
      cancelLongPress()
    } else {
      // First finger, or a third finger joining: this cycle is not the gesture.
      pairStartedAt = 0
    }
    // One-finger long-press arm: only while this is the sole pointer and it is primary.
    if (active.size === 1 && event.isPrimary) {
      pressId = event.pointerId
      pressX = event.clientX
      pressY = event.clientY
      pressTimerId = window.setTimeout(() => {
        pressTimerId = null
        fire()
      }, LONG_PRESS_MS)
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (pressTimerId === null || event.pointerId !== pressId) return
    const dx = event.clientX - pressX
    const dy = event.clientY - pressY
    if (dx * dx + dy * dy > LONG_PRESS_MAX_MOVE_SQ) cancelLongPress()
  }

  function onPointerRelease(event: PointerEvent): void {
    if (event.pointerId === pressId) cancelLongPress()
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
      fire()
    }
  }

  function onBlur(): void {
    cancelLongPress()
  }

  window.addEventListener('pointerdown', onPointerDown, true)
  window.addEventListener('pointermove', onPointerMove, true)
  window.addEventListener('pointerup', onPointerRelease, true)
  window.addEventListener('pointercancel', onPointerRelease, true)
  window.addEventListener('blur', onBlur)

  return {
    dispose(): void {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointermove', onPointerMove, true)
      window.removeEventListener('pointerup', onPointerRelease, true)
      window.removeEventListener('pointercancel', onPointerRelease, true)
      window.removeEventListener('blur', onBlur)
      cancelLongPress()
    },
  }
}
