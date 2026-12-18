/**
 * Every tunable in one place (PLAN.md §6). Tune the game by editing numbers here, never logic.
 * Milestones M0 ("Stage & shell"), M1 ("Voxel engine"), M2 ("Draw glowing lines"), M3 ("Roads"),
 * M4 ("Cars appear"), M5 ("Drive & the full solo loop"), M6 ("Collision detection") and
 * M7 ("Crash & debris").
 */
export const config = {
  /** Capacity of the dynamic instanced voxel pool (src/render/voxelRenderer.ts).
   *  Worst case is ~13 bricks/unit-length × 3 × 1000u ≈ 39k unique bricks, plus headroom. */
  voxelPoolCapacity: 48000,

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
  /** Ribbon width of the live paint-brush line (world units) — v2: much thicker brush body. */
  brushWidthUnits: 5.5,
  /** Fast fade-out of a discarded (too-short) stroke's ribbon (ms). */
  discardedStrokeFadeMs: 200,
  /** Roads/lines fade duration (ms) — used by the end-of-round fade (PLAN.md §5.8, §6). */
  roadFadeDurationMs: 300,
  /** Faint "hold and drag to draw a line" hint until the first stroke moves (PLAN.md §12.1). */
  showFirstRunHint: true,
  /** Session score counters (M9, §12.7): "made it" / "crashed" at the top corners, accumulated
   *  across round resets; false hides them entirely. */
  showScoreCounters: true,

  // --- Gameplay: voxel roads (M3, PLAN.md §5.1, §5.3, §6, §12.9) ------------------------------

  /** Road width in grid cells; must be odd so the centre dash column fits (ART.md §1: 7). */
  roadWidthVoxels: 7,
  /** Red/white curb alternation length along the road (world units of arc length). */
  curbPatternUnits: 4,
  /** Centre dash pattern along arc length (world units): dashWhite for `on`, asphalt for `off`. */
  dashPatternUnits: { on: 3, off: 3 },
  /** Centre dashes are OFF by default (§12.19) — the centre column is plain asphalt unless
   *  this is true. Runtime-toggleable in the dev settings menu. */
  centreDashEnabled: false,
  /** Cap for the staggered line→road paving animation (ms); the whole road completes within it. */
  roadBuildAnimMaxMs: 700,
  /** Paving frontier easing (M8): frontier = length × (1 − (1 − progress)^power) — starts brisk,
   *  settles gently. 1 = the old linear sweep; 3 = cubic ease-out. */
  roadBuildEasePower: 3,
  /** Arc-length sub-step for stamping road rows; no outer-curb gaps at the radius floor. */
  roadStampStepUnits: 0.4,
  /** Sub-voxel curb lattice (world units); 1.0 reverts to full-brick edges (ART.md §1). */
  roadEdgeSubvoxelUnits: 0.5,
  /** Finish line (§12.18): length of the black/white checker band at each road's end (world
   *  units); 0 disables. The band spans the road's interior between the curbs; dashes stop
   *  where it begins, curbs continue alongside. */
  finishLineLengthUnits: 4,
  /** Path conditioning forgiveness: arc-length Gaussian smoothing window (world units). */
  strokeSmoothWindowUnits: 3,
  /** Path conditioning forgiveness: minimum turn radius floor (world units); tighter turns are
   *  relaxed up to it, deliberate turns looser than it keep their real radius. */
  minTurnRadiusUnits: 3,

  // --- Gameplay: cars appear (M4, PLAN.md §4, §5.4, §6) --------------------------------------

  /** Whole "cars appear" step budget (ms): the last car finishes revving within it (PLAN.md §6). */
  spawnStepTotalMs: 2000,
  /** Delay between each car's drop start (ms); 0 = all cars drop together (the shipped default),
   *  ~450 restores the old turn-taking stagger (last car still finishes within spawnStepTotalMs). */
  carSpawnStaggerMs: 0,
  /** Height above the road surface a car drops in from (world units). */
  carDropHeightUnits: 40,
  /** DROPPING duration per car (ms): fall + landing squash-bounce. */
  carDropDurationMs: 600,
  /** Part of carDropDurationMs spent on the ground squash-bounce after touchdown (ms). */
  carDropBounceMs: 180,
  /** Damped-fall exponential smoothing time constant (ms): soft start, gravity-feel finish. */
  carDropSmoothTauMs: 35,
  /** Landing bounce: initial squash depth (fraction of car height, 0..1). */
  carSquashAmount: 0.18,
  /** Landing bounce: exponential decay time constant of the rebound envelope (ms). */
  carSquashDecayMs: 55,
  /** Landing bounce: oscillation cycles inside the bounce window (1.5 = squash + two rebounds). */
  carSquashCycles: 1.5,
  /** Landing bounce: sideways bulge per unit of vertical squash (squash-and-stretch, 0..1). */
  carSquashBulgeFactor: 0.35,
  /** Baked voxel ambient occlusion on car geometry (ART.md §7, M8): at build time, any brick face
   *  whose neighbour cell in the face's direction is occupied shades that face's vertex colours
   *  by neighbourShade; a DOWNWARD-facing face with a brick below shades by belowShade instead.
   *  Baked once into vertex colours — zero runtime cost, no post-processing. 1.0 = off (pre-M8). */
  carAo: {
    neighbourShade: 0.86,
    belowShade: 0.8,
  },
  /** REVVING duration per car (ms) — rapid small roll/rock wobble, then settled idle. */
  carRevDurationMs: 500,
  /** Rev wobble: peak roll about the car's forward axis (radians). */
  carRevRollRad: 0.06,
  /** Rev wobble: peak pitch about the car's side axis (radians). */
  carRevPitchRad: 0.025,
  /** Rev wobble: roll rock frequency (Hz); pitch and scale pulse run at twice this. */
  carRevFrequencyHz: 6,
  /** Rev wobble: peak fractional vertical scale pulse. */
  carRevScalePulse: 0.012,

  // --- Gameplay: driving (M5, PLAN.md §4, §5.5, §5.8, §6) ------------------------------------

  /** Foot-to-the-floor acceleration (u/s²) — F1-style launch: 0 → maxSpeed in ~1.0s (§12.11). */
  accel: 90,
  /** Flat-out speed on straights (u/s) — crosses the visible field in ~1.2s. */
  maxSpeed: 90,
  /** Lateral acceleration budget (u/s²): sets the cornering speed limit sqrt(maxLateralAccel · R).
   *  F1-style grip: gentle bends (R ≳ 15) stay nearly flat-out; tight turns demand real braking. */
  maxLateralAccel: 130,
  /** Target fraction of the cornering limit: the car aims slightly under vLimit. */
  bendSlowFactor: 0.92,
  /** Braking deceleration when entering bends (u/s²) — deliberately weak (10% of the F1 pass,
   *  §12.12): overshooting corners is common; the careen formula decides the consequence. */
  brakeAccel: 12,
  /** Curvature lookahead window ahead of the car (world units) — brakes BEFORE the corner. With
   *  weak brakes this is a gentle nudge; overspeed is punished by the careen formula instead. */
  cornerLookaheadUnits: 10,
  /** Careen formula (§12.12): risk rate per second of overspeed ratio above 1.0. Higher = cars
   *  fly off tight/fast corners more readily. */
  careenSensitivityPerSec: 1.15,
  /** Careen formula (§12.12): sustained overspeed distance (world units) before risk accrues.
   *  Protects single conditioned tremor kinks (§12.9); genuine drawn corners sustain longer. */
  careenMinSustainUnits: 5,
  /** Master switch for the careen formula (§12.15): false = cars never fly off bends — a
   *  crash-free mode (e.g. a gentle introduction for young players). */
  careenEnabled: true,
  /** Max nose-slip while driving (rad): the damped heading may lag the path tangent, but never
   *  more than this (~30°) — at extreme cornering rates the raw lag would exceed 90° (§12.16). */
  carMaxSlipRad: 0.52,
  /** Careen spin-out (§12.16): asymptotic total spin past the momentum direction (rad, ~120°).
   *  Bend careens slide + spin + fade — they do NOT explode (§12.17). */
  careenMaxSpinRad: 2.1,
  /** Careen spin-out (§12.16): exponential ease time constant (ms) — rapid start, eases off. */
  careenSpinTauMs: 250,
  /** Coast height damping (§12.17): careening/finished cars follow the surface (road top over
   *  road cells, ground elsewhere) with this time constant — sliding across the ground like
   *  resting debris bricks, never falling through a road they cross. */
  careenSurfaceTauMs: 120,
  /** Car-vs-live-debris crash distance (centre-to-brick, world units): a DRIVING car that comes
   *  this close to a live brick explodes too (§12.17) — pile-ups cascade. */
  debrisCollisionDistanceUnits: 3.0,
  /** FINISHED/CAREENED fade duration past the road end / careen (ms): coast + fade out. */
  endFadeDurationMs: 600,
  /** Heading smoothing time constant (ms): the nose lags the tangent a touch through bends. */
  carHeadingTauMs: 60,
  /** Bend SPEED management only (§12.12): true = weak brakes toward vLimit (10% power).
   *  false = no braking at all — pure flat-out. Either way the CAREEN formula is active:
   *  corners taken too fast still fly off (see careenSensitivityPerSec). */
  brakeForCorners: true,
  /** Car-vs-car collision distance (centre-to-centre, world units): cars are 5 wide including
   *  tyres, so swept segments closer than this crash both cars (PLAN.md §5.6, M6). */
  collisionDistanceUnits: 4.5,

  // --- Art: launch burnout (§12.13, ART.md §10) -----------------------------------------------

  /** Launch burnout (§12.13): brief rear-wheel smoke + rubber laid on the road when a car
   *  launches from rest (the DRIVE entry, all cars simultaneously). Launch-only — cars never
   *  re-burnout mid-round. */
  burnout: {
    /** Smoke duration from launch (ms); 0 disables the smoke half. */
    burnoutDurationMs: 450,
    /** Road length (world units) over which rubber strips are laid progressively; 0 disables
     *  the rubber half. Also capped by the road's own length. */
    rubberLengthUnits: 6,
    /** Wheel geometry shared by both halves (ART.md §8 red-racer): rear tyres at z2/z6 ⇒
     *  wheel tracks ±2 from the car's centreline; the rear axle sits ~3 units behind the
     *  anchor (smoke puff origin). */
    wheelTrackLateralUnits: 2,
    rearAxleLocalX: -3,
    smoke: {
      /** Puffs spawned per rear wheel across burnoutDurationMs. */
      puffsPerWheel: 4,
      /** Second wheel starts this much later (slight per-wheel stagger, ms). */
      perWheelStaggerMs: 90,
      /** Per-puff life (ms): rise + expand + fade. */
      puffLifeMs: 420,
      /** Upward puff speed (u/s). */
      puffRiseSpeedUnitsPerSec: 2.4,
      /** Random horizontal drift magnitude (u/s) per puff. */
      puffDriftUnitsPerSec: 0.6,
      /** Puff cube scale at birth, and at the end of its life. */
      puffStartScale: 0.35,
      puffEndScale: 1.5,
      /** Spawn height above the road top (world units). */
      puffSpawnHeightUnits: 0.35,
    },
    rubber: {
      /** Arc spacing between successive strip stamps (world units). Strips overlap because
       *  spacing < width, reading as one continuous strip along each wheel track. */
      stripSpacingUnits: 0.5,
      /** Strip footprint (square pad, world units). */
      stripWidthUnits: 0.8,
      /** Thin flat brick height (world units): with the gap below, strips span y 1.02 → 1.08
       *  just above the road top (road top y = 1). */
      stripHeightUnits: 0.06,
      /** Gap between the strip's bottom face and the road top (z-fighting guard). */
      stripBottomGapUnits: 0.02,
    },
  },

  // --- Gameplay: crash & debris (M7, PLAN.md §5.7, §6) --------------------------------------

  /** Tumble time (ms) before all live debris starts fading, counted from the LAST crash of a
   *  pile-up (one shared hold timer; a new crash resets it). */
  crashFadeDelayMs: 3000,
  /** Debris fade duration (ms): shared material opacity from 1 → 0, then the pool clears. */
  fadeOutDurationMs: 300,
  /** Hard cap on live debris bricks across all crashes of the round (3 cars × 146 = 438 ≤ 512). */
  debrisBrickBudget: 512,
  /** Fraction of the car's velocity inherited by each of its bricks at the crash moment. */
  debrisInheritFactor: 0.75,
  /** Base radial burst speed (u/s) away from the crash point, ±30% random per brick. */
  debrisRadialImpulse: 10,
  /** Upward launch speed (u/s) given to every brick at the crash moment. */
  debrisUpImpulse: 7,
  /** Downward acceleration on debris bricks (u/s²) — gamey-heavy snappy tumble. */
  debrisGravity: 50,
  /** Fraction of vertical impact speed returned on each ground bounce (0..1). */
  debrisRestitution: 0.35,
  /** Maximum initial spin rate (rad/s) about each brick's random fixed spin axis. */
  debrisSpinMaxRadPerSec: 12,

  /** Live paint-brush ribbon shader tunables (ART.md §5, v2 redesign).
   *  The stroke's BODY is a soft-edged white brush fill; the rainbow exists ONLY as a thin
   *  bright band at the stroke's boundary (the outline), with sharp twinkling white glints
   *  (sparkles) travelling along it. Hue/rainbow is computed in-shader, not a palette entry. */
  brushGlow: {
    /** Ribbon height above the ground surface (y = 0) — slightly above ground, no z-fighting. */
    heightUnits: 0.06,
    /** Round-cap radius (world units): a half-disc of this radius extends PAST each stroke end
     *  (the ribbon runs at full width right up to the end — the cap is geometry, not a width
     *  narrowing; default = half the brush width, a true semicircular end). 0 disables caps
     *  (hard rectangular ends). */
    taperUnits: 2.75,

    // --- white brush body (the stroke's fill) -----------------------------------------------
    /** White body is solid out to this fraction of the half-width. */
    bodyWidth: 0.66,
    /** White body soft edge: fades from bodyWidth to bodyWidth + bodySoftness. */
    bodySoftness: 0.18,
    /** White body brightness multiplier. */
    bodyIntensity: 1.0,

    // --- rainbow outline (thin bright band at the stroke's boundary) -------------------------
    /** Outline band centre sits this far inside the boundary (fraction of half-width, |side| ≤ 1).
     *  Keeping it just inside lets the boundary itself soft-clip instead of hard-cutting. */
    outlineInset: 0.1,
    /** Outline band inward rise width (fraction of half-width) — higher = thicker outline. */
    outlineWidth: 0.14,
    /** Outline brightness multiplier. */
    outlineIntensity: 1.15,
    /** Soft final cutoff: the last fraction of the half-width fades to 0 at the mesh boundary
     *  so the outline band never hard-clips against the ribbon edge. */
    edgeFade: 0.1,

    // --- sparkle (glitter along the outline only) --------------------------------------------
    /** Sparkle sharpness: pow exponent on the sine products — higher = sharper glints. */
    sparkleSharpness: 24,
    /** Sparkle brightness: peak white-glint multiplier over the base outline. */
    sparkleIntensity: 1.5,
    /** Sparkle waves: two incommensurate frequency (rad/unit of arc) / speed (rad/s) pairs.
     *  Each pair is a sin·sin product → discrete bright dashes that shimmer and travel
     *  along the outline; the two offsets keep the glitter organic. */
    sparkleFreqA: 1.7,
    sparkleSpeedA: 2.1,
    sparkleFreqB: 0.9,
    sparkleSpeedB: 1.3,
    sparkleFreqC: 2.9,
    sparkleSpeedC: 1.7,
    sparkleFreqD: 1.4,
    sparkleSpeedD: 2.6,

    // --- shared ------------------------------------------------------------------------------
    /** ART.md §5 edge rainbow HSL saturation / lightness. */
    saturation: 0.9,
    lightness: 0.6,
    /** Hue cycling along the line: hue cycles per world unit of arc length. */
    hueCyclesPerUnit: 0.05,
    /** Slow hue drift over time: cycles per second. */
    hueDriftCyclesPerSec: 0.08,
    /** Subtle brightness pulse (body + outline): angular speed (rad/s), amplitude (fraction),
     *  phase travel along arc (rad/unit). */
    pulseSpeedRadPerSec: 3.2,
    pulseAmplitude: 0.12,
    pulseArcFrequencyRadPerUnit: 0.35,
  },

  dev: {
    /** Show the dev-only FPS/frame-time overlay (also requires import.meta.env.DEV). */
    showFpsOverlay: true,
    /** How often the overlay text refreshes (ms) — 500 ≈ twice per second. */
    fpsOverlayIntervalMs: 500,
  },
} as const
