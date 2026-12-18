import type { MeshLambertMaterial } from 'three'
import { config } from '../config'
import type { PaletteId } from '../palette'
import type { Stroke } from '../path/stroke'
import type { VoxelPool } from '../render/voxelRenderer'

/**
 * Conditioned polyline → voxel road (PLAN.md §5.3, ART.md §1/§3).
 *
 * A road is config.roadWidthVoxels wide (7): full 1×1 interior cells stamped from lateral offsets
 * −2..+2, plus a curb band on each side spanning lateral 2.5..3.5. When
 * config.roadEdgeSubvoxelUnits < 1 (default 0.5) each curb band is rasterized on the q-sized
 * sub-lattice: the path is sampled every q/2 of arc length and at sub-offsets ±(2.5 + (j+0.5)q)
 * along the normal (for q = 0.5: ±2.75, ±3.25); each sample maps to sub-cell
 * (floor(x/q), floor(z/q)) and becomes a q×q×1 brick (total road width stays ±3.5). With
 * q >= 1 (1.0) the outer columns fall back to full 1×1 cells at offsets ±3 — the original
 * behaviour.
 *
 * TWO-LEVEL DEDUPE (round-wide, shared by ALL roads so crossings/self-overlaps merge cleanly):
 *  - Interior full cells: "cx,cz" → road index (first interior stamp wins).
 *  - Curb sub-bricks: "sx,sz" → pool handle once paved (a negative planned token before paving,
 *    since a road may still be mid-pave when the next road is stamped).
 *  - Stamping an interior cell removes any curb sub-bricks inside that cell's footprint from the
 *    pool / sub-map (or cancels them if not yet paved) — a later road's asphalt runs through an
 *    earlier road's curb, with no double bricks or z-fighting.
 *  - Stamping a curb sub-brick skips it if its containing full cell is already interior-stamped.
 *
 * Colouring (ART.md §3 palette only):
 *   - curbs (full outer columns or sub-voxel curb band) → curbRed / curbWhite by arc length
 *   - centre column                                     → dashWhite for dashPatternUnits.on, then
 *                                                         asphalt off
 *   - interior columns and dash gaps                    → asphaltA / asphaltB by (cx + cz) parity
 *
 * Paving: bricks are added to the VoxelPool in first-stamped (arc) order as the build frontier
 * sweeps from the start point to the end, completing within config.roadBuildAnimMaxMs (the
 * frontier is eased by config.roadBuildEasePower — M8, brisk start / gentle settle). Handles are
 * kept per road for fade/clear. The paving loop allocates nothing.
 */

/** Brick centre height: unit cubes (and curb sub-bricks, height 1) centred at y = 0.5 span y 0→1. */
const ROAD_BRICK_CENTER_Y = 0.5
/** Arc / time comparison slop (guards fixed-step floating-point drift). */
const EPSILON = 1e-6
/** Per-entry brick kinds stored in Road.kind. */
const BRICK_FULL = 0
const BRICK_CURB = 1
const BRICK_CANCELLED = 2
/** Stride packing (roadIndex, entryIndex) into negative planned-curb dedupe tokens. */
const PLAN_STRIDE = 1 << 26
/** Shared placeholder sub-key for full-cell entries. */
const NO_SUB_KEY = ''

interface Road {
  readonly lengthUnits: number
  readonly cellCount: number
  /** Full cells: grid cell (cx, cz). Curb sub-bricks: sub-cell (sx, sz). */
  readonly cellX: Int32Array
  readonly cellZ: Int32Array
  readonly colors: PaletteId[]
  /** Arc position (world units from the start) at which each brick appears. */
  readonly appearArc: Float32Array
  /** VoxelPool handles, filled in as bricks are added. */
  readonly handles: Int32Array
  /** Per-entry brick kind (BRICK_FULL / BRICK_CURB / BRICK_CANCELLED). */
  readonly kind: Uint8Array
  /** Curb sub-bricks: sub-cell dedupe key; NO_SUB_KEY for full cells. */
  readonly subKeys: string[]
  /** Sub-voxel lattice size the road's curb sub-bricks were rasterized on. */
  readonly edgeQ: number
  added: number
  elapsedMs: number
  done: boolean
}

