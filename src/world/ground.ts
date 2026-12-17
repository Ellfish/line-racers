import * as THREE from 'three'
import { config } from '../config'
import { PALETTE } from '../palette'

/**
 * Near-black voxel-checker ground (ART.md §1, §3).
 *
 * checkerCellUnits-sized cells, each made of instanced 1×1×thickness boxes whose
 * top face sits at y = 0 (the visual ground surface). One InstancedMesh = one draw call, sized to
 * overfill the camera view at any aspect ratio.
 */
export function createGround(): THREE.InstancedMesh {
  const { checkerCellUnits, extentUnits, thicknessUnits } = config.ground

  // All sizes below are in whole voxels (1 voxel = 1 unit, bricks are 1×1 in footprint).
  const cellsPerSide = Math.round(extentUnits / checkerCellUnits)
  const bricksPerSide = cellsPerSide * checkerCellUnits
  const count = bricksPerSide * bricksPerSide

  const geometry = new THREE.BoxGeometry(1, thicknessUnits, 1)
  const material = new THREE.MeshLambertMaterial()
  const ground = new THREE.InstancedMesh(geometry, material, count)

  const colorA = new THREE.Color(PALETTE.groundA)
  const colorB = new THREE.Color(config.groundChecker ? PALETTE.groundB : PALETTE.groundA)

  const matrix = new THREE.Matrix4()
  const centerY = -thicknessUnits / 2
  const firstBrickCenter = -extentUnits / 2 + 0.5

  let index = 0
  for (let cellZ = 0; cellZ < cellsPerSide; cellZ++) {
    for (let cellX = 0; cellX < cellsPerSide; cellX++) {
      const color = (cellX + cellZ) % 2 === 0 ? colorA : colorB
      for (let dz = 0; dz < checkerCellUnits; dz++) {
        for (let dx = 0; dx < checkerCellUnits; dx++) {
          const x = firstBrickCenter + cellX * checkerCellUnits + dx
          const z = firstBrickCenter + cellZ * checkerCellUnits + dz
          matrix.makeTranslation(x, centerY, z)
          ground.setMatrixAt(index, matrix)
          ground.setColorAt(index, color)
          index += 1
        }
      }
    }
  }

  ground.instanceMatrix.needsUpdate = true
  if (ground.instanceColor) {
    ground.instanceColor.needsUpdate = true
  }
  ground.computeBoundingSphere()

  return ground
}
