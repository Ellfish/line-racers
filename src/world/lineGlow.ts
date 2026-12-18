import * as THREE from 'three'
import { config } from '../config'
import { LIGHT_COLORS } from '../palette'

/**
 * Live "paint brush" glowing lines (ART.md §5, PLAN.md §5.2).
 *
 * One mesh, one geometry, one ShaderMaterial for ALL strokes' ribbons (1 draw call). Buffers are
 * preallocated for config.maxLines + 2 stroke slots of up to the max-length sample count, so drawing
 * only updates typed arrays — no BufferGeometry / attribute allocations ever happen per pointer event.
 * Each slot has its own contiguous range of vertices and indices; unused index entries are zero
 * (degenerate triangles) so a single full-range draw call renders exactly the live ribbons.
 *
 * Shader (v2 design, ART.md §5): the stroke's BODY is a soft-edged white brush fill; the rainbow
 * exists ONLY as a thin bright band at the stroke's boundary (|side| ≈ 1) — the outline of the
 * brush stroke — with sharp twinkling white glints (sparkles) travelling along it, computed
 * in-shader from sine products with incommensurate frequencies (hue cycles by arc length plus a
 * slow time drift; HSL from config, not a palette entry). Additive blending; the last ~10% of the
 * ribbon width soft-cuts at the mesh boundary so the outline band never hard-clips.
 *
 * Painted caps (ART.md §5 Phase 3, M8): the stroke width tapers to a point over
 * config.brushGlow.taperUnits of arc length at BOTH ends (smoothstep — a rounded painted tip
 * rather than an extruded hard rectangle), and the brightness eases toward
 * config.brushGlow.taperBrightness at the very tip via a per-vertex aTaper attribute.
 *
 * Slot lifecycle: beginStroke() → syncStroke() while drawing → commitStroke() (persists) or
 * discardStroke() (fast fade). fadeAll() fades every ribbon (end-of-round placeholder) and calls
 * back once all have finished fading. update(stepSeconds) advances the shader clock and fades.
 */

