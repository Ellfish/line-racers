import { config } from '../config'
import { PALETTE } from '../palette'

/** Flags exposed in the developer settings menu — simple booleans only (PLAN.md §12.15/§12.19). */
const TOGGLES: ReadonlyArray<{
  key: 'careenEnabled' | 'brakeForCorners' | 'centreDashEnabled'
  label: string
}> = [
  { key: 'careenEnabled', label: 'careen (fly off corners)' },
  { key: 'brakeForCorners', label: 'corner braking' },
  { key: 'centreDashEnabled', label: 'centre dashes' },
]

export interface DevMenu {
  /** Show if hidden, hide if shown. */
  toggle(): void
  dispose(): void
}

/** Runtime flag access: the menu writes straight into the config object (§12.15 — runtime-only,
 *  values reset to the file defaults on the next page reload). */
type RuntimeFlags = Record<string, boolean>

/**
 * Minimal developer settings menu (PLAN.md §12.15/§12.24) — available in ALL builds (the user's
 * tuning panel, ~2 KB; only the FPS overlay remains dev-only).
 *
 * A tiny panel of true/false toggles plus a close button, opened via F1 (keyboard) or — on touch —
 * a two-finger triple tap or a one-finger long-press (~600ms; src/input/touchGesture.ts). It will
 * only ever hold simple
 * toggles — no text or numeric fields. A full-screen backdrop blocks game input while open;
 * clicking the backdrop closes. Styling is inline (palette colours) so no dead CSS ships.
 */
export function createDevMenu(): DevMenu {
  const backdrop = document.createElement('div')
  backdrop.id = 'dev-menu-backdrop'
  Object.assign(backdrop.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '5',
    display: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(0, 0, 0, 0.6)',
  })

  const panel = document.createElement('div')
  panel.id = 'dev-menu'
  Object.assign(panel.style, {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '12px 14px',
    minWidth: '260px',
    background: PALETTE.groundB,
    border: `1px solid ${PALETTE.chrome}`,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: '13px',
  })
  backdrop.appendChild(panel)

  const title = document.createElement('div')
  title.textContent = 'dev settings'
  Object.assign(title.style, { color: PALETTE.chrome, marginBottom: '4px' })
  panel.appendChild(title)

  const buttons: HTMLButtonElement[] = []
  for (const toggle of TOGGLES) {
    const button = document.createElement('button')
    Object.assign(button.style, {
      background: 'transparent',
      border: 'none',
      color: PALETTE.white,
      font: 'inherit',
      textAlign: 'left',
      cursor: 'pointer',
      padding: '2px 0',
    })
    button.addEventListener('click', () => {
      writeFlag(toggle.key, !readFlag(toggle.key))
      refresh()
    })
    buttons.push(button)
    panel.appendChild(button)
  }

  const close = document.createElement('button')
  close.textContent = 'close'
  Object.assign(close.style, {
    background: 'transparent',
    border: 'none',
    color: PALETTE.chrome,
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    padding: '2px 0',
    marginTop: '4px',
  })
  close.addEventListener('click', hide)
  panel.appendChild(close)

  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) hide()
  })
  document.body.appendChild(backdrop)

  function readFlag(key: string): boolean {
    return (config as unknown as RuntimeFlags)[key]
  }
  function writeFlag(key: string, value: boolean): void {
    ;(config as unknown as RuntimeFlags)[key] = value
  }
  function refresh(): void {
    for (let i = 0; i < TOGGLES.length; i++) {
      const value = readFlag(TOGGLES[i].key)
      buttons[i].textContent = `${TOGGLES[i].label}: ${value ? 'ON' : 'OFF'}`
    }
  }
  function show(): void {
    refresh()
    backdrop.style.display = 'flex'
  }
  function hide(): void {
    backdrop.style.display = 'none'
  }

  return {
    toggle(): void {
      if (backdrop.style.display === 'flex') hide()
      else show()
    },
    dispose(): void {
      backdrop.remove()
    },
  }
}
