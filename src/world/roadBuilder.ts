import type { MeshLambertMaterial } from 'three'
import { config } from '../config'
import type { PaletteId } from '../palette'
import type { Stroke } from '../path/stroke'
import type { VoxelPool } from '../render/voxelRenderer'

/**
 * Conditioned polyline → voxel road (PLAN.md §5.3, ART.md §1/§3).
 *
 * A road is a config.roadWidthVoxels-wide row of grid cells stamped every
 * config.roadStampStepUnits of arc length along the path (the sub-step keeps the outer curb
 * columns gap-free even at the minimum turn radius). Cells are 1×1 grid squares: cell (cx, cz)
 * spans [cx, cx+1) × [cz, cz+1), its brick centred at (cx + 0.5, 0.5, cz + 0.5) so road bricks
 * occupy y 0→1.
 *
 * One dedupe Map keyed "cx,cz" is owned by the round and shared by ALL roads: a cell is stamped
 * once, so crossings and self-overlaps merge into a single clean surface with no double bricks or
 * z-fighting (PLAN.md §10 edge cases #5, #6, #21).
 *
 * Colouring (ART.md §3 palette only):
 *   - outer columns                       → curbRed / curbWhite alternating every curbPatternUnits
 *   - centre column                       → dashWhite for dashPatternUnits.on, then asphalt off
 *   - interior columns and dash gaps      → asphaltA / asphaltB by (cx + cz) grid parity
 *
 * Paving: bricks are added to the VoxelPool in first-stamped (arc) order as the build frontier
 * sweeps from the start point to the end, completing within config.roadBuildAnimMaxMs. Handles are
 * kept per road for fade/clear. The paving loop allocates nothing.
 */

/** Brick centre height: unit cubes centred at y = 0.5 span y 0→1 (ART.md §1). */
const ROAD_BRICK_CENTER_Y = 0.5
/** Arc / time comparison slop (guards fixed-step floating-point drift). */
const EPSILON = 1e-6

interface Road {
  readonly lengthUnits: number
  readonly cellCount: number
  readonly cellX: Int32Array
  readonly cellZ: Int32Array
  readonly colors: PaletteId[]
  /** Arc position (world units from the start) at which each brick appears. */
  readonly appearArc: Float32Array
  /** VoxelPool handles, filled in as bricks are added. */
  readonly handles: Int32Array
  added: number
  elapsedMs: number
  done: boolean
}

export class RoadBuilder {
  private readonly pool: VoxelPool
  private readonly material: MeshLambertMaterial
  /** Round-wide cell dedupe: "cx,cz" → index of the road that first stamped the cell. */
  private readonly dedupe = new Map<string, number>()
  private readonly roads: Road[] = []
  /** Roads whose build animation has not finished yet. */
  private buildingCount = 0

  private fading = false
  private fadeDone = false
  private fadeDurationMs = 0
  private fadeRemainingMs = 0

  constructor(pool: VoxelPool) {
    this.pool = pool
    this.material = pool.mesh.material as MeshLambertMaterial
  }

  /** True once every road of the round has finished its paving animation. */
  get allBuildsFinished(): boolean {
    return this.buildingCount === 0
  }

  /** True once a startFade() fade has run to completion. */
  get fadeComplete(): boolean {
    return this.fadeDone
  }

  /** Number of roads added this round. */
  get roadCount(): number {
    return this.roads.length
  }

