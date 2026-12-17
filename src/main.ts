import * as THREE from 'three'
import { config } from './config'
import { LIGHT_COLORS, PALETTE, type PaletteId } from './palette'
import { startLoop } from './core/loop'
import { GameState } from './core/state'
import { createPointerInput } from './input/pointer'
import { createGround } from './world/ground'
import { LineGlow } from './world/lineGlow'

// ---------------------------------------------------------------------------
// DOM & renderer
// ---------------------------------------------------------------------------

const canvas = document.getElementById('stage')
if (!(canvas instanceof HTMLCanvasElement)) {
  throw new Error('Line Racers: <canvas id="stage"> not found')
}

document.documentElement.style.backgroundColor = PALETTE.background
document.body.style.backgroundColor = PALETTE.background

const renderer = new THREE.WebGLRenderer({ canvas })
renderer.shadowMap.enabled = false
renderer.setClearColor(PALETTE.background, 1)

const scene = new THREE.Scene()

// ---------------------------------------------------------------------------
// Camera: fixed oblique rotation (Crossy-Road-style); only the frustum refits
// ---------------------------------------------------------------------------

const camera = new THREE.OrthographicCamera(
  -1,
  1,
  1,
  -1,
  config.camera.nearUnits,
  config.camera.farUnits,
)

/** Position the camera once, looking at the origin from the fixed pitch/yaw orbit. */
function placeCamera(): void {
  const pitch = THREE.MathUtils.degToRad(config.camera.pitchDeg)
  const yaw = THREE.MathUtils.degToRad(config.camera.yawDeg)
  const distance = config.camera.distanceUnits
  const horizontal = Math.cos(pitch) * distance
  camera.position.set(
    Math.sin(yaw) * horizontal,
    Math.sin(pitch) * distance,
    Math.cos(yaw) * horizontal,
  )
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
}

/**
 * Fit the orthographic frustum to the viewport so the LARGER viewport axis always spans
 * config.camera.viewUnits world units. Camera rotation/position are untouched, so the visible
 * ground area stays constant across resizes and orientation changes.
 */
function fitFrustum(width: number, height: number): void {
  const halfView = config.camera.viewUnits / 2
  const aspect = width / height
  if (aspect >= 1) {
    camera.left = -halfView
    camera.right = halfView
    camera.top = halfView / aspect
    camera.bottom = -halfView / aspect
  } else {
    camera.left = -halfView * aspect
    camera.right = halfView * aspect
    camera.top = halfView
    camera.bottom = -halfView
  }
  camera.updateProjectionMatrix()
}

placeCamera()

// ---------------------------------------------------------------------------
// Lights: fixed & cheap (ART.md §4) — hemisphere + one directional, no shadow maps
// ---------------------------------------------------------------------------

function addLightRig(target: THREE.Scene): void {
  target.add(
    new THREE.HemisphereLight(
      LIGHT_COLORS.hemisphereSky,
      LIGHT_COLORS.hemisphereGround,
      config.lighting.hemiIntensity,
    ),
  )

  // Directional light from the camera's upper-left: build the "towards the light" vector in
  // camera space (−x = left, +y = up, +z = towards the viewer) and rotate it into world space.
  const { left, up, towardCamera } = config.lighting.directionalFrom
  const towardLight = new THREE.Vector3(-left, up, towardCamera)
    .normalize()
    .applyQuaternion(camera.quaternion)

  const directional = new THREE.DirectionalLight(
    LIGHT_COLORS.directional,
    config.lighting.directionalIntensity,
  )
  directional.position.copy(towardLight).multiplyScalar(config.camera.distanceUnits)
  target.add(directional)
}

addLightRig(scene)

// ---------------------------------------------------------------------------
// World
// ---------------------------------------------------------------------------

scene.add(createGround())

// ---------------------------------------------------------------------------
// Dev-only test scene (M1): voxel-pool sculpture + moving ribbon + red-racer.
// Loaded through dynamic imports inside an import.meta.env.DEV guard, so the
// scene and the modules only it uses are tree-shaken out of production builds.
// ---------------------------------------------------------------------------

interface DevTestScene {
  update(stepSeconds: number): void
}