const VERTEX_SHADER = /* glsl */ `
  attribute float aArc;
  attribute float aSide;
  attribute float aOpacity;
  attribute float aTaper;
  varying float vArc;
  varying float vSide;
  varying float vOpacity;
  varying float vTaper;

  void main() {
    vArc = aArc;
    vSide = aSide;
    vOpacity = aOpacity;
    vTaper = aTaper;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform vec3 uBodyColor;
  uniform float uSaturation;
  uniform float uLightness;
  uniform float uHueCyclesPerUnit;
  uniform float uHueDrift;
  uniform float uPulseSpeed;
  uniform float uPulseAmplitude;
  uniform float uPulseArcFrequency;
  uniform float uBodyWidth;
  uniform float uBodySoftness;
  uniform float uBodyIntensity;
  uniform float uOutlineInset;
  uniform float uOutlineWidth;
  uniform float uOutlineIntensity;
  uniform float uEdgeFade;
  uniform float uSparkleSharpness;
  uniform float uSparkleIntensity;
  uniform float uSparkleFreqA;
  uniform float uSparkleSpeedA;
  uniform float uSparkleFreqB;
  uniform float uSparkleSpeedB;
  uniform float uSparkleFreqC;
  uniform float uSparkleSpeedC;
  uniform float uSparkleFreqD;
  uniform float uSparkleSpeedD;
  uniform float uTaperBrightness;

  varying float vArc;
  varying float vSide;
  varying float vOpacity;
  varying float vTaper;

  // HSL (h in [0,1), s/l in [0,1]) -> RGB.
  vec3 hslToRgb(float h, float s, float l) {
    vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return l + s * (k - 0.5) * (1.0 - abs(2.0 * l - 1.0));
  }

  void main() {
    // d: 0 at the ribbon centreline, 1 at its outer edges.
    float d = clamp(abs(vSide), 0.0, 1.0);

    // Hue cycles by arc length with a slow time drift; rainbow is computed here (not a palette entry).
    float hue = fract(vArc * uHueCyclesPerUnit + uTime * uHueDrift);
    vec3 rainbow = hslToRgb(hue, uSaturation, uLightness);

    // White brush body: the stroke's FILL — solid to uBodyWidth, soft edge out to +uBodySoftness.
    // No rainbow in the interior.
    float body = (1.0 - smoothstep(uBodyWidth, uBodyWidth + uBodySoftness, d)) * uBodyIntensity;

    // Rainbow OUTLINE: a thin bright band hugging the stroke's boundary (|side| ~ 1), nothing
    // in the interior. The band centre sits just inside the edge (uOutlineInset).
    float band = smoothstep(1.0 - uOutlineInset - uOutlineWidth, 1.0 - uOutlineInset, d);

    // Soft final cutoff across the last uEdgeFade of the half-width: the band eases to 0 at the
    // mesh boundary instead of hard-clipping against the ribbon edge.
    float edgeCutoff = 1.0 - smoothstep(1.0 - uEdgeFade, 1.0, d);
    float outline = band * edgeCutoff;

    // Sparkle: sharp twinkling glints along the OUTLINE only. Products of two sine waves with
    // incommensurate frequencies/spacings give discrete bright dashes that shimmer and travel
    // along the line; two offset pairs keep the glitter organic.
    float s1 = sin(vArc * uSparkleFreqA + uTime * uSparkleSpeedA)
             * sin(vArc * uSparkleFreqB - uTime * uSparkleSpeedB);
    float s2 = sin(vArc * uSparkleFreqC - uTime * uSparkleSpeedC)
             * sin(vArc * uSparkleFreqD + uTime * uSparkleSpeedD);
    float sparkle =
      (pow(max(s1, 0.0), uSparkleSharpness) + pow(max(s2, 0.0), uSparkleSharpness))
      * uSparkleIntensity;

    // Subtle pulse travelling along the line (kept from v1; body + outline).
    float pulse = 1.0 + uPulseAmplitude * sin(uTime * uPulseSpeed - vArc * uPulseArcFrequency);

    // Painted cap: brightness eases toward uTaperBrightness at the tapered tips (vTaper 0 → tip).
    float brightness = mix(uTaperBrightness, 1.0, clamp(vTaper, 0.0, 1.0));

    vec3 color = uBodyColor * body
      + outline * (rainbow * uOutlineIntensity + uBodyColor * sparkle * 0.85);

    gl_FragColor = vec4(color * pulse * brightness * vOpacity, 1.0);
  }
`

/** Guards fixed-step floating-point drift so a fade finishes on its nominal step. */
const FADE_EPSILON_MS = 1e-6

interface StrokeSlot {
  inUse: boolean
  fading: boolean
  fadeRemainingMs: number
  fadeDurationMs: number
  opacity: number
  /** Number of sample points currently written (2 vertices each). */
  sampleCount: number
  /** Number of ribbon segments whose indices are currently live. */
  segmentsWritten: number
}

export class LineGlow {
  /** The single ribbon mesh — add to the scene. */
  readonly mesh: THREE.Mesh

  private readonly geometry: THREE.BufferGeometry
  private readonly material: THREE.ShaderMaterial
  private readonly slots: StrokeSlot[]
  private readonly maxSamples: number
  private readonly vertsPerSlot: number
  private readonly segsPerSlot: number
  private readonly halfWidth: number

  private readonly positions: Float32Array
  private readonly arcs: Float32Array
  private readonly opacities: Float32Array
  private readonly tapers: Float32Array
  private readonly indices: Uint16Array | Uint32Array
  private readonly positionAttr: THREE.BufferAttribute
  private readonly arcAttr: THREE.BufferAttribute
  private readonly opacityAttr: THREE.BufferAttribute
  private readonly taperAttr: THREE.BufferAttribute
  private readonly indexAttr: THREE.BufferAttribute
  /** Per-sample scratch for syncStroke (preallocated — zero per-event allocation). */
  private readonly scratchArcs: Float32Array
  private readonly scratchNx: Float32Array
  private readonly scratchNz: Float32Array

