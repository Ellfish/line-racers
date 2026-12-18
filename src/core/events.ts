/**
 * Tiny pub/sub for gameplay events (PLAN.md §3) — the hooks the future M9 counters subscribe to.
 * 'carCrashed' fires from the M5 careen-off placeholder (§12.12); M7's debris crash reuses it.
 */
export type GameEvent = 'carFinished' | 'carCrashed'

type Listener = () => void

const listeners = new Map<GameEvent, Set<Listener>>()

/** Subscribe to a gameplay event; returns an unsubscribe function. */
export function on(event: GameEvent, listener: Listener): () => void {
  let set = listeners.get(event)
  if (!set) {
    set = new Set()
    listeners.set(event, set)
  }
  set.add(listener)
  return () => {
    set.delete(listener)
  }
}

/** Notify every subscriber of `event` (listeners must not unsubscribe mid-emit). */
export function emit(event: GameEvent): void {
  const set = listeners.get(event)
  if (!set) return
  for (const listener of set) listener()
}