export class RoadBuilder {
  private readonly pool: VoxelPool
  private readonly material: MeshLambertMaterial
  /** Round-wide interior-cell dedupe: "cx,cz" → index of the road that first stamped the cell. */
  private readonly dedupe = new Map<string, number>()
  /** Round-wide curb sub-cell dedupe: "sx,sz" → pool handle, or negative planned token until paved. */
  private readonly curbDedupe = new Map<string, number>()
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
   * True when the world point (x, z) lies on a road of this round: either an interior full cell
   * (round-wide `dedupe` map) or a curb sub-voxel brick (round-wide `curbDedupe` map). Map
   * lookups only — the debris system consults this at ground-contact moments, never per frame.
   */
  isRoadAt(x: number, z: number): boolean {
    if (this.dedupe.has(`${Math.floor(x)},${Math.floor(z)}`)) return true
    const edgeQ = config.roadEdgeSubvoxelUnits
    if (edgeQ > 0 && edgeQ < 1 && this.curbDedupe.size > 0) {
      const sx = Math.floor(x / edgeQ)
      const sz = Math.floor(z / edgeQ)
      if (this.curbDedupe.has(`${sx},${sz}`)) return true
    }
    return false
  }

  /**
   * Stamp a conditioned polyline as a new road and queue its paving animation. Cells already
   * claimed by an earlier road (or earlier in this road) are skipped; interior cells supersede
   * curb sub-bricks in their footprint.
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
    const edgeQ = config.roadEdgeSubvoxelUnits
    const useSubvoxelEdges = edgeQ < 1
    const edgeSubdiv = useSubvoxelEdges ? Math.max(1, Math.round(1 / edgeQ)) : 1
    const curbStep = edgeQ * 0.5
    const curbBandInner = halfLeft - 0.5
    const interiorLeft = useSubvoxelEdges ? -(halfLeft - 1) : -halfLeft
    const interiorRight = useSubvoxelEdges ? halfRight - 1 : halfRight
    const roadIndex = this.roads.length

    const cellX: number[] = []
    const cellZ: number[] = []
    const colors: PaletteId[] = []
    const appearArc: number[] = []
    const kind: number[] = []
    const subKeys: string[] = []

    // Walk the polyline once; stamp targets advance monotonically along arc length.
    let seg = 0
    let segStartArc = 0
    let segDx = pts[2] - pts[0]
    let segDz = pts[3] - pts[1]
    let segLen = Math.hypot(segDx, segDz)
    // Shared sample state filled by locate(); the stamp closures read it without allocating.
    let px = 0
    let pz = 0
    let pnx = 0
    let pnz = 1

    const locate = (arc: number): void => {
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
      px = pts[seg * 2] + segDx * f
      pz = pts[seg * 2 + 1] + segDz * f
      let tx = 1
      let tz = 0
      if (segLen > EPSILON) {
        tx = segDx / segLen
        tz = segDz / segLen
      }
      // Path normal in the ground plane (left side of the direction of travel).
      pnx = -tz
      pnz = tx
    }

    /** Claim a full cell: evict any curb sub-bricks inside its footprint (live or planned). */
    const evictCurbBricksInCell = (cx: number, cz: number, ownerRoad: number): void => {
      const sx0 = cx * edgeSubdiv
      const sz0 = cz * edgeSubdiv
      for (let ix = 0; ix < edgeSubdiv; ix++) {
        const sx = sx0 + ix
        for (let iz = 0; iz < edgeSubdiv; iz++) {
          const subKey = `${sx},${sz0 + iz}`
          const entry = this.curbDedupe.get(subKey)
          if (entry === undefined) continue
          this.curbDedupe.delete(subKey)
          if (entry >= 0) {
            this.pool.remove(entry)
          } else {
            const token = -entry - 1
            const owner = Math.floor(token / PLAN_STRIDE)
            const idx = token - owner * PLAN_STRIDE
            if (owner === ownerRoad) {
              kind[idx] = BRICK_CANCELLED
            } else {
              this.roads[owner].kind[idx] = BRICK_CANCELLED
            }
          }
        }
      }
    }

