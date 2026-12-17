/**
 * Every tunable in one place (PLAN.md §6). Tune the game by editing numbers here, never logic.
 * Milestones M0 ("Stage & shell"), M1 ("Voxel engine") and M2 ("Draw glowing lines").
 */
export const config = {
  /** Capacity of the dynamic instanced voxel pool (src/render/voxelRenderer.ts). */
  voxelPoolCapacity: 20000,

  camera: {
    /** Fixed tilt down from horizontal, in degrees. Never changes at runtime. */
    pitchDeg: 55,
    /** Fixed rotation around the vertical axis, in degrees. Never changes at runtime. */
    yawDeg: 25,
    /** World units spanned by the orthographic frustum across the LARGER viewport axis (~110). */
    viewUnits: 110,
    /** Distance from the look-at target (ortho: only needs to clear the scene). */
    distanceUnits: 120,
    nearUnits: 0.1,
    farUnits: 400,
  },

  /** Device-pixel-ratio cap — big fill-rate win on phones. */
  dprCap: 1.75,

  /** CSS vignette overlay opacity. */
  vignetteStrength: 0.35,
  /** Radius fraction of the vignette's transparent core (ART.md §6: ≈ 55%). */
  vignetteCoreStop: 0.55,

  /** Subtle near-black checker on the ground (false = uniform groundA). */
  groundChecker: true,
  ground: {
    /** Checker cell size in world units (ART.md §1: 2×2 cells). */
    checkerCellUnits: 2,
    /** Ground side length in world units; must be a multiple of checkerCellUnits.
     *  The worst-case visible ground footprint (square viewport) has a half-extent of
     *  ~0.765 × viewUnits (≈ 84 units), so this overfills the camera view comfortably. */
    extentUnits: 224,
    /** Ground box thickness; cell tops sit at y = 0. Ground cells are whole boxes, not 1×1 bricks. */
    thicknessUnits: 1,
  },

  lighting: {
    hemiIntensity: 0.9,
    directionalIntensity: 0.6,
    /** Direction the directional light comes FROM, in camera space:
     *  left (−x), up (+y), toward the camera (+z) → "upper-left of the camera". */
    directionalFrom: { left: 0.6, up: 0.8, towardCamera: 1 },
  },

  loop: {
    /** Fixed simulation rate (Hz). */
    simHz: 60,
    /** Maximum simulation steps per animation frame (catch-up cap). */
    maxCatchUpSteps: 5,
    /** Frame delta clamp (ms) before it is fed to the accumulator. */
    maxFrameDeltaMs: 250,
  },

  // --- Gameplay: draw glowing lines (M2, PLAN.md §4–§6) ---------------------------------------

  /** Lines per round. */
  maxLines: 3,
  /** Idle timeout in DRAW (ms) — armed only with ≥1 completed line and no active stroke. */
  drawIdleTimeoutMs: 3000,
  /** Strokes shorter than this total arc length are discarded (world units). */
  strokeMinLengthUnits: 14,
  /** Strokes longer than this are truncated at the cap (world units). */
  strokeMaxLengthUnits: 1000,
  /** Fixed arc-length resample step of the smoothed stroke polyline (world units). */
  strokeSampleStepUnits: 1.0,
  /** Pointer raw points closer than this to the previous emitted point are dropped (world units). */
  strokeMinMoveUnits: 0.5,
  /** Ribbon width of the live paint-brush line (world units). */
  brushWidthUnits: 2.5,
  /** Fast fade-out of a discarded (too-short) stroke's ribbon (ms). */
  discardedStrokeFadeMs: 200,
  /** Roads/lines fade duration (ms) — used by the end-of-round fade (PLAN.md §5.8, §6). */
  roadFadeDurationMs: 300,
  /** Faint "hold and drag to draw a line" hint until the first stroke moves (PLAN.md §12.1). */
  showFirstRunHint: true,

  /** Live paint-brush ribbon shader tunables (ART.md §5). Hue/rainbow is computed in-shader. */
  brushGlow: {
    /** Ribbon height above the ground surface (y = 0) — slightly above ground, no z-fighting. */
    heightUnits: 0.06,
    /** Fraction of the ribbon half-width where the white core is solid (0..1). */
    coreWidth: 0.34,
    /** Extra fraction of the half-width over which the core softens into the rainbow edge (0..1). */
    coreSoftness: 0.28,
    /** Edge falloff exponent across the ribbon: higher = glow tighter to the centre. */
    glowFalloff: 1.3,
    /** White-core brightness multiplier (ART.md §5 core colour is #ffffff, sourced from palette.ts). */
    coreIntensity: 1.0,
    /** Rainbow edge-glow brightness multiplier. */
    glowIntensity: 1.25,
    /** ART.md §5 edge glow HSL saturation / lightness. */
    saturation: 0.9,
    lightness: 0.6,
    /** Hue cycling along the line: hue cycles per world unit of arc length. */
    hueCyclesPerUnit: 0.05,
    /** Slow hue drift over time: cycles per second. */
    hueDriftCyclesPerSec: 0.08,
    /** Subtle brightness pulse: angular speed (rad/s), amplitude (fraction), phase travel along arc (rad/unit). */
    pulseSpeedRadPerSec: 3.2,
    pulseAmplitude: 0.12,
    pulseArcFrequencyRadPerUnit: 0.35,
  },

  dev: {
    /** Show the dev-only FPS/frame-time overlay (also requires import.meta.env.DEV). */
    showFpsOverlay: true,
    /** How often the overlay text refreshes (ms) — 500 ≈ twice per second. */
    fpsOverlayIntervalMs: 500,
    /** M1 dev-only test scene (also requires import.meta.env.DEV; never in production builds).
     *  Off by default since M2 — the real drawing gameplay is live. Code kept for M3 to delete. */
    testScene: {
      enabled: false,
      /** Deterministic stepped-pyramid sculpture: odd base side, tiers shrink by 2 cells each
       *  (29 → 27 → 25 → 23 → 21), each tier tierHeightVoxels tall → 9,495 voxels. */
      sculpture: {
        baseSideVoxels: 29,
        tiers: 5,
        tierHeightVoxels: 3,
        /** Centre cell (x, z) of the pyramid footprint. */
        centerX: -29,
        centerZ: 14,
      },
      /** Moving ribbon: voxels added ahead of a travelling point, removed behind it. */
      ribbon: {
        centerX: 0,
        centerZ: 0,
        radiusUnits: 10,
        /** Voxel centre height above the ground (0.5 = brick resting on the ground). */
        heightUnits: 0.5,
        /** Angular speed around the orbit (rad/s). */
        angularSpeedRadPerSec: 0.7,
        /** Arc distance between consecutive voxels (world units). */
        spacingUnits: 1,
        /** Number of voxels kept alive on the ribbon. */
        lengthVoxels: 44,
      },
      /** Hero car parked via the merged-geometry builder. */
      racer: {
        x: 0,
        z: 0,
        /** Yaw around the vertical axis, in degrees (0 = nose along +x). */
        yawDeg: 0,
      },
    },
  },
} as const
