import type { CarModel } from './model'
import { RED_RACER } from './models/red-racer'

/**
 * Car-type registry (PLAN.md §5.4, ART.md §9): adding a future car type = adding a data file and
 * registering it here, with zero engine changes.
 */
export const CAR_REGISTRY: Record<string, CarModel> = {
  'red-racer': RED_RACER,
}

/** Car ids eligible for the appear step, in pick order. v1 ships only the red-racer. */
const V1_CAR_IDS: readonly string[] = [RED_RACER.id]

/**
 * Pick the car model for a road (0-based, draw order). v1 always returns the red-racer; later
 * milestones can vary the pick by `roadIndex` (or per round) without touching the engine.
 */
export function pickCarModel(roadIndex: number): CarModel {
  const count = V1_CAR_IDS.length
  const index = ((roadIndex % count) + count) % count
  return CAR_REGISTRY[V1_CAR_IDS[index]]
}
