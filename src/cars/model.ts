import { PALETTE, type PaletteId } from '../palette'

/** Car authoring canvas dimensions (ART.md §2): x forward 16, y up 8, z width 8. */
export const CAR_CANVAS_WIDTH = 16
export const CAR_CANVAS_HEIGHT = 8
export const CAR_CANVAS_DEPTH = 8

/** Hard cap per car (ART.md §2) — keeps crash debris inside the shared budget. */
export const CAR_MAX_BRICKS = 160

/**
 * Anchor of the car canvas (ART.md §2): centre of the footprint on the bottom face.
 * Authored brick [x, x+1) × [y, y+1) × [z, z+1) is shifted by −anchor to centre the model.
 */
export const CAR_ANCHOR = { x: 8, y: 0, z: 4.5 } as const

/** Per-car overrides of the driving tunables (PLAN.md §6, §5.4). */
export interface CarPhysics {
  accel: number
  maxSpeed: number
  maxLateralAccel: number
  bendSlowFactor: number
  bendCrashFactor: number
  brakeAccel: number
  cornerLookaheadUnits: number
}

/** One unit voxel placed on the authoring canvas. */
export interface Brick {
  x: number
  y: number
  z: number
  c: PaletteId
}

export interface CarModel {
  id: string
  name: string
  /** char → palette id, used when parsing layers ('.' always = empty) */
  legend: Record<string, PaletteId>
  /** layers[y][z] = 16-char row string (x 0..15, left→right = forward); y 0..7, z 0..7 */
  layers: string[][]
  /** optional per-car overrides of the driving config (PLAN.md §6) */
  physics?: Partial<CarPhysics>
}

/**
 * Validate and parse a car model's ASCII layers into a brick list.
 * Strict: 1..8 layers, each with exactly 8 rows of exactly 16 chars; only legend chars or '.'.
 * Layer index = y, row index = z, character index = x.
 */
export function parseCarModel(model: CarModel): Brick[] {
  const { id, legend, layers } = model

  if (!Array.isArray(layers) || layers.length === 0 || layers.length > CAR_CANVAS_HEIGHT) {
    throw new Error(
      `Car model "${id}": layers must contain 1..${CAR_CANVAS_HEIGHT} layers (got ${Array.isArray(layers) ? layers.length : typeof layers})`,
    )
  }

  for (const [ch, paletteId] of Object.entries(legend)) {
    if (ch.length !== 1) {
      throw new Error(`Car model "${id}": legend key "${ch}" must be a single character`)
    }
    if (ch === '.') {
      throw new Error(`Car model "${id}": "." is reserved for empty cells`)
    }
    if (!Object.hasOwn(PALETTE, paletteId)) {
      throw new Error(`Car model "${id}": legend "${ch}" maps to unknown palette id "${paletteId}"`)
    }
  }

  const bricks: Brick[] = []
  for (let y = 0; y < layers.length; y++) {
    const layer = layers[y]
    if (!Array.isArray(layer) || layer.length !== CAR_CANVAS_DEPTH) {
      throw new Error(
        `Car model "${id}": layer y=${y} must have exactly ${CAR_CANVAS_DEPTH} rows (got ${Array.isArray(layer) ? layer.length : typeof layer})`,
      )
    }
    for (let z = 0; z < CAR_CANVAS_DEPTH; z++) {
      const row = layer[z]
      if (typeof row !== 'string' || row.length !== CAR_CANVAS_WIDTH) {
        throw new Error(
          `Car model "${id}": layer y=${y} row z=${z} must be exactly ${CAR_CANVAS_WIDTH} chars (got ${typeof row === 'string' ? row.length : typeof row})`,
        )
      }
      for (let x = 0; x < CAR_CANVAS_WIDTH; x++) {
        const ch = row[x]
        if (ch === '.') continue
        if (!Object.hasOwn(legend, ch)) {
          throw new Error(`Car model "${id}": unknown char "${ch}" at (x=${x}, y=${y}, z=${z})`)
        }
        bricks.push({ x, y, z, c: legend[ch] })
      }
    }
  }

  if (bricks.length > CAR_MAX_BRICKS) {
    throw new Error(
      `Car model "${id}": ${bricks.length} bricks exceeds the ${CAR_MAX_BRICKS}-brick cap`,
    )
  }

  return bricks
}
