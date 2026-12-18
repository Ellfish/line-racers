import * as THREE from 'three'
import { config } from './config'
import { LIGHT_COLORS, PALETTE } from './palette'
import { CarSpawner } from './cars/spawn'
import { BurnoutSmoke } from './cars/burnout'
import { startLoop } from './core/loop'
import { GameState } from './core/state'
import { createKeyboardShortcuts } from './input/keyboard'
import { createPointerInput } from './input/pointer'
import { createTwoFingerTripleTap } from './input/touchGesture'
import { DebrisSystem } from './physics/debris'
import { createScoreCounters } from './ui/scoreCounters'
import type { DevMenu } from './ui/devMenu'
import { VoxelPool } from './render/voxelRenderer'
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
// Gameplay (M2–M4): live glowing lines → conditioned voxel roads → cars drop/bounce/rev
// ---------------------------------------------------------------------------

const lineGlow = new LineGlow()
scene.add(lineGlow.mesh)

// Round-wide road voxel pool (one instanced mesh, one draw call) owned by RoadBuilder via GameState.
const roadPool = new VoxelPool()
scene.add(roadPool.mesh)

// Race cars (M4): one merged mesh per car under a single scene-graph root.
const carSpawner = new CarSpawner()
scene.add(carSpawner.root)

// Crash debris (M7): one preallocated instanced pool shared by all crashes of the round.
const debris = new DebrisSystem()
scene.add(debris.mesh)

// Launch burnout smoke (§12.13): one small instanced pool shared by all cars of the round.
const burnoutSmoke = new BurnoutSmoke()
scene.add(burnoutSmoke.mesh)

const dismissFirstRunHint = setupFirstRunHint()
const gameState = new GameState(lineGlow, roadPool, carSpawner, debris, burnoutSmoke, {
  onFirstStrokeMove: dismissFirstRunHint,
})
createPointerInput(canvas, camera, {
  onStrokeStart: (point) => gameState.onStrokeStart(point),
  onStrokeMove: (point) => gameState.onStrokeMove(point),
  onStrokeEnd: () => gameState.onStrokeEnd(),
})
// Developer settings menu (§12.15): F1 or a two-finger triple tap. DEV builds only — the
// dynamic import keeps the menu module out of production bundles.
let devMenu: DevMenu | null = null
if (import.meta.env.DEV) {
  void import('./ui/devMenu').then((module) => {
    devMenu = module.createDevMenu()
    createTwoFingerTripleTap(() => devMenu?.toggle())
  })
}
createKeyboardShortcuts({
  onSkip: () => gameState.onSkipRequested(),
  onToggleDevMenu: () => devMenu?.toggle(),
})

// ---------------------------------------------------------------------------
// Loop: fixed-step simulation + render every animation frame
// ---------------------------------------------------------------------------

// Session score counters (M9, §12.7): "made it" / "crashed" at the top corners, accumulated
// across round resets; page reload starts a fresh session.
createScoreCounters()

const fpsOverlay: FpsOverlay | null =
  import.meta.env.DEV && config.dev.showFpsOverlay ? createFpsOverlay() : null

startLoop({
  update: (stepSeconds) => {
    gameState.update(stepSeconds)
  },
  render: () => {
    renderer.render(scene, camera)
    fpsOverlay?.onFrame()
  },
})