  /**
   * Stamp a conditioned polyline as a new road and queue its paving animation. Cells already
   * claimed by an earlier road (or earlier in this road) are skipped; the first stamp wins.
   */
  addRoad(polyline: Stroke): void {
    const pointCount = polyline.pointCount
    const pts = polyline.points
    const length = polyline.lengthUnits
    if (pointCount < 2 || length <= 0) return

    const stampStep = Math.max(config.roadStampStepUnits, EPSILON)
    const width = config.roadWidthVoxels
    const halfLeft = Math.floor(width / 2)
    const halfRight = width - 1 - halfLeft
    const roadIndex = this.roads.length

    const cellX: number[] = []
    const cellZ: number[] = []
    const colors: PaletteId[] = []
    const appearArc: number[] = []

    // Walk the polyline once; stamp targets advance monotonically along arc length.
    let seg = 0
    let segStartArc = 0
    let segDx = pts[2] - pts[0]
    let segDz = pts[3] - pts[1]
    let segLen = Math.hypot(segDx, segDz)

    const stampAt = (arc: number): void => {
      // Locate the segment containing `arc` (skipping zero-length segments).
      while (seg < pointCount - 2 && arc > segStartArc + segLen + EPSILON) {
        segStartArc += segLen
        seg += 1
        segDx = pts[(seg + 1) * 2] - pts[seg * 2]
        segDz = pts[(seg + 1) * 2 + 1] - pts[seg * 2 + 1]
        segLen = Math.hypot(segDx, segDz)
      }
      while (seg < pointCount - 2 && segLen <= EPSILON) {
        segStartArc += segLen
        seg += 1
        segDx = pts[(seg + 1) * 2] - pts[seg * 2]
        segDz = pts[(seg + 1) * 2 + 1] - pts[seg * 2 + 1]
        segLen = Math.hypot(segDx, segDz)
      }

      const f = segLen > EPSILON ? Math.min(1, Math.max(0, (arc - segStartArc) / segLen)) : 0
      const x = pts[seg * 2] + segDx * f
      const z = pts[seg * 2 + 1] + segDz * f
      let tx = 1
      let tz = 0
      if (segLen > EPSILON) {
        tx = segDx / segLen
        tz = segDz / segLen
      }
      // Path normal in the ground plane (left side of the direction of travel).
      const nx = -tz
      const nz = tx

      const curbBlock = Math.floor(arc / config.curbPatternUnits)
      const curbColor: PaletteId = (curbBlock & 1) === 0 ? 'curbRed' : 'curbWhite'
      const dashOn = config.dashPatternUnits.on
      const dashPeriod = dashOn + config.dashPatternUnits.off
      const isDash = dashPeriod > 0 && arc % dashPeriod < dashOn

      for (let offset = -halfLeft; offset <= halfRight; offset++) {
        const cx = Math.floor(x + nx * offset)
        const cz = Math.floor(z + nz * offset)
        const key = `${cx},${cz}`
        if (this.dedupe.has(key)) continue
        this.dedupe.set(key, roadIndex)

        let color: PaletteId
        if (offset === -halfLeft || offset === halfRight) {
          color = curbColor
        } else if (offset === 0 && isDash) {
          color = 'dashWhite'
        } else {
          color = ((cx + cz) & 1) === 0 ? 'asphaltA' : 'asphaltB'
        }
        cellX.push(cx)
        cellZ.push(cz)
        colors.push(color)
        appearArc.push(arc)
      }
    }

    let arc = 0
    while (arc < length - EPSILON) {
      stampAt(arc)
      arc += stampStep
    }
    // Always include the exact end point so the last cell row is covered.
    stampAt(length)

    const cellCount = cellX.length
    const road: Road = {
      lengthUnits: length,
      cellCount,
      cellX: Int32Array.from(cellX),
      cellZ: Int32Array.from(cellZ),
      colors,
      appearArc: Float32Array.from(appearArc),
      handles: new Int32Array(cellCount),
      added: 0,
      elapsedMs: 0,
      done: cellCount === 0,
    }
    this.roads.push(road)
    if (cellCount > 0) this.buildingCount += 1
  }

  /** Advance every paving animation and the road fade by one fixed step. */
  update(stepSeconds: number): void {
    const dtMs = stepSeconds * 1000

    for (let r = 0; r < this.roads.length; r++) {
      const road = this.roads[r]
      if (road.done) continue
      road.elapsedMs += dtMs
      if (road.elapsedMs >= config.roadBuildAnimMaxMs - EPSILON) {
        this.pave(road, Infinity)
        road.done = true
        this.buildingCount -= 1
      } else {
        const progress = Math.min(1, road.elapsedMs / config.roadBuildAnimMaxMs)
        this.pave(road, road.lengthUnits * progress)
      }
    }

    if (this.fading) {
      this.fadeRemainingMs -= dtMs
      if (this.fadeRemainingMs <= EPSILON) {
        this.fadeRemainingMs = 0
        this.fadeDone = true
        this.material.opacity = 0
      } else {
        this.material.opacity = this.fadeRemainingMs / this.fadeDurationMs
      }
    }
  }

  /** Begin fading the road bricks out over `durationMs` (opacity on the shared pool material). */
  startFade(durationMs: number): void {
    this.fading = true
    this.fadeDone = false
    this.fadeDurationMs = Math.max(durationMs, EPSILON)
    this.fadeRemainingMs = this.fadeDurationMs
    this.material.transparent = true
    this.material.opacity = 1
    this.material.needsUpdate = true
  }

  /** Remove every road brick, reset the round-wide dedupe Map and restore the pool material. */
  clear(): void {
    this.pool.clear()
    this.dedupe.clear()
    this.roads.length = 0
    this.buildingCount = 0
    this.fading = false
    this.fadeDone = false
    this.fadeDurationMs = 0
    this.fadeRemainingMs = 0
    this.material.opacity = 1
    if (this.material.transparent) {
      this.material.transparent = false
      this.material.needsUpdate = true
    }
  }

  /** Add all bricks whose appear arc is at or behind `frontierArc` (in pre-stamped order). */
  private pave(road: Road, frontierArc: number): void {
    const count = road.cellCount
    for (let i = road.added; i < count; i++) {
      if (road.appearArc[i] > frontierArc) break
      road.handles[i] = this.pool.add(
        road.cellX[i] + 0.5,
        ROAD_BRICK_CENTER_Y,
        road.cellZ[i] + 0.5,
        road.colors[i],
      )
      road.added = i + 1
    }
  }
}
