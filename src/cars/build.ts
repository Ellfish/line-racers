import * as THREE from 'three'
import { config } from '../config'
import { PALETTE, type PaletteId } from '../palette'
import { CAR_ANCHOR, parseCarModel, type Brick, type CarModel } from './model'
import { STOCK_CAR } from './models/stock-car'
import { FORMULA_ONE } from './models/formula-one'
import { RALLY_CAR } from './models/rally-car'

/**
 * Corner offsets of a unit cube's 6 faces, wound counter-clockwise as seen from outside.
 * The same winding is used for every face so normals and front faces agree.
 */
const CUBE_FACES: ReadonlyArray<{
  normal: readonly [number, number, number]
  corners: ReadonlyArray<readonly [number, number, number]>
}> = [
  { normal: [1, 0, 0], corners: [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]] },
  { normal: [-1, 0, 0], corners: [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]] },
  { normal: [0, 1, 0], corners: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
  { normal: [0, -1, 0], corners: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
  { normal: [0, 0, 1], corners: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
  { normal: [0, 0, -1], corners: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
]

const VERTS_PER_BRICK = CUBE_FACES.length * 4 // 24
const INDICES_PER_BRICK = CUBE_FACES.length * 6 // 36

const BRICK_COLORS = Object.fromEntries(
  (Object.keys(PALETTE) as PaletteId[]).map((id) => [id, new THREE.Color(PALETTE[id])]),
) as Record<PaletteId, THREE.Color>

/**
 * Merge a car's bricks into ONE vertex-coloured BufferGeometry (1 draw call per car).
 *
 * Brick (x, y, z) spans [x, x+1) × [y, y+1) × [z, z+1) in canvas space; subtracting the anchor
 * (8, 0, 4.5) puts brick centres at (x + 0.5 − 8, y + 0.5, z + 0.5 − 4.5), so the bottom face sits
 * at y = 0 and the footprint is centred on the origin with the nose (+x) facing forward.
 *
 * Baked voxel AO (ART.md §7, M8): an occupancy set of brick cells is built once here; each face
 * whose neighbour cell in the face's direction is occupied has its four vertex colours darkened
 * × config.carAo.neighbourShade (downward faces × config.carAo.belowShade). This is a build-time
 * vertex-colour bake — no post-processing, no extra draw calls, zero runtime cost.
 */
export function buildCarGeometry(bricks: readonly Brick[]): THREE.BufferGeometry {
  const brickCount = bricks.length
  const vertexCount = brickCount * VERTS_PER_BRICK
  const positions = new Float32Array(vertexCount * 3)
  const normals = new Float32Array(vertexCount * 3)
  const colors = new Float32Array(vertexCount * 3)
  const indices =
    vertexCount > 65535
      ? new Uint32Array(brickCount * INDICES_PER_BRICK)
      : new Uint16Array(brickCount * INDICES_PER_BRICK)

  // Baked voxel AO (ART.md §7): occupancy of every brick cell, keyed "x,y,z".
  const occupied = new Set<string>()
  for (const brick of bricks) occupied.add(`${brick.x},${brick.y},${brick.z}`)
  const neighbourShade = config.carAo.neighbourShade
  const belowShade = config.carAo.belowShade

  let vertex = 0
  let index = 0
  for (const brick of bricks) {
    const bx = brick.x + 0.5 - CAR_ANCHOR.x
    const by = brick.y + 0.5 - CAR_ANCHOR.y
    const bz = brick.z + 0.5 - CAR_ANCHOR.z
    const color = BRICK_COLORS[brick.c]
    for (const face of CUBE_FACES) {
      const nx = face.normal[0]
      const ny = face.normal[1]
      const nz = face.normal[2]
      // AO shade for this face: darkened only when the neighbouring cell is occupied by a brick.
      const shade = occupied.has(`${brick.x + nx},${brick.y + ny},${brick.z + nz}`)
        ? ny < 0
          ? belowShade
          : neighbourShade
        : 1
      const r = color.r * shade
      const g = color.g * shade
      const b = color.b * shade
      const base = vertex
      for (const corner of face.corners) {
        const p = vertex * 3
        positions[p] = bx + corner[0]
        positions[p + 1] = by + corner[1]
        positions[p + 2] = bz + corner[2]
        normals[p] = nx
        normals[p + 1] = ny
        normals[p + 2] = nz
        colors[p] = r
        colors[p + 1] = g
        colors[p + 2] = b
        vertex += 1
      }
      indices[index++] = base
      indices[index++] = base + 1
      indices[index++] = base + 2
      indices[index++] = base
      indices[index++] = base + 2
      indices[index++] = base + 3
    }
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

/** Build the single merged car mesh for a brick list (vertex colours, Lambert lighting). */
export function buildCarMesh(bricks: readonly Brick[]): THREE.Mesh {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true })
  return new THREE.Mesh(buildCarGeometry(bricks), material)
}

// Dev check (ART.md §8): every roster model must parse to its exact brick count.
if (import.meta.env.DEV) {
  const expected: ReadonlyArray<readonly [CarModel, number]> = [
    [STOCK_CAR, 146],
    [FORMULA_ONE, 121],
    [RALLY_CAR, 126],
  ]
  for (const [model, count] of expected) {
    const brickCount = parseCarModel(model).length
    if (brickCount !== count) {
      throw new Error(`${model.id}: expected ${count} bricks (ART.md §8), parsed ${brickCount}`)
    }
  }
}