async function createDevTestScene(): Promise<DevTestScene> {
  const [{ VoxelPool }, { parseCarModel }, { buildCarMesh }, { RED_RACER }] = await Promise.all([
    import('./render/voxelRenderer'),
    import('./cars/model'),
    import('./cars/build'),
    import('./cars/models/red-racer'),
  ])

  const { sculpture, ribbon, racer } = config.dev.testScene

  // One instanced pool, one draw call — shared by the sculpture and the ribbon.
  const pool = new VoxelPool(config.voxelPoolCapacity)
  scene.add(pool.mesh)

  // Deterministic stepped-pyramid sculpture (pool voxels are addressed by their centres).
  const halfExtent = (sculpture.baseSideVoxels - 1) / 2
  for (let tier = 0; tier < sculpture.tiers; tier++) {
    const half = halfExtent - tier
    for (let dy = 0; dy < sculpture.tierHeightVoxels; dy++) {
      const y = tier * sculpture.tierHeightVoxels + dy
      for (let dz = -half; dz <= half; dz++) {
        for (let dx = -half; dx <= half; dx++) {
          const isRim = Math.abs(dx) === half || Math.abs(dz) === half
          const color: PaletteId = isRim
            ? tier % 2 === 0
              ? 'curbRed'
              : 'curbWhite'
            : (dx + dz + y) % 2 === 0
              ? 'asphaltA'
              : 'asphaltB'
          pool.add(sculpture.centerX + dx + 0.5, y + 0.5, sculpture.centerZ + dz + 0.5, color)
        }
      }
    }
  }

  // Moving ribbon: a ring of voxels on an orbit. Each spawn adds one ahead of the travelling
  // point and removes the oldest one behind it, reusing its pool slot.
  const stepAngle = ribbon.spacingUnits / ribbon.radiusUnits
  const ribbonLength = ribbon.lengthVoxels
  const ribbonHandles = new Int32Array(ribbonLength)
  let headAngle = 0
  let writeIndex = 0
  let arcAccumulator = 0
  let ribbonParity = 0

  function nextRibbonColor(): PaletteId {
    const color: PaletteId = ribbonParity === 0 ? 'curbRed' : 'curbWhite'
    ribbonParity ^= 1
    return color
  }

  function addRibbonVoxel(angle: number): number {
    return pool.add(
      ribbon.centerX + Math.cos(angle) * ribbon.radiusUnits,
      ribbon.heightUnits,
      ribbon.centerZ + Math.sin(angle) * ribbon.radiusUnits,
      nextRibbonColor(),
    )
  }

  // Pre-fill the trail behind the head (oldest first) so the ribbon starts at full length.
  for (let i = ribbonLength - 1; i >= 0; i--) {
    ribbonHandles[writeIndex] = addRibbonVoxel(headAngle - i * stepAngle)
    writeIndex = (writeIndex + 1) % ribbonLength
  }

  const ribbonLinearSpeed = ribbon.angularSpeedRadPerSec * ribbon.radiusUnits

  // Hero car: parsed bricks → one merged vertex-coloured mesh (bottom face at local y = 0).
  const bricks = parseCarModel(RED_RACER)
  if (bricks.length !== 146) {
    throw new Error(`red-racer: expected 146 bricks (ART.md §8), parsed ${bricks.length}`)
  }
  const car = buildCarMesh(bricks)
  car.position.set(racer.x, 0, racer.z)
  car.rotation.y = THREE.MathUtils.degToRad(racer.yawDeg)
  scene.add(car)

  return {
    update(stepSeconds: number): void {
      arcAccumulator += ribbonLinearSpeed * stepSeconds
      while (arcAccumulator >= ribbon.spacingUnits) {
        arcAccumulator -= ribbon.spacingUnits
        headAngle += stepAngle
        pool.remove(ribbonHandles[writeIndex])
        ribbonHandles[writeIndex] = addRibbonVoxel(headAngle)
        writeIndex = (writeIndex + 1) % ribbonLength
      }
    },
  }
}

let devTestScene: DevTestScene | null = null
if (import.meta.env.DEV && config.dev.testScene.enabled) {
  void createDevTestScene().then((testScene) => {
    devTestScene = testScene
  })
}