    /** Stamp the full-cell row at `arc` (interior only when sub-voxel edges are enabled). */
    const stampFullRowAt = (arc: number): void => {
      locate(arc)
      const x = px
      const z = pz
      const nx = pnx
      const nz = pnz
      const curbBlock = Math.floor(arc / config.curbPatternUnits)
      const curbColor: PaletteId = (curbBlock & 1) === 0 ? 'curbRed' : 'curbWhite'
      const dashOn = config.dashPatternUnits.on
      const dashPeriod = dashOn + config.dashPatternUnits.off
      // Centre dashes are optional (§12.19): centreDashEnabled false (default) leaves the centre
      // column as plain asphalt parity.
      const isDash = config.centreDashEnabled && dashPeriod > 0 && arc % dashPeriod < dashOn

      for (let offset = interiorLeft; offset <= interiorRight; offset++) {
        const cx = Math.floor(x + nx * offset)
        const cz = Math.floor(z + nz * offset)
        const key = `${cx},${cz}`
        if (this.dedupe.has(key)) continue
        this.dedupe.set(key, roadIndex)

        if (useSubvoxelEdges) {
          // Interior claims this full cell: evict any curb sub-bricks inside its footprint.
          evictCurbBricksInCell(cx, cz, roadIndex)
        }

        let color: PaletteId
        if (!useSubvoxelEdges && (offset === -halfLeft || offset === halfRight)) {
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
        kind.push(BRICK_FULL)
        subKeys.push(NO_SUB_KEY)
      }
    }

    /** Stamp the sub-voxel curb band on both sides at `arc` (q < 1 branch only). */
    const stampCurbAt = (arc: number): void => {
      locate(arc)
      const x = px
      const z = pz
      const nx = pnx
      const nz = pnz
      const curbBlock = Math.floor(arc / config.curbPatternUnits)
      const curbColor: PaletteId = (curbBlock & 1) === 0 ? 'curbRed' : 'curbWhite'

      for (let side = -1; side <= 1; side += 2) {
        for (let j = 0; j < edgeSubdiv; j++) {
          const lateral = side * (curbBandInner + (j + 0.5) * edgeQ)
          const sx = Math.floor((x + nx * lateral) / edgeQ)
          const sz = Math.floor((z + nz * lateral) / edgeQ)
          // Containing full cell: skip when interior asphalt already owns that cell.
          const fullCx = Math.floor(sx / edgeSubdiv)
          const fullCz = Math.floor(sz / edgeSubdiv)
          if (this.dedupe.has(`${fullCx},${fullCz}`)) continue
          const subKey = `${sx},${sz}`
          if (this.curbDedupe.has(subKey)) continue

          const idx = cellX.length
          // Negative token until paving hands out (and records) the real pool handle.
          this.curbDedupe.set(subKey, -(roadIndex * PLAN_STRIDE + idx + 1))
          cellX.push(sx)
          cellZ.push(sz)
          colors.push(curbColor)
          appearArc.push(arc)
          kind.push(BRICK_CURB)
          subKeys.push(subKey)
        }
      }
    }

    /**
     * Finish-line row (§12.18, ART.md §1): checker band across the road's INTERIOR columns
     * (interiorLeft..interiorRight — between the curbs, like a real painted finish line), palette
     * black/white by world-cell parity. Dashes stop here; the curb band continues alongside.
     * Interior cells are always inside the true ±3.5 edge envelope, so no cube can poke past
     * the road edge (the fix for the stray-cube artifact).
     */
    const stampFinishRowAt = (arc: number): void => {
      locate(arc)
      const x = px
      const z = pz
      const nx = pnx
      const nz = pnz
      for (let offset = interiorLeft; offset <= interiorRight; offset++) {
        const cx = Math.floor(x + nx * offset)
        const cz = Math.floor(z + nz * offset)
        const key = `${cx},${cz}`
        if (this.dedupe.has(key)) continue
        this.dedupe.set(key, roadIndex)
        if (useSubvoxelEdges) evictCurbBricksInCell(cx, cz, roadIndex)

        const color: PaletteId = ((cx + cz) & 1) === 0 ? 'white' : 'black'
        cellX.push(cx)
        cellZ.push(cz)
        colors.push(color)
        appearArc.push(arc)
        kind.push(BRICK_FULL)
        subKeys.push(NO_SUB_KEY)
      }
    }

    // Finish line (§12.18): the last config.finishLineLengthUnits of the road is the checker
    // band across the interior (dashes stop; curbs continue). finishStart = Infinity disables.
    const finishEnabled = config.finishLineLengthUnits > EPSILON
    const finishStart = finishEnabled
      ? Math.max(0, length - config.finishLineLengthUnits)
      : Infinity
    const stampRowAt = (arc: number): void => {
      if (arc >= finishStart - EPSILON) stampFinishRowAt(arc)
      else stampFullRowAt(arc)
    }

    // Interleave full-cell rows (stampStep) and curb samples (q/2) in nondecreasing arc order
    // so the per-road arrays pave with the existing frontier sweep.
    let arc = 0
    if (useSubvoxelEdges) {
      let curbArc = 0
      while (arc < length - EPSILON) {
        while (curbArc <= arc) {
          stampCurbAt(curbArc)
          curbArc += curbStep
        }
        stampRowAt(arc)
        arc += stampStep
      }
      while (curbArc < length - EPSILON) {
        stampCurbAt(curbArc)
        curbArc += curbStep
      }
      // Always include the exact end point for both layers (covers the last row / edge).
      stampRowAt(length)
      stampCurbAt(length)
    } else {
      while (arc < length - EPSILON) {
        stampRowAt(arc)
        arc += stampStep
      }
      // Always include the exact end point so the last cell row is covered.
      stampRowAt(length)
    }

    const cellCount = cellX.length
    const road: Road = {
      lengthUnits: length,
      cellCount,
      cellX: Int32Array.from(cellX),
      cellZ: Int32Array.from(cellZ),
      colors,
      appearArc: Float32Array.from(appearArc),
      handles: new Int32Array(cellCount),
      kind: Uint8Array.from(kind),
      subKeys,
      edgeQ,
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
        // M8: eased frontier — 1 − (1 − p)^roadBuildEasePower starts brisk and settles gently
        // (power 1 = the old linear sweep). Same completion time, less mechanical feel.
        const eased = 1 - Math.pow(1 - progress, config.roadBuildEasePower)
        this.pave(road, road.lengthUnits * eased)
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

  /** Remove every road brick, reset the round-wide dedupe Maps and restore the pool material. */
  clear(): void {
    this.pool.clear()
    this.dedupe.clear()
    this.curbDedupe.clear()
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

  /**
   * Add a thin flat surface decal brick directly to the shared pool (launch burnout rubber,
   * §12.13). It lives in the same instanced mesh as the roads, so it fades with the round-end
   * road fade and clears with the round at reset. Existing handles are not tracked — decals
   * are removed wholesale with the pool.
   */
  addSurfaceDecal(
    x: number,
    y: number,
    z: number,
    paletteId: PaletteId,
    sizeX = 1,
    sizeZ = 1,
    sizeY = 1,
  ): number {
    return this.pool.add(x, y, z, paletteId, sizeX, sizeZ, sizeY)
  }

  /** Add all bricks whose appear arc is at or behind `frontierArc` (in pre-stamped order). */
  private pave(road: Road, frontierArc: number): void {
    const count = road.cellCount
    for (let i = road.added; i < count; i++) {
      if (road.appearArc[i] > frontierArc) break
      const kind = road.kind[i]
      if (kind === BRICK_FULL) {
        road.handles[i] = this.pool.add(
          road.cellX[i] + 0.5,
          ROAD_BRICK_CENTER_Y,
          road.cellZ[i] + 0.5,
          road.colors[i],
        )
      } else if (kind === BRICK_CURB) {
        const q = road.edgeQ
        const sx = road.cellX[i]
        const sz = road.cellZ[i]
        const handle = this.pool.add(
          sx * q + q * 0.5,
          ROAD_BRICK_CENTER_Y,
          sz * q + q * 0.5,
          road.colors[i],
          q,
          q,
        )
        road.handles[i] = handle
        this.curbDedupe.set(road.subKeys[i], handle)
      }
      road.added = i + 1
    }
  }
}
