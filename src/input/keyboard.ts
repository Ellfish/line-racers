export interface KeyboardShortcutCallbacks {
  /** Space — skip the draw-phase wait: whatever roads exist immediately advance to the car drop
   *  (PLAN.md §5.1, decision §12.14). Only meaningful during DRAW with ≥1 road. */
  onSkip?(): void
  /** F1 — open/close the developer settings menu (PLAN.md §12.15). DEV builds wire this; the
   *  callback is simply absent in production. */
  onToggleDevMenu?(): void
}

export interface KeyboardShortcuts {
  dispose(): void
}

/**
 * Keyboard shortcuts (PLAN.md §5.1, decisions §12.14, §12.15).
 *
 * Both shortcuts call preventDefault: Space would otherwise scroll the page and F1 would open
 * the browser's help page. Key repeats are ignored.
 */
export function createKeyboardShortcuts(callbacks: KeyboardShortcutCallbacks): KeyboardShortcuts {
  function onKeyDown(event: KeyboardEvent): void {
    if (event.repeat) return
    if (event.code === 'Space') {
      event.preventDefault()
      callbacks.onSkip?.()
      return
    }
    if (event.code === 'F1') {
      event.preventDefault()
      callbacks.onToggleDevMenu?.()
    }
  }

  window.addEventListener('keydown', onKeyDown)
  return {
    dispose(): void {
      window.removeEventListener('keydown', onKeyDown)
    },
  }
}
