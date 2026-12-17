import * as THREE from 'three'
import { config } from '../config'
import type { GroundPoint } from '../path/stroke'

export interface PointerStrokeCallbacks {
  /** Primary pointer went down on the canvas (stroke begins at this ground point). */
  onStrokeStart(point: GroundPoint): void
  /** Primary pointer moved at least config.strokeMinMoveUnits on the ground plane. */
  onStrokeMove(point: GroundPoint): void
  /** Stroke ended: pointerup, pointercancel, or the pointer left the window. */
  onStrokeEnd(): void
}

export interface PointerStrokeInput {
  dispose(): void
}

/**
 * Unified pointer capture for drawing (PLAN.md §5.1, edge cases #8, #9, #25).
 *
 * - Pointer Events cover mouse, touch and pen; only ONE primary pointer is tracked at a time —
 *   any second simultaneous pointer (extra finger, another device) is ignored.
 * - Client coordinates are unprojected through the orthographic camera onto the y = 0 ground plane
 *   with a THREE.Raycaster.
 * - Raw points are filtered by config.strokeMinMoveUnits before being emitted.
 * - pointerup, pointercancel and the pointer leaving the window all end the current stroke
 *   identically. Window blur / hidden tab also end it, so a stroke can never get stuck.
 * - Context menu, Safari gesture events and default pointer-down behaviour are suppressed on the
 *   canvas (`touch-action: none` is set in index.html).
 */
export function createPointerInput(
  canvas: HTMLCanvasElement,
  camera: THREE.Camera,
  callbacks: PointerStrokeCallbacks,
): PointerStrokeInput {
  const raycaster = new THREE.Raycaster()
  // Ground plane y = 0: normal (0, 1, 0), constant 0.
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  const ndc = new THREE.Vector2()
  const hit = new THREE.Vector3()
  const minMoveSquared = config.strokeMinMoveUnits * config.strokeMinMoveUnits

  /** Pointer currently owning the stroke (primary pointer id), or null when idle. */
  let activePointerId: number | null = null
  /** Last emitted ground position of the active stroke (for the min-move filter). */
  let lastX = 0
  let lastZ = 0

  /** Unproject a client-space position onto the y = 0 ground plane. Returns null if it misses. */
  function toGround(clientX: number, clientY: number): GroundPoint | null {
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    )
    raycaster.setFromCamera(ndc, camera)
    if (raycaster.ray.intersectPlane(groundPlane, hit) === null) return null
    return { x: hit.x, z: hit.z }
  }

  /** End the active stroke if `pointerId` owns it. */
  function endStroke(pointerId: number): void {
    if (activePointerId === null || pointerId !== activePointerId) return
    activePointerId = null
    callbacks.onStrokeEnd()
  }

  /** Unconditional end (window blur / hidden tab). */
  function endActiveStroke(): void {
    if (activePointerId === null) return
    activePointerId = null
    callbacks.onStrokeEnd()
  }

  function onPointerDown(event: PointerEvent): void {
    // One stroke at a time: a second simultaneous pointer (or a non-primary touch) is ignored.
    // Left mouse button / touch contact / pen tip only (button 0); right/middle click ignored.
    if (activePointerId !== null || !event.isPrimary || event.button !== 0) return
    const point = toGround(event.clientX, event.clientY)
    if (point === null) return
    // Suppress text selection / compatibility mouse events / native drag on the canvas.
    event.preventDefault()
    activePointerId = event.pointerId
    lastX = point.x
    lastZ = point.z
    callbacks.onStrokeStart(point)
  }

  function onPointerMove(event: PointerEvent): void {
    if (event.pointerId !== activePointerId) return
    const point = toGround(event.clientX, event.clientY)
    if (point === null) return
    const dx = point.x - lastX
    const dz = point.z - lastZ
    if (dx * dx + dz * dz < minMoveSquared) return
    lastX = point.x
    lastZ = point.z
    callbacks.onStrokeMove(point)
  }

  function onPointerUpOrCancel(event: PointerEvent): void {
    endStroke(event.pointerId)
  }

  /** Pointer leaving the root element = leaving the window: ends the stroke like pointerup. */
  function onPointerLeave(event: PointerEvent): void {
    endStroke(event.pointerId)
  }

  /** Fallback for browsers that signal leaving the window via pointerout with no related target. */
  function onPointerOut(event: PointerEvent): void {
    if (event.relatedTarget === null) endStroke(event.pointerId)
  }

  function onWindowBlur(): void {
    endActiveStroke()
  }

  function onVisibilityChange(): void {
    if (document.hidden) endActiveStroke()
  }

  function preventDefault(event: Event): void {
    event.preventDefault()
  }

  canvas.addEventListener('pointerdown', onPointerDown)
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUpOrCancel)
  window.addEventListener('pointercancel', onPointerUpOrCancel)
  window.addEventListener('pointerout', onPointerOut)
  document.documentElement.addEventListener('pointerleave', onPointerLeave)
  window.addEventListener('blur', onWindowBlur)
  document.addEventListener('visibilitychange', onVisibilityChange)
  // Suppress context menu and Safari gesture events on the canvas.
  canvas.addEventListener('contextmenu', preventDefault)
  canvas.addEventListener('gesturestart', preventDefault)
  canvas.addEventListener('gesturechange', preventDefault)
  canvas.addEventListener('gestureend', preventDefault)

  return {
    dispose(): void {
      canvas.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUpOrCancel)
      window.removeEventListener('pointercancel', onPointerUpOrCancel)
      window.removeEventListener('pointerout', onPointerOut)
      document.documentElement.removeEventListener('pointerleave', onPointerLeave)
      window.removeEventListener('blur', onWindowBlur)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      canvas.removeEventListener('contextmenu', preventDefault)
      canvas.removeEventListener('gesturestart', preventDefault)
      canvas.removeEventListener('gesturechange', preventDefault)
      canvas.removeEventListener('gestureend', preventDefault)
      endActiveStroke()
    },
  }
}
