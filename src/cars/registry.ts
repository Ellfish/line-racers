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

/** Car ids eligible for the appear step, in pick order (ART.md §8: cycles per road in draw order). */
const V1_CAR_IDS: readonly string[] = [STOCK_CAR.id, FORMULA_ONE.id, RALLY_CAR.id]

/**
 * Pick the car model for a road (0-based, draw order): cycles stock-car → formula-one → rally-car
 * so a full three-road round shows all three cars (ART.md §8).
 */
export function pickCarModel(roadIndex: number): CarModel {
  const count = V1_CAR_IDS.length
  const index = ((roadIndex % count) + count) % count
  return CAR_REGISTRY[V1_CAR_IDS[index]]
}
