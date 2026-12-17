import * as THREE from 'three'
import { config } from '../config'
import { PALETTE } from '../palette'

/**
 * Near-black voxel-checker ground (ART.md §1, §3).
 *
 * One instanced box per checker cell (cells are checkerCellUnits × checkerCellUnits in footprint)
 * with its top face at y = 0 (the visual ground surface). One InstancedMesh = one draw call, sized to
 * overfill the camera view at any aspect ratio. A cell built from four 1×1 bricks would look
 * identical at 4× the vertex cost, so scenery cells are single boxes (roads and cars use 1×1 bricks).
 */
export function createGround(): THREE.InstancedMesh {
  const { checkerCellUnits, extentUnits, thicknessUnits } = config.ground

  // Whole voxels only (1 voxel = 1 unit).
  const cellsPerSide = Math.round(extentUnits / checkerCellUnits)
  const count = cellsPerSide * cellsPerSide

  const geometry = new THREE.BoxGeometry(checkerCellUnits, thicknessUnits, checkerCellUnits)
  const material = new THREE.MeshLambertMaterial()
  const ground = new THREE.InstancedMesh(geometry, material, count)

  const colorA = new THREE.Color(PALETTE.groundA)
  const colorB = new THREE.Color(config.groundChecker ? PALETTE.groundB : PALETTE.groundA)

  const matrix = new THREE.Matrix4()
  const centerY = -thicknessUnits / 2
  const firstCellCenter = -extentUnits / 2 + checkerCellUnits / 2

  let index = 0
  for (let cellZ = 0; cellZ < cellsPerSide; cellZ++) {
    for (let cellX = 0; cellX < cellsPerSide; cellX++) {
      const x = firstCellCenter + cellX * checkerCellUnits
      const z = firstCellCenter + cellZ * checkerCellUnits
      const color = (cellX + cellZ) % 2 === 0 ? colorA : colorB
      matrix.makeTranslation(x, centerY, z)
      ground.setMatrixAt(index, matrix)
      ground.setColorAt(index, color)
      index += 1
    }
  }

  ground.instanceMatrix.needsUpdate = true
  if (ground.instanceColor) {
    ground.instanceColor.needsUpdate = true
  }
  ground.computeBoundingSphere()

  return ground
}