  private elapsedSeconds = 0
  private fadeAllPending = false
  private onFadeAllDone: (() => void) | null = null

  constructor() {
    this.halfWidth = config.brushWidthUnits / 2
    this.maxSamples = Math.floor(config.strokeMaxLengthUnits / config.strokeSampleStepUnits) + 2
    // maxLines persistent ribbons + 1 slot for the live stroke + 1 spare for a discarded ribbon fading out.
    const slotCount = config.maxLines + 2
    this.vertsPerSlot = this.maxSamples * 2
    this.segsPerSlot = this.maxSamples - 1
    const totalVerts = this.vertsPerSlot * slotCount
    const totalIndices = this.segsPerSlot * 6 * slotCount

    this.positions = new Float32Array(totalVerts * 3)
    this.arcs = new Float32Array(totalVerts)
    const sides = new Float32Array(totalVerts)
    this.opacities = new Float32Array(totalVerts)
    this.tapers = new Float32Array(totalVerts)
    this.scratchArcs = new Float32Array(this.maxSamples)
    this.scratchNx = new Float32Array(this.maxSamples)
    this.scratchNz = new Float32Array(this.maxSamples)
    this.indices =
      totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices)

    // Side coordinate across the ribbon is constant: each sample has 2 vertices, side -1 then +1.
    for (let slot = 0; slot < slotCount; slot++) {
      for (let i = 0; i < this.maxSamples; i++) {
        const v = slot * this.vertsPerSlot + i * 2
        sides[v] = -1
        sides[v + 1] = 1
      }
    }

    this.positionAttr = new THREE.BufferAttribute(this.positions, 3).setUsage(
      THREE.DynamicDrawUsage,
    )
    this.arcAttr = new THREE.BufferAttribute(this.arcs, 1).setUsage(THREE.DynamicDrawUsage)
    this.opacityAttr = new THREE.BufferAttribute(this.opacities, 1).setUsage(
      THREE.DynamicDrawUsage,
    )
    this.taperAttr = new THREE.BufferAttribute(this.tapers, 1).setUsage(THREE.DynamicDrawUsage)
    this.indexAttr = new THREE.BufferAttribute(this.indices, 1).setUsage(THREE.DynamicDrawUsage)

