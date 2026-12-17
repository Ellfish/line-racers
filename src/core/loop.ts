import { config } from '../config'

export interface LoopCallbacks {
  /** Advance the simulation by one fixed step of `stepSeconds` (1 / config.loop.simHz). */
  update(stepSeconds: number): void
  /** Draw the current state. Called once per animation frame while the tab is visible. */
  render(): void
}

/**
 * Fixed-timestep simulation (config.loop.simHz) with a render every requestAnimationFrame.
 *
 * - The frame delta is clamped to config.loop.maxFrameDeltaMs and catch-up is capped at
 *   config.loop.maxCatchUpSteps steps per frame; any backlog beyond that is dropped.
 * - Accumulation pauses while the tab is hidden (visibilitychange) and resumes with a fresh
 *   clock, so returning to the tab never fast-forwards the simulation.
 *
 * Returns a stop function that cancels the loop and removes its listeners.
 */
export function startLoop(callbacks: LoopCallbacks): () => void {
  const stepSeconds = 1 / config.loop.simHz
  const maxDeltaSeconds = config.loop.maxFrameDeltaMs / 1000
  const maxSteps = config.loop.maxCatchUpSteps

  let rafId = 0
  let lastTime = performance.now()
  let accumulator = 0

  function resetClock(now: number): void {
    lastTime = now
    accumulator = 0
  }

  function onVisibilityChange(): void {
    if (document.hidden) {
      accumulator = 0
    } else {
      resetClock(performance.now())
    }
  }

  function frame(now: number): void {
    rafId = requestAnimationFrame(frame)

    // Hidden tab: do not accumulate. (rAF is usually paused by the browser anyway.)
    if (document.hidden) {
      resetClock(now)
      return
    }

    const rawDeltaSeconds = (now - lastTime) / 1000
    const deltaSeconds = Math.min(Math.max(rawDeltaSeconds, 0), maxDeltaSeconds)
    lastTime = now
    accumulator += deltaSeconds

    let steps = 0
    while (accumulator >= stepSeconds && steps < maxSteps) {
      callbacks.update(stepSeconds)
      accumulator -= stepSeconds
      steps += 1
    }
    if (accumulator >= stepSeconds) {
      // Still behind after the catch-up cap: drop the backlog instead of spiralling.
      accumulator = 0
    }

    callbacks.render()
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  rafId = requestAnimationFrame(frame)

  return () => {
    cancelAnimationFrame(rafId)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}
