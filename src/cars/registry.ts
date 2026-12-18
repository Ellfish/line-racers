import type { CarModel } from './model'
import { STOCK_CAR } from './models/stock-car'
import { FORMULA_ONE } from './models/formula-one'
import { RALLY_CAR } from './models/rally-car'

/**
 * Car-type registry (PLAN.md §5.4, ART.md §9): adding a future car type = adding a data file and
 * registering it here, with zero engine changes.
 */
export const CAR_REGISTRY: Record<string, CarModel> = {
  'stock-car': STOCK_CAR,
  'formula-one': FORMULA_ONE,
  'rally-car': RALLY_CAR,
}

/** Car ids eligible for the appear step (ART.md §8; dealt per road from a per-round shuffle). */
const V1_CAR_IDS: readonly string[] = [STOCK_CAR.id, FORMULA_ONE.id, RALLY_CAR.id]

/** Per-round deal order — reshuffled at every round start (§12.21). */
let roundOrder: string[] = [...V1_CAR_IDS]

/**
 * Shuffle the car deal order for the coming round (Fisher–Yates; §12.21). The state machine calls
 * this once at every round start, so the blue car isn't always first: a full three-road round
 * still shows all three cars, in a random lane order.
 */
export function shuffleCarOrder(): void {
  const order = [...V1_CAR_IDS]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const swap = order[i]
    order[i] = order[j]
    order[j] = swap
  }
  roundOrder = order
}

/**
 * Pick the car model for a road (0-based, draw order) from the current per-round shuffle —
 * a full three-road round shows all three cars, never in a fixed lane order (§12.21).
 */
export function pickCarModel(roadIndex: number): CarModel {
  const count = roundOrder.length
  const index = ((roadIndex % count) + count) % count
  return CAR_REGISTRY[roundOrder[index]]
}
