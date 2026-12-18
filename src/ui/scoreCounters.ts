import { config } from '../config'
import { on } from '../core/events'
import { PALETTE } from '../palette'

export interface ScoreCounters {
  dispose(): void
}

const HIDDEN: ScoreCounters = { dispose(): void {} }

/**
 * Session score counters (M9, PLAN.md §9, decision §12.7): "made it" (top-left) and "crashed"
 * (top-right) accumulate across round resets — cars that finished their road vs cars that
 * crashed (careened off a bend, collided with another car, or ran into debris). Small,
 * translucent, out of the drawing area (pointer-events: none); never cleared by round resets —
 * a page reload starts a fresh session. Subscribes to the existing 'carFinished' / 'carCrashed'
 * events (PLAN.md §5.7). Hidden entirely when config.showScoreCounters is false.
 */
export function createScoreCounters(): ScoreCounters {
  if (!config.showScoreCounters) return HIDDEN

  const made = document.createElement('div')
  made.id = 'score-made'
  made.style.color = PALETTE.white
  document.body.appendChild(made)

  const crashed = document.createElement('div')
  crashed.id = 'score-crashed'
  crashed.style.color = PALETTE.curbRed
  document.body.appendChild(crashed)

  let madeCount = 0
  let crashedCount = 0
  const render = (): void => {
    made.textContent = `made it ${madeCount}`
    crashed.textContent = `crashed ${crashedCount}`
  }
  render()

  const offFinished = on('carFinished', () => {
    madeCount += 1
    render()
  })
  const offCrashed = on('carCrashed', () => {
    crashedCount += 1
    render()
  })

  return {
    dispose(): void {
      offFinished()
      offCrashed()
      made.remove()
      crashed.remove()
    },
  }
}
