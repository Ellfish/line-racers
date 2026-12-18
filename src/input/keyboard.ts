export interface KeyboardShortcuts {
  dispose(): void
}

/**
 * Keyboard shortcuts (PLAN.md §5.1, decision §12.14).
 *
 * Space — skip the draw-phase wait: whatever roads exist immediately advance to the car drop.
 * Only meaningful during DRAW with ≥1 road; the state machine ignores the request otherwise.
 * Desktop convenience — touch players keep using the idle timeout.
 */
export function createKeyboardShortcuts(onSkip: () => void): KeyboardShortcuts {
  function onKeyDown(event: KeyboardEvent): void {
    if (event.code !== 'Space' || event.repeat) return
    event.preventDefault()
    onSkip()
  }

  window.addEventListener('keydown', onKeyDown)
  return {
    dispose(): void {
      window.removeEventListener('keydown', onKeyDown)
    },
  }
}
