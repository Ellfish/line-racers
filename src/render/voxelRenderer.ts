import * as THREE from 'three'
import { config } from '../config'
import { PALETTE, type PaletteId } from '../palette'

/**
 * Dynamic instanced voxel pool (PLAN.md §3, §7).
 *
 * One InstancedMesh of unit cubes, coloured per instance from the palette. Slots are handed out
 * from a free list and reused; removed voxels are collapsed to zero scale so they are never drawn.
 * `add` / `remove` / `clear` allocate nothing per call.
 */
export class VoxelPool {
  readonly mesh: THREE.InstancedMesh
  private readonly capacity: number
  /** Free slot stack: the next slot to hand out is at the end. */
  private readonly freeSlots: number[] = []
  /** Per-slot live flag (guards double-remove and invalid handles). */
  private readonly alive: Uint8Array
  private readonly colors: Record<PaletteId, THREE.Color>
  private readonly translation = new THREE.Matrix4()
  private readonly scale = new THREE.Matrix4()
  private readonly hidden = new THREE.Matrix4().makeScale(0, 0, 0)
  private countValue = 0

  constructor(capacity: number = config.voxelPoolCapacity) {
    this.capacity = capacity
    this.alive = new Uint8Array(capacity)

    this.colors = {} as Record<PaletteId, THREE.Color>
    for (const id of Object.keys(PALETTE) as PaletteId[]) {
      this.colors[id] = new THREE.Color(PALETTE[id])
    }

    const geometry = new THREE.BoxGeometry(1, 1, 1)
    const material = new THREE.MeshLambertMaterial()
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity)
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    // The pool is repositioned dynamically, so never cull it as a whole.
    this.mesh.frustumCulled = false

    const empty = new THREE.Color(PALETTE.background)
    for (let slot = 0; slot < capacity; slot++) {
      this.mesh.setMatrixAt(slot, this.hidden)
      this.mesh.setColorAt(slot, empty)
      this.freeSlots.push(capacity - 1 - slot)
    }
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true
    }
  }

  /** Number of voxels currently in the pool. */
  get count(): number {
    return this.countValue
  }

  /**
   * Place a voxel centred at (x, y, z) in the given palette colour, with footprint `sizeX` ×
   * `sizeZ` and height `sizeY` (default unit cube). The instance matrix is translation × scale.
   * Returns a handle for `remove`. Throws if the pool is full.
   */
  add(
    x: number,
    y: number,
    z: number,
    paletteId: PaletteId,
    sizeX = 1,
    sizeZ = 1,
    sizeY = 1,
  ): number {
    const slot = this.freeSlots.pop()
    if (slot === undefined) {
      throw new Error(`VoxelPool: capacity ${this.capacity} exceeded`)
    }
    this.alive[slot] = 1
    this.translation.makeTranslation(x, y, z)
    if (sizeX !== 1 || sizeZ !== 1 || sizeY !== 1) {
      this.scale.makeScale(sizeX, sizeY, sizeZ)
      this.translation.multiply(this.scale)
    }
    this.mesh.setMatrixAt(slot, this.translation)
    this.mesh.setColorAt(slot, this.colors[paletteId])
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true
    }
    this.countValue += 1
    return slot
  }

  /** Remove the voxel behind `handle` and return its slot to the free list. */
  remove(handle: number): void {
    if (
      !Number.isInteger(handle) ||
      handle < 0 ||
      handle >= this.capacity ||
      this.alive[handle] !== 1
    ) {
      throw new Error(`VoxelPool: invalid handle ${handle}`)
    }
    this.alive[handle] = 0
    this.mesh.setMatrixAt(handle, this.hidden)
    this.mesh.instanceMatrix.needsUpdate = true
    this.freeSlots.push(handle)
    this.countValue -= 1
  }

  /** Remove every voxel. Existing handles become invalid. */
  clear(): void {
    for (let slot = 0; slot < this.capacity; slot++) {
      if (this.alive[slot] === 1) {
        this.alive[slot] = 0
        this.mesh.setMatrixAt(slot, this.hidden)
      }
      this.freeSlots[slot] = this.capacity - 1 - slot
    }
    this.mesh.instanceMatrix.needsUpdate = true
    this.countValue = 0
  }
}