// ---------------------------------------------------------------------------
// CSS overlays: vignette (ART.md §6) + dev-only FPS/frame-time readout
// ---------------------------------------------------------------------------

function applyVignette(): void {
  const vignette = document.getElementById('vignette')
  if (!vignette) return
  const coreStop = `${Math.round(config.vignetteCoreStop * 100)}%`
  vignette.style.background =
    `radial-gradient(ellipse at center, transparent ${coreStop}, ${PALETTE.background} 100%)`
  vignette.style.opacity = String(config.vignetteStrength)
}

interface FpsOverlay {
  onFrame(): void
}

/** Dev-only overlay text, refreshed every config.dev.fpsOverlayIntervalMs (~2× per second). */
function createFpsOverlay(): FpsOverlay {
  const el = document.createElement('div')
  el.id = 'fps-overlay'
  el.style.color = PALETTE.chrome
  document.body.appendChild(el)

  let windowStart = performance.now()
  let frames = 0

  return {
    onFrame(): void {
      frames += 1
      const now = performance.now()
      const elapsedMs = now - windowStart
      if (elapsedMs < config.dev.fpsOverlayIntervalMs) return

      const fps = (frames * 1000) / elapsedMs
      const frameMs = elapsedMs / frames
      el.textContent = `${fps.toFixed(0)} fps · ${frameMs.toFixed(1)} ms`
      frames = 0
      windowStart = now
    },
  }
}

applyVignette()

// ---------------------------------------------------------------------------
// First-run hint (PLAN.md §12.1): faint HTML text shown in DRAW until the first
// stroke moves, then fades out permanently for the page session (back only on reload).
// ---------------------------------------------------------------------------

/** Returns a callback that permanently dismisses the hint (idempotent). */
function setupFirstRunHint(): () => void {
  const hint = document.getElementById('first-run-hint')
  if (!hint) return () => {}
  if (!config.showFirstRunHint) return () => {}
  hint.style.color = PALETTE.chrome
  hint.classList.add('visible')
  let dismissed = false
  return () => {
    if (dismissed) return
    dismissed = true
    hint.classList.remove('visible')
  }
}

// ---------------------------------------------------------------------------
// Resize: track the visual viewport (dvh-safe on iOS) + orientation changes
// ---------------------------------------------------------------------------

interface ViewportSize {
  width: number
  height: number
}

function readViewportSize(): ViewportSize {
  const vv = window.visualViewport
  const width = vv ? vv.width : window.innerWidth
  const height = vv ? vv.height : window.innerHeight
  return { width: Math.max(1, width), height: Math.max(1, height) }
}

function resize(): void {
  const { width, height } = readViewportSize()
  const dpr = Math.min(window.devicePixelRatio || 1, config.dprCap)
  renderer.setPixelRatio(dpr)
  renderer.setSize(width, height, true)
  fitFrustum(width, height)
}

window.addEventListener('resize', resize)
window.addEventListener('orientationchange', resize)
window.visualViewport?.addEventListener('resize', resize)

resize()

// ---------------------------------------------------------------------------
// Gameplay (M2): live glowing lines + DRAW state + pointer input
// ---------------------------------------------------------------------------

const lineGlow = new LineGlow()
scene.add(lineGlow.mesh)

const dismissFirstRunHint = setupFirstRunHint()
const gameState = new GameState(lineGlow, { onFirstStrokeMove: dismissFirstRunHint })
createPointerInput(canvas, camera, {
  onStrokeStart: (point) => gameState.onStrokeStart(point),
  onStrokeMove: (point) => gameState.onStrokeMove(point),
  onStrokeEnd: () => gameState.onStrokeEnd(),
})

// ---------------------------------------------------------------------------
// Loop: fixed-step simulation + render every animation frame
// ---------------------------------------------------------------------------

const fpsOverlay: FpsOverlay | null =
  import.meta.env.DEV && config.dev.showFpsOverlay ? createFpsOverlay() : null

startLoop({
  update: (stepSeconds) => {
    gameState.update(stepSeconds)
    // Dev-only M1 test scene animation (off by default since M2; never in production builds).
    devTestScene?.update(stepSeconds)
  },
  render: () => {
    renderer.render(scene, camera)
    fpsOverlay?.onFrame()
  },
})