    this.geometry = new THREE.BufferGeometry()
    this.geometry.setAttribute('position', this.positionAttr)
    this.geometry.setAttribute('aArc', this.arcAttr)
    this.geometry.setAttribute('aSide', new THREE.BufferAttribute(sides, 1))
    this.geometry.setAttribute('aOpacity', this.opacityAttr)
    this.geometry.setAttribute('aTaper', this.taperAttr)
    this.geometry.setIndex(this.indexAttr)

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        // ART.md §5: the white body/outline base is #ffffff — the white entry exported by
        // palette.ts (no inline hex; palette.ts is frozen in M2).
        uBodyColor: { value: new THREE.Color(LIGHT_COLORS.directional) },
        uSaturation: { value: config.brushGlow.saturation },
        uLightness: { value: config.brushGlow.lightness },
        uHueCyclesPerUnit: { value: config.brushGlow.hueCyclesPerUnit },
        uHueDrift: { value: config.brushGlow.hueDriftCyclesPerSec },
        uPulseSpeed: { value: config.brushGlow.pulseSpeedRadPerSec },
        uPulseAmplitude: { value: config.brushGlow.pulseAmplitude },
        uPulseArcFrequency: { value: config.brushGlow.pulseArcFrequencyRadPerUnit },
        uBodyWidth: { value: config.brushGlow.bodyWidth },
        uBodySoftness: { value: config.brushGlow.bodySoftness },
        uBodyIntensity: { value: config.brushGlow.bodyIntensity },
        uOutlineInset: { value: config.brushGlow.outlineInset },
        uOutlineWidth: { value: config.brushGlow.outlineWidth },
        uOutlineIntensity: { value: config.brushGlow.outlineIntensity },
        uEdgeFade: { value: config.brushGlow.edgeFade },
        uSparkleSharpness: { value: config.brushGlow.sparkleSharpness },
        uSparkleIntensity: { value: config.brushGlow.sparkleIntensity },
        uSparkleFreqA: { value: config.brushGlow.sparkleFreqA },
        uSparkleSpeedA: { value: config.brushGlow.sparkleSpeedA },
        uSparkleFreqB: { value: config.brushGlow.sparkleFreqB },
        uSparkleSpeedB: { value: config.brushGlow.sparkleSpeedB },
        uSparkleFreqC: { value: config.brushGlow.sparkleFreqC },
        uSparkleSpeedC: { value: config.brushGlow.sparkleSpeedC },
        uSparkleFreqD: { value: config.brushGlow.sparkleFreqD },
        uSparkleSpeedD: { value: config.brushGlow.sparkleSpeedD },
        uTaperBrightness: { value: config.brushGlow.taperBrightness },
      },
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
    })

    this.mesh = new THREE.Mesh(this.geometry, this.material)
    // Ribbon geometry is rewritten in place — never let three cull it as a whole.
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 1

    this.slots = []
    for (let i = 0; i < slotCount; i++) {
      this.slots.push({
        inUse: false,
        fading: false,
        fadeRemainingMs: 0,
        fadeDurationMs: 0,
        opacity: 1,
        sampleCount: 0,
        segmentsWritten: 0,
      })
    }
  }

  /**
   * Reserve a slot for a new live stroke. Returns the slot handle, or null if every slot is in use
   * by a persistent/non-fading stroke (callers never draw more than maxLines + 1 at once).
   */
  beginStroke(): number | null {
    let chosen = -1
    for (let i = 0; i < this.slots.length; i++) {
      if (!this.slots[i].inUse) {
        chosen = i
        break
      }
    }
    if (chosen < 0) {
      // All slots busy: recycle the fading slot closest to finishing (a nearly gone discarded stub).
      let bestRemaining = Infinity
      for (let i = 0; i < this.slots.length; i++) {
        const slot = this.slots[i]
        if (slot.fading && slot.fadeRemainingMs < bestRemaining) {
          bestRemaining = slot.fadeRemainingMs
          chosen = i
        }
      }
      if (chosen < 0) return null
      this.releaseSlot(chosen)
    }
    const slot = this.slots[chosen]
    slot.inUse = true
    slot.fading = false
    slot.fadeRemainingMs = 0
    slot.fadeDurationMs = 0
    slot.opacity = 1
    slot.sampleCount = 0
    slot.segmentsWritten = 0
    return chosen
  }

  /**
   * Write/refresh the ribbon vertices for `points` (flat x,z pairs, `pointCount` points) in the slot.
   * `points` is append-only while a stroke is drawing, but samples may roll back by a point or two
   * when the provisional curve tail is re-finalized — the index buffer handles both directions.
   */
  syncStroke(handle: number, points: Float32Array, pointCount: number): void {
    const slot = this.slots[handle]
    if (!slot.inUse) return
    const count = Math.min(pointCount, this.maxSamples, Math.floor(points.length / 2))
    const vertexBase = handle * this.vertsPerSlot
    const height = config.brushGlow.heightUnits

    // Pass 1: arc length and unit normal per sample (preallocated scratch — no allocations).
    let arc = 0
    let prevX = 0
    let prevZ = 0
    for (let i = 0; i < count; i++) {
      const pi = i * 2
      const x = points[pi]
      const z = points[pi + 1]
      const nPrevX = i > 0 ? points[pi - 2] : x
      const nPrevZ = i > 0 ? points[pi - 1] : z
      const nNextX = i < count - 1 ? points[pi + 2] : x
      const nNextZ = i < count - 1 ? points[pi + 3] : z

      // Tangent from neighbours; normal is its perpendicular in the ground plane.
      let tx = nNextX - nPrevX
      let tz = nNextZ - nPrevZ
      const tLen = Math.hypot(tx, tz)
      if (tLen > 1e-6) {
        tx /= tLen
        tz /= tLen
      } else {
        tx = 1
        tz = 0
      }
      this.scratchNx[i] = -tz
      this.scratchNz[i] = tx

      if (i > 0) arc += Math.hypot(x - prevX, z - prevZ)
      prevX = x
      prevZ = z
      this.scratchArcs[i] = arc
    }
    const totalArc = arc

    // Pass 2: vertices with tapered painted caps (ART.md §5): the width eases to a point over
    // brushGlow.taperUnits of arc at each end (smoothstep — rounded painted tip), and the shader
    // eases the glow brightness toward taperBrightness via the aTaper attribute.
    const taperUnits = config.brushGlow.taperUnits
    for (let i = 0; i < count; i++) {
      const pi = i * 2
      const x = points[pi]
      const z = points[pi + 1]
      const arcHere = this.scratchArcs[i]
      const distToEnd = Math.min(arcHere, totalArc - arcHere)
      let taper = taperUnits > 0 && totalArc > 0 ? Math.min(1, distToEnd / taperUnits) : 1
      taper = taper * taper * (3 - 2 * taper) // smoothstep: soft, rounded painted cap
      const halfWidth = this.halfWidth * taper
      const offsetX = this.scratchNx[i] * halfWidth
      const offsetZ = this.scratchNz[i] * halfWidth

      const v0 = vertexBase + i * 2
      const p0 = v0 * 3
      this.positions[p0] = x - offsetX
      this.positions[p0 + 1] = height
      this.positions[p0 + 2] = z - offsetZ
      const p1 = p0 + 3
      this.positions[p1] = x + offsetX
      this.positions[p1 + 1] = height
      this.positions[p1 + 2] = z + offsetZ

      this.arcs[v0] = arcHere
      this.arcs[v0 + 1] = arcHere
      this.tapers[v0] = taper
      this.tapers[v0 + 1] = taper
      this.opacities[v0] = slot.opacity
      this.opacities[v0 + 1] = slot.opacity
    }

    this.positionAttr.needsUpdate = true
    this.arcAttr.needsUpdate = true
    this.taperAttr.needsUpdate = true
    this.opacityAttr.needsUpdate = true

    // Indices: only the changed tail of this slot's segment range is touched.
    const indexBase = handle * this.segsPerSlot * 6
    const oldSegments = slot.segmentsWritten
    const newSegments = Math.max(0, count - 1)
    let indexChanged = false

    if (newSegments < oldSegments) {
      // Rolled-back provisional samples: collapse the stale segments to degenerate (0, 0, 0).
      for (let seg = newSegments; seg < oldSegments; seg++) {
        const o = indexBase + seg * 6
        this.indices[o] = 0
        this.indices[o + 1] = 0
        this.indices[o + 2] = 0
        this.indices[o + 3] = 0
        this.indices[o + 4] = 0
        this.indices[o + 5] = 0
      }
      indexChanged = true
    }

    const startSeg = Math.min(oldSegments, newSegments)
    for (let seg = startSeg; seg < newSegments; seg++) {
      // Sample seg has vertices (left, right) at vertexBase + 2·seg, sample seg+1 follows.
      const l0 = vertexBase + seg * 2
      const o = indexBase + seg * 6
      this.indices[o] = l0
      this.indices[o + 1] = l0 + 1
      this.indices[o + 2] = l0 + 2
      this.indices[o + 3] = l0 + 1
      this.indices[o + 4] = l0 + 3
      this.indices[o + 5] = l0 + 2
      indexChanged = true
    }

    if (indexChanged) this.indexAttr.needsUpdate = true
    slot.segmentsWritten = newSegments
    slot.sampleCount = count
  }

  /** Mark a valid, completed stroke as persistent (stays lit until the round ends). */
  commitStroke(handle: number): void {
    const slot = this.slots[handle]
    if (!slot.inUse) return
    slot.fading = false
    slot.fadeRemainingMs = 0
    slot.fadeDurationMs = 0
    slot.opacity = 1
  }

  /** Discarded (too-short) stroke: fade its ribbon out quickly, then free the slot. */
  discardStroke(handle: number): void {
    const slot = this.slots[handle]
    if (!slot.inUse) return
    this.startFade(slot, config.discardedStrokeFadeMs)
  }

  /**
   * Fade every ribbon out over `durationMs` (end-of-round fade), then invoke `onDone` once all
   * slots are free. Ribbons already fading keep their remaining fade so nothing pops brighter.
   */
  fadeAll(durationMs: number, onDone: () => void): void {
    for (const slot of this.slots) {
      if (slot.inUse && !slot.fading) {
        this.startFade(slot, durationMs)
      }
    }
    this.fadeAllPending = true
    this.onFadeAllDone = onDone
  }

  /** Advance the shader clock and all fade animations by one fixed step. */
  update(stepSeconds: number): void {
    this.elapsedSeconds += stepSeconds
    this.material.uniforms.uTime.value = this.elapsedSeconds

    const dtMs = stepSeconds * 1000
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i]
      if (!slot.inUse || !slot.fading) continue

      slot.fadeRemainingMs = Math.max(0, slot.fadeRemainingMs - dtMs)
      if (slot.fadeRemainingMs <= FADE_EPSILON_MS) {
        this.releaseSlot(i)
      } else {
        slot.opacity = slot.fadeDurationMs > 0 ? slot.fadeRemainingMs / slot.fadeDurationMs : 0
        this.writeSlotOpacity(i, slot.opacity)
      }
    }

    if (this.fadeAllPending) {
      let anyInUse = false
      for (const slot of this.slots) {
        if (slot.inUse) {
          anyInUse = true
          break
        }
      }
      if (!anyInUse) {
        this.fadeAllPending = false
        const done = this.onFadeAllDone
        this.onFadeAllDone = null
        done?.()
      }
    }
  }

  private startFade(slot: StrokeSlot, durationMs: number): void {
    slot.fading = true
    slot.fadeDurationMs = durationMs
    slot.fadeRemainingMs = durationMs
  }

  /** Write the per-vertex opacity for every live vertex of the slot (fading ribbons). */
  private writeSlotOpacity(handle: number, opacity: number): void {
    const slot = this.slots[handle]
    const start = handle * this.vertsPerSlot
    const end = start + slot.sampleCount * 2
    for (let v = start; v < end; v++) {
      this.opacities[v] = opacity
    }
    this.opacityAttr.needsUpdate = true
  }

  /** Free a slot and collapse its live index range to degenerate triangles so it stops rendering. */
  private releaseSlot(handle: number): void {
    const slot = this.slots[handle]
    const indexBase = handle * this.segsPerSlot * 6
    const liveIndices = slot.segmentsWritten * 6
    if (liveIndices > 0) {
      this.indices.fill(0, indexBase, indexBase + liveIndices)
      this.indexAttr.needsUpdate = true
    }
    slot.inUse = false
    slot.fading = false
    slot.fadeRemainingMs = 0
    slot.fadeDurationMs = 0
    slot.opacity = 1
    slot.sampleCount = 0
    slot.segmentsWritten = 0
  }
}
