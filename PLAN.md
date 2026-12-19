# Line Racers — Development Plan

> **Voxel-art browser toy:** draw lines → they become roads → voxel race cars drop on and race →
> collisions explode into tumbling bricks → everything resets. Repeat.
> 60fps on integrated graphics, minimal UI, no buttons.

**Original brief:** [`Prompt - game idea.txt`](./Prompt%20-%20game%20idea.txt) (committed verbatim with this plan).
**Art & asset rules:** [`ART.md`](./ART.md) — palette, voxel scale, car authoring format, and the v1 hero car.

**Decisions locked in during planning:**

| Decision | Choice |
|---|---|
| Build tooling | Vite + TypeScript (Node 24) |
| Crash physics | Custom lightweight brick ballistics (no physics library) |
| Sound | None in v1 (hooks reserved for a later milestone) |
| Every tunable | Single file: `src/config.ts` |
| Open questions | All 7 resolved — see §12 |

---

## 1. What we're building

A fullscreen, black-background, voxel-style toy racing game that runs in a browser on a laptop with
integrated graphics, on Android, and on iPhone. The whole game is one loop with no buttons:

1. **Draw lines** — hold mouse / drag finger; up to 3 strokes. Each finished stroke becomes a voxel road.
2. **Cars appear** — a voxel race car drops from above at the start of each road and revs (~2s total, no input).
3. **Drive** — cars accelerate along their road (slot-car physics: quick accel, max speed, slowdown in bends).
4. **Collide / Reach the end** — cars that cross paths at the same time crash into flying, tumbling bricks
   (bricks fade 3s after impact, over 0.3s). Cars that reach the end of their road continue straight and fade over 0.3s.
5. **End and reset** — when all cars are gone, roads fade, the state fully resets, back to drawing.

**Future (design hooks only, not built in v1):** persistent on-screen counters — cars that made it to
the end vs cars that have crashed — accumulated across resets.

---

## 2. Tech stack

| Layer | Choice | Why |
|---|---|---|
| Rendering | three.js (WebGL), HTML5 canvas | per brief |
| Language | TypeScript, strict mode | per brief |
| Build / dev | Vite (`npm run dev`, static `dist/` output) | fast, standard, deploys as pure static site (GitHub Pages-ready) |
| Physics | Custom: arc-length path following + brick ballistics | tiny, tunable, integrated-GPU friendly |
| Camera | Orthographic, fixed Crossy-Road-style oblique angle | no perspective distortion, trivial viewport fitting, no DOF |
| Post-processing | **None.** Vignette = CSS radial-gradient overlay | keeps fill rate and complexity low |
| Browser floor | Last 2 majors: Chrome, Edge, Firefox, Safari (macOS + iOS), Android Chrome | covers the target devices |

---

## 3. Architecture

```
src/
  main.ts                 bootstrap: canvas, camera, resize, game loop
  config.ts               ★ ALL tunables (flow timings, physics, road, camera, debris)
  core/
    loop.ts               fixed-timestep sim (60Hz accumulator) + rAF render, delta clamp, hidden-tab pause
    state.ts              game state machine (DRAW → SPAWN → DRIVE → RESET)
    events.ts             tiny pub/sub (carFinished, carCrashed) — hooks for future counters
    math.ts               frame-rate independent damping: a + (b−a)·(1 − e^(−dt/τ))
  input/
    pointer.ts            pointer events (mouse/touch/pen) → world-space stroke points
  path/
    stroke.ts             raw points → smoothed, arc-length-resampled polyline + curvature
  world/
    ground.ts             near-black subtle voxel-checker ground plane
    lineGlow.ts           the live "paint brush" glowing line (shader ribbon)
    roadBuilder.ts        polyline → voxel road (asphalt, red/white curbs, dashed centre line)
  cars/
    registry.ts           car model registry (data-driven; new car types = new data files)
    model.ts              brick data → merged geometry (1 draw call per car)
    carController.ts      per-car state machine + path following + speed model
  physics/
    debris.ts            crash bricks: pooled instanced mesh, gravity/bounce/spin, fade
  render/
    voxelRenderer.ts      instanced voxel pool with palette colours (roads, ground features)
    fades.ts              shared opacity-fade helper (roads, cars, debris)
```

**Data flow:**

```
pointer stroke ──▶ stroke.ts (polyline) ──▶ lineGlow.ts (live drawing)
                        │
                        └─▶ roadBuilder.ts (voxel road) ──▶ carController.ts (drop → rev → drive)
                                                              │
                          events: carCrashed / carFinished ◀──┤
                                                              ▼
                                                        debris.ts (crash animation)
```

**Rendering budget (integrated GPUs):** one box geometry everywhere. Ground = 1 mesh,
all road voxels = 1 `InstancedMesh`, live line = 1 shader mesh, each car = 1 merged geometry
(brick data doubles as debris spawn positions), debris = 1 pooled `InstancedMesh`.
**~7–10 draw calls total, no shadow maps, no post-processing, DPR capped.**

---

## 4. Game state machine

```
        ┌───────────────────────────────────────────────────────────┐
        ▼                                                           │
   ┌─────────┐   3 lines done (== maxLines)    ┌─────────────┐       │
   │  DRAW   │────────────────────────────────▶│   SPAWN     │       │
   │         │   OR idle ≥ timeout after ≥1    │ (drops+revs │       │
   │ lines ◀─┐│   line (timeout resets when   │  ~2s total) │       │
   └─────────┘│   a new stroke starts)        └──────┬──────┘       │
              │                                       ▼              │
              │                              ┌───────────────┐      │
              │        per car:              │     DRIVE      │      │
              │   DRIVING → CRASHED ─────────│ cars follow   │      │
              │            (3s tumble,       │ their roads   │      │
              │             0.3s fade)       └──────┬────────┘      │
              │   DRIVING → FINISHED ────────▶      │               │
              │            (straight off end,        ▼               │
              │             0.3s fade)        ALL CARS RESOLVED     │
              │                                     │               │
              └──────── roads fade, scene cleared ◀─┘
```

| State | Enter | Exit | Timing |
|---|---|---|---|
| `DRAW` | game start / after reset | `lines == maxLines` **or** idle ≥ `drawIdleTimeoutMs` with ≥1 line and no active stroke **or** spacebar pressed (§12.14) | open-ended; timer not armed at 0 lines |
| `SPAWN` | last road finished building | all cars revved or `spawnStepTotalMs` elapsed | ~2s [config] |
| `DRIVE` | spawn complete | every car is `CRASHED` (faded) or `FINISHED` (faded) | varies |
| `RESET` | all cars resolved | roads faded + scene cleared → `DRAW` | `roadFadeDurationMs` |

**Per-car substates:** `DROPPING` (fall + small bounce) → `REVVING` (jiggle, staggered) → `DRIVING`
→ `CRASHED` (debris tumble for `crashFadeDelayMs`, fade over `fadeOutDurationMs`) or
`FINISHED` (continue straight past road end, fade over `endFadeDurationMs`).

All damped/animated motion uses the exponential smoothing helper (`core/math.ts`), never raw lerp with
frame-dependent factors.

---

## 5. Core systems

### 5.1 Input & stroke capture

- Unified **Pointer Events** (mouse, touch, pen). Primary pointer only; extra simultaneous pointers ignored.
- Pointer → world: unproject through the orthographic camera onto the `y = 0` ground plane (exact with ortho).
- Raw points filtered by minimum move distance, then **Catmull-Rom smoothed and resampled at a fixed arc-length step**
  so the road and speed model get a clean polyline with curvature data, not raw mouse jitter.
- `pointerup`, `pointercancel`, or pointer leaving the window all end the stroke identically.
- Validation: below `strokeMinLengthUnits` → discarded (doesn't count as a line, timer unaffected);
  above `strokeMaxLengthUnits` → truncated at the cap (bounds voxel count & memory).
- **Path conditioning — forgiveness (§12.9):** after resampling, the polyline is smoothed along its arc
  length (`strokeSmoothWindowUnits`) and every turn tighter than `minTurnRadiusUnits` is relaxed up to
  that floor, endpoints anchored. Hand tremor (a young child's especially) must never create a
  crash-trap road; deliberately drawn sharp turns survive conditioning intact, so cornering risk stays
  a choice — and even a floored turn remains crash-capable at speed (§5.5).
- **Spacebar skip (§12.14):** pressing Space during `DRAW` with ≥1 road immediately requests the
  round end — cars drop and race once in-flight paving finishes. Mid-stroke, the stroke ends first
  (like lifting the pointer); with 0 roads or outside `DRAW` it does nothing. It also instantly
  resets a FINISHED round: in `DRIVE` once every car has crashed or completed (debris may still be
  settling) and during `FADE`, Space resets straight back to an empty `DRAW` — no debris hold, no
  road-fade wait. Desktop convenience — touch players keep using the idle timeout.
- **Developer settings menu (§12.15/§12.24):** F1 (desktop), a two-finger triple tap (touch) or a
  one-finger long-press (~600ms, touch fallback) opens a
  minimal panel of simple true/false toggles with a close button — v1 flags: `careenEnabled`
  (crash-free master switch), `brakeForCorners`, `centreDashEnabled`. Toggles are runtime-only
  (reset on reload); **available in ALL builds** — the user's tuning panel (§12.24); a full-screen
  backdrop blocks drawing while open.
- Input outside the `DRAW` state is ignored by the state machine.

### 5.2 Live "paint brush" line (the drawing itself)

- A flat ribbon mesh extruded along the sampled points, hovering just above the ground.
- Custom cheap shader: white core, soft rainbow (hue-shifted) glow at the edges, additive blending, subtle pulse.
- Grows point-by-point while dragging; the whole ribbon fades out when the road build animation takes over.

### 5.3 Stroke → road voxelization

- Walk the polyline; for each step stamp a **width-`roadWidthVoxels` row of grid cells** centred on the path
  (cells deduped in a `Map` so crossing/self-overlapping roads don't double-build or z-fight; a per-road
  micro y-offset handles any visual overlap).
- **Edge detail (smooth look):** each curb band rasterizes on a `roadEdgeSubvoxelUnits` (0.5)
  sub-lattice of 0.5 × 0.5 × 1 bricks following the true edge line — halving stair-stepping on
  diagonals and curves while the interior stays full 1 × 1 bricks. At crossings an interior cell
  supersedes curb sub-bricks inside it (a proper junction: asphalt runs through, curbs break).
- **Finish lines (§12.18):** the last `finishLineLengthUnits` (2) of every road stamps as a
  black/white checker band across the road's INTERIOR columns (between the curbs, like a painted
  finish line) — dashes stop where it begins, curbs continue alongside, and it paves in with the
  road's sweep. Interior cells sit inside the true edge envelope, so no brick pokes past the edge.
- Cell colouring rules: outermost column each side = **alternating red/white curb bricks** (by arc length);
  centre column = **dashed white line — OPTIONAL** (`centreDashEnabled`, off by default per §12.19:
  the centre is plain asphalt parity); interior = two dark asphalt shades (checker-ish for texture).
- **Build animation:** bricks pop/scale in staggered by distance along the path (whole build ≤ `roadBuildAnimMaxMs`),
  replacing the glow line — this is the "line turns into a road" moment.

### 5.4 Cars — data-driven models & the appear step

- A car type = one data file in the ASCII-layer format of [`ART.md`](./ART.md) (legend + layers,
  optional physics overrides, display name). Registered in `cars/registry.ts`. **Adding a future car
  type = adding a data file, zero engine changes.**
- v1 ships THREE car types (§12.20/§12.21, ART.md §8), dealt to roads from a per-round shuffle:
  `stock-car` (racing-blue NASCAR silhouette — recoloured from red, which blended with the curb
  red), a papaya `formula-one` (open-wheel: wide front wing, raised narrow nose, exposed wheels,
  double rear wing), and a leaf-green `rally-car` (tall cabin, white roof + scoop, nose light
  lamps, mudflaps). **No eyes, no facial features** — the McQueen archetype stays dropped (§12.8).
- Bricks build into one merged vertex-coloured geometry (1 draw call per car). Brick positions map 1:1 to
  debris spawn points for crashes.
- **Appear animation** (all inside `spawnStepTotalMs` ≈ 2s): each car drops from `carDropHeightUnits`
  with a small squash-bounce on landing, then a short revving jiggle (rapid small roll/scale wobble),
  staggered per car. No user input.

### 5.5 Driving — slot-car speed model (all in `config.ts`)

Arc-length parameter `s` along the car's polyline; heading from the tangent (damped, so bends have a hint of drift).

```
vLimit   = sqrt(maxLateralAccel * turnRadius)        // physical cornering limit
target   = min(maxSpeed, vLimit * bendSlowFactor)    // aim slightly under the limit
v       += clamp(target − v, −brakeAccel·dt, +accel·dt)   // brakes deliberately weak (§12.12)

CAREEN RISK — per step while driving (§12.12):
  ratio = v² / (maxLateralAccel · R_now)             // 1.0 = at the grip limit; R_now = tightest
                                                     // radius at the car's current position
  ratio > 1 → overspeedDist += v·dt   (reset to 0 otherwise)
  risk accrues only after overspeedDist ≥ careenMinSustainUnits
  P(careen this step) = 1 − e^(−careenSensitivityPerSec · (ratio − 1) · dt)
```

- Curvature for *braking* is measured on a **lookahead window** (`cornerLookaheadUnits`) so the car
  slows *before* the bend; the careen formula uses only the radius at the car's current position (O(1)).
- Brakes are deliberately weak (10% of the F1 pass, §12.12) — overshooting corners is common, and the
  careen formula decides the consequence: tighter bend × higher speed = more likely to fly off.
- The sustain gate (`careenMinSustainUnits`) protects single conditioned tremor kinks (§12.9) while
  genuinely drawn corners sustain long enough to be risky.
- Quick accel to `maxSpeed`, hold — every constant in `config.ts` for easy refinement.
- Bend-careen consequence (§12.17): slide off along the momentum tangent while spinning out into
  the corner's turn direction (asymptotic ≤ `careenMaxSpinRad` ≈ 120°, damped; §12.16), following
  the surface height (road top over road cells, ground elsewhere — like resting debris bricks),
  then fade. Collisions and debris hits (§5.7) are the explosive deaths.

### 5.6 Car–car collision detection

- Only cars **in motion** participate — `DRIVING`, or `FINISHED` and still coasting past the road
  end (§12.23); parked/spawning/careened/resolved cars never do (edge #18). Per frame each car tracks
  a swept segment (`prevPos → pos`); pairwise **segment-to-segment distance < `collisionDistanceUnits`**
  ⇒ simultaneous crash. (≤3 cars ⇒ ≤3 pairs.)
- Segment sweep makes it time-aware: two cars crossing the same point at *different* times pass cleanly —
  a near miss. Only same-moment occupancy crashes.
- Cap on complexity is inherent (max 3 cars), and debris ignores brick-vs-brick collisions (see 5.7),
  per the brief: a 60fps *approximation* beats an accurate stutter.

### 5.7 Crash → debris physics & fade

- On crash: car mesh hides instantly; its bricks spawn as **debris** in a preallocated instanced pool
  (no allocations at runtime, hard budget `debrisBrickBudget`). **Debris is an obstacle (§12.17):** a
  DRIVING car that comes within `debrisCollisionDistanceUnits` of a live brick explodes at it —
  pile-ups cascade, and a following car plowing into a settled pile detonates too.
- Each brick: `velocity = carVelocity · debrisInheritFactor + radial impulse from the crash point + upward bias`,
  plus random angular velocity. Integration: gravity, ground-plane bounce with restitution, ground friction,
  spin damping. **Bricks never collide with each other** — the cheap trick that keeps 400 tumbling bricks at 60fps.
- Timeline: bricks tumble for `crashFadeDelayMs` (3s), then all fade over `fadeOutDurationMs` (0.3s) and return to the pool.
- Multi-car pile-up: one shared pool, one fade timer started at the *last* crash in the group.
- Bend careens (§5.5) do NOT explode: the car slides off with its momentum (§12.16/§12.17). The
  explosive deaths are car-vs-car collisions (§5.6) and **cars driving into live debris (§12.17)**.
- Emits `carCrashed` / `carFinished` events — the score counters (M9) subscribe to these.

### 5.8 End of road, resolve & reset

- `FINISHED`: at path end the car continues straight along its final tangent at current speed and fades
  over `endFadeDurationMs` (0.3s), ignoring all roads.
- When every car is `CRASHED`-and-faded or `FINISHED`: roads fade (`roadFadeDurationMs`), scene clears,
  state returns to `DRAW` with everything reset.

### 5.9 Effects & scene dressing

- Subtle CSS vignette (fixed overlay, `vignetteStrength` in config).
- Near-black ground with a faint voxel-checker so motion is readable against the black background.
- `core/loop.ts`: fixed 60Hz sim accumulator + rAF render, delta clamped, pause when the tab is hidden
  (no physics fast-forward on return).

---

## 6. `src/config.ts` — defaults

Every brief-mandated tunable lives here (marked ●). Tune the game by editing numbers, never logic.

| Key | Default | Notes |
|---|---|---|
| ● `maxLines` | `3` | lines per round |
| ● `drawIdleTimeoutMs` | `3000` | only armed with ≥1 completed line; resets when a stroke starts |
| ● `spawnStepTotalMs` | `2000` | whole "cars appear" step |
| ● `crashFadeDelayMs` | `3000` | tumble time before debris fades |
| ● `fadeOutDurationMs` | `300` | debris fade duration |
| ● `endFadeDurationMs` | `300` | finished-car fade duration |
| ● `roadFadeDurationMs` | `300` | roads fade at reset |
| `carDropHeightUnits` | `40` | drop-in height |
| `carRevDurationMs` | `500` | per car, staggered |
| ● `accel` | `60 u/s²` | F1-style launch → 0 to max in ~1.1s (§12.11) |
| ● `maxSpeed` | `64 u/s` | crosses the visible field in ~1.7s |
| ● `maxLateralAccel` | `130 u/s²` | F1-style grip; gentle bends stay nearly flat-out |
| ● `brakeAccel` | `12 u/s²` | deliberately weak (10%, §12.12) — the careen formula handles overspeed |
| ● `bendSlowFactor` | `0.92` | target fraction of the cornering limit |
| ● `careenSensitivityPerSec` | `2.5` | careen risk rate per second of overspeed ratio (§12.12) |
| ● `careenMinSustainUnits` | `5` | sustained overspeed before risk accrues — tremor guard (§12.9) |
| ● `careenEnabled` | `true` | master switch for the careen formula — false = crash-free mode (§12.15) |
| ● `carMaxSlipRad` | `0.52` | max nose-slip vs the tangent while driving (~30°, §12.16) |
| ● `careenMaxSpinRad` | `2.1` | bend-careen spin-out asymptote (~120°, §12.16) — careens slide, not explode |
| ● `careenSpinTauMs` | `250` | spin-out exponential ease time constant |
| ● `careenSurfaceTauMs` | `120` | coast height damping: road top vs ground (§12.17) |
| ● `debrisCollisionDistanceUnits` | `3.0` | car-into-debris crash distance — pile-ups cascade (§12.17) |
| `cornerLookaheadUnits` | `10` | brakes *before* the corner; full-speed tight turns still overshoot (M7 crash material) |
| `collisionDistanceUnits` | `4.5` | centre-to-centre crash distance (car width 5) |
| `roadWidthVoxels` | `7` | odd width fits centre dashes; cars are 5 wide (ART.md §1) |
| `roadBuildAnimMaxMs` | `700` | line→road stagger cap |
| `curbPatternUnits` | `4` | red/white curb alternation length |
| `dashPatternUnits` | `3 on / 3 off` | centre dash pattern (only when enabled) |
| ● `centreDashEnabled` | `false` | centre dashes OFF by default (§12.19); toggleable in the dev menu |
| `roadStampStepUnits` | `0.4` | stamping sub-step; no outer-curb gaps at the radius floor |
| `roadEdgeSubvoxelUnits` | `0.5` | curb-band sub-voxel size; 1.0 reverts to full-brick edges |
| ● `finishLineLengthUnits` | `2` | black/white checker band at each road end (§12.18); 0 disables |
| `strokeMinLengthUnits` | `14` | shorter strokes discarded |
| `strokeMaxLengthUnits` | `1000` | longer strokes truncated |
| `strokeSampleStepUnits` | `1.0` | polyline resample resolution |
| ● `strokeSmoothWindowUnits` | `3` | arc-length smoothing window — tremor forgiveness (§12.9) |
| ● `minTurnRadiusUnits` | `3` | curvature floor; tighter kinks relaxed, deliberate turns untouched |
| `debrisBrickBudget` | `512` | hard cap across all crashes (3 cars × ≤160 bricks, ART.md §2) |
| `debrisInheritFactor` | `0.55` | momentum carried into bricks |
| `debrisRadialImpulse` | `10 ± rand` | explosion spread |
| `debrisGravity` | `60 u/s²` | gamey-heavy bricks |
| `debrisRestitution` | `0.35` | ground bounce |
| `camera` | pitch ~55°, yaw ~25°, ortho, ~110 ground-units across | fixed rotation |
| `dprCap` | `1.75` | big fill-rate win on phones |
| `vignetteStrength` | `0.35` | CSS overlay opacity |
| `groundChecker` | `true` | subtle motion reference on black |
| `showFirstRunHint` | `true` | faint "hold and drag to draw" hint in `DRAW`; fades on first stroke, returns only on page reload |

*(units: 1 voxel = 1 unit; all per-car-type values can also be overridden in each car model file)*

---

## 7. Performance strategy (integrated GPUs, 60fps minimum)

- **Draw calls ~7–10 total** (see §3). One box geometry, per-instance / vertex colours, Lambert-ish cheap lighting
  (hemisphere + one directional), **no shadow maps** — contact feel comes from the voxel aesthetic itself.
- **No post-processing.** Vignette is a CSS overlay; the glow line is one additive shader material.
- **DPR capped** (`dprCap`): on a 3× phone this cuts pixel count ~65%.
- **Pooling everywhere:** debris bricks preallocated; no per-frame object churn in hot loops (no GC hitches).
- **Fixed 60Hz sim + clamped delta + hidden-tab pause:** stable physics, no catch-up spikes.
- **Hard voxel caps:** `strokeMaxLengthUnits`, `debrisBrickBudget`.
- Dev-only FPS/frame-time overlay (toggle) present from M0 so every milestone gets measured.
- Acceptance per milestone: 60fps on integrated GPU with 3 max-length roads + a 3-car pile-up.

---

## 8. Devices & input

| Device | Handling |
|---|---|
| PC/Mac laptop (mouse/trackpad) | Pointer Events; right-click/scroll suppressed on canvas |
| Android (Chrome) + iPhone (Safari) | Touch via the same Pointer Events; `touch-action: none`; no double-tap zoom; pen works as mouse |
| Any viewport | Canvas tracks `visualViewport` (dvh-safe on iOS); ortho frustum refits on resize/orientation change, ground area constant |
| Both orientations | Supported (resolved §12.3): the ortho frustum refits automatically — portrait = narrower ground slice; no added complexity, lock to one later only if real-device testing demands it |
| Mobile testing during dev | `npm run dev -- --host` on LAN, open on phone |
| WebGL context lost (rare mobile) | v1: detect and auto-reload the page |

---

## 9. Milestones — each one ends runnable & testable

> Workflow: each milestone lands as small commits on `main`; tick its box here; include a "how to test" note
> in the commit. All planning questions are resolved (§12) — nothing ahead needs a new decision.

- [x] **M0 — Stage & shell** *(small)*
  Vite + TS + three.js; fullscreen black canvas; ortho Crossy-Road camera; subtle checker ground; CSS vignette;
  resize/orientation handling; fixed-step loop with dev FPS overlay.
  **Run & test:** `npm install && npm run dev` → black scene, correct angle on any window size, steady 60fps.

- [x] **M1 — Voxel engine** *(small)*
  Palette + instanced voxel pool; merged-geometry builder (the util cars will use).
  **Run & test:** 10,000-voxel test sculpture renders at 60fps; add/remove voxels works.

- [x] **M2 — Draw glowing lines** *(medium)*
  Pointer capture → smoothed polyline; live white-core/rainbow-glow brush ribbon; stroke validation
  (min/max length); `maxLines` + idle timeout logic (timeout just clears lines until M4 wires the next state);
  4th-stroke ignored; mid-stroke interrupt handled; **first-run hint** ("hold and drag to draw a line",
  §12.1) shows in `DRAW` until the first stroke begins, then fades permanently for the page session.
  **Run & test:** hint visible on load, gone after your first stroke; draw 1–3 glowing lines with mouse and
  (on a phone) touch; watch idle timeout clear them.

- [x] **M3 — Roads** *(medium)*
  Path conditioning (§5.1 forgiveness: smoothing + curvature floor, §12.9); polyline → voxel road
  (asphalt, red/white curbs, dashed centre); staggered pop-in build animation replacing the glow line;
  crossing/self-overlap dedupe; roads persist until reset; M1 test scene deleted.
  **Run & test:** draw shaky lines → smooth forgiving roads (no kink traps); draw a deliberate hairpin →
  the tight turn survives; cross two lines → clean merge; 3 roads or idle → fade + reset.

- [x] **M4 — Cars appear** *(medium)*
  Car registry + model format; `red-racer` (NASCAR-style stock car, ART.md §8); drop + bounce + revving,
  staggered within the ~2s step; `SPAWN` state wired after the 3rd line / timeout.
  **Run & test:** draw 1–3 lines → cars drop from above and rev at each start point; then idle (drive is next).

- [x] **M5 — Drive & the full solo loop** *(medium)*
  CarController: arc-length following, accel → max speed, bend slowdown (clamped, no crash yet);
  end-of-road straight + fade; all-resolved → roads fade → full reset to `DRAW`.
  **Run & test:** complete rounds end-to-end with one car and three cars; tune speed/cornering configs live.

- [x] **M6 — Collision detection** *(small/medium)*
  Swept pairwise segment check; time-aware (near misses pass); on detection both cars exit
  careen-style (momentum coast + spin + fade, §12.16, `carCrashed` emitted) — the same placeholder
  bend-careens use, so the whole flow is uniform until M7's debris replaces both.
  **Run & test:** crossing lines with near-simultaneous arrivals → both cars fly apart at the meeting
  point; offset timing (near miss) → no crash; three cars through one point → all three; rear-ending on
  the same road → crash within `collisionDistanceUnits`.

- [x] **M7 — Crash & debris — the money shot** *(large)*
  Debris pool + impulses + tumble + 3s/0.3s fade; multi-car pile-ups. Explosive deaths (§12.17):
  car-vs-car collisions AND cars driving into live debris (cascade pile-ups); bend careens keep
  the surface-following slide + spin + fade (§12.16/§12.17). `carCrashed`/`carFinished` events;
  the round waits for debris to settle before fading and resetting.
  M7's transient-brick machinery (smoke puffs, per-instance fades) also unlocks the launch burnout
  (ART.md §10) as a follow-up art pass.
  **Run & test:** engineer crossings and pile-ups; bricks retain car momentum, bounce, tumble, fade on cue.

- [x] **M8 — Polish & performance pass** *(medium)*
  Mobile input final pass; orientation/`visualViewport` edge cases; DPR cap audit; hidden-tab pause;
  draw-call/triangle audit; smoke test Chrome/Firefox/Safari desktop + iPhone/Android via LAN;
  final config sweep with everything tunable double-checked.
  **Run & test:** 60fps on the target integrated-GPU laptop and both phone classes.

- [x] **M9 — Score counters** *(small, hooks already in — built on user request)*
  Subscribe to `carCrashed`/`carFinished`; totals persist across resets; small translucent counters —
  top-left "made it", top-right "crashed" (§12.7) — out of the drawing area, pointer-events none.
  Session-scoped: a page reload starts a fresh count. `showScoreCounters` hides them.

---

## 10. Edge cases & v1 handling

| # | Case | v1 handling |
|---|---|---|
| 1 | Tap / near-zero-length stroke | Discarded: doesn't count as a line, timer unaffected |
| 2 | Very long stroke | Truncated at `strokeMaxLengthUnits` (bounds voxel count) |
| 3 | Closed loop / circle | Allowed — car laps once, exits straight at the stroke end, fades as normal |
| 4 | Scribble / sharp self-crossing | Conditioning (§5.1): tremor smoothed + curvature floor ⇒ forgiving road; deliberately drawn hairpins survive conditioning and stay crash-capable |
| 5 | Two roads crossing | Core feature — merged rendering, cars can collide there if simultaneous |
| 6 | Two roads drawn along the *same* path | Rendered merged; cars will crash almost immediately — accepted as emergent fun |
| 7 | 4th stroke when `maxLines` reached | Ignored silently (no feedback in v1) |
| 8 | Second finger / multi-touch | Ignored; primary pointer only |
| 9 | Stroke interrupted (cancel, pointer leaves window) | Treated as stroke end; validated normally |
| 10 | Drawing during non-`DRAW` states | Ignored by the state machine |
| 11 | Zero lines drawn | No timeout — game waits indefinitely for the first stroke |
| 12 | Timeout fires mid-stroke | Can't — timer suspends while a stroke is active, resets on stroke start |
| 13 | 3rd line drawn quickly | Cars appear immediately after its road build animation |
| 14 | Tab hidden mid-game | Sim pauses; no fast-forward catch-up on return |
| 15 | Cars cross the same point at different times | No crash (time-aware swept detection) — that's the near-miss fun |
| 16 | 3-car simultaneous pile-up | Pairwise detection, one shared debris budget, fade timer from the last crash |
| 17 | Car overspeed into a tight bend | Same brick-crash animation as collisions (from M7) |
| 18 | Crash during drop/rev | Impossible — only cars in motion (DRIVING, or FINISHED coasting — §12.23) participate in detection; parked/spawning/careened/resolved cars never do |
| 19 | One car still driving after others resolved | Game waits for it, then resets |
| 20 | Car passes road end while over another road | `FINISHED` ignores roads; straight + fade — but still collides with cars and debris on the way (§12.23) |
| 21 | Road voxels overlapping (crossing paths) | Grid-cell dedupe; per-road micro y-offset kills z-fighting |
| 22 | Window resize / phone orientation flip mid-game | Ortho frustum refits; ground area constant; game continues |
| 23 | High-DPR phone | DPR capped (`dprCap`) — fill-rate protection |
| 24 | iOS Safari chrome (address bar) resizes | Canvas tracks `visualViewport`/dvh, not `window.innerHeight` |
| 25 | Accidental zoom / double-tap / context menu | `touch-action: none`, gestures suppressed on canvas |
| 26 | WebGL context lost | Detected → auto-reload (v1 simplicity) |
| 27 | Sustained frame-budget overrun | First levers are config, not code: `debrisBrickBudget`, `roadWidthVoxels`, `dprCap` |
| 28 | Spacebar during DRAW | Skips the wait: ≥1 road → immediate round end (cars drop after paving finishes, ≤700ms); mid-stroke → stroke ends first; 0 roads or non-DRAW phases → ignored. **Extended (§12.14):** `DRIVE` with every car resolved or `FADE` → instant reset to an empty `DRAW` (debris hold/tumble and road-fade waits skipped); `SPAWN` and mid-race `DRIVE` stay no-ops |
| 29 | Dev settings menu open | Full-screen backdrop blocks drawing; toggles apply immediately at runtime and reset to file defaults on reload; available in ALL builds (§12.24) |
| 30 | Car runs into live debris | Explodes at that brick (§12.17) — the pile grows; only DRIVING cars are tested, never parked/faded/coasting ones |

---

## 11. Assumptions (flag anything you disagree with)

1. Ground is a flat, effectively infinite near-black plane (subtle checker); all roads sit on it at `y = 0`.
2. A car spawns at the **start** of a stroke (where drawing began), facing along the initial direction. One car per line.
3. Bend-overspeed crashes use the same brick explosion as car-vs-car crashes. *(confirmed — §12.2)*
4. Road width is fixed (5 voxels) — not derived from finger/mouse wobble. *(confirmed — §12.4)*
5. All roads sit at ground level (no bridges/overlaps in 3D); crossings are flat merges.
6. v1 has no persistence, no menu, no sound; the only on-screen text is the first-run hint (§12.1).
7. Vignette is a static CSS overlay; the "glow" is baked into the line shader — neither is post-processing.
8. `red-racer` has **no face** — it's a toy-like NASCAR-style stock car in the red palette (redesign recorded in §12.8).

## 12. Decisions — open questions resolved (planning round, Dec 2026)

| # | Question | Decision |
|---|---|---|
| 1 | First-run hint | **Yes.** A faint "hold and drag to draw a line" hint appears in `DRAW`; it fades permanently once the first stroke begins (returns only on a page reload). Config: `showFirstRunHint`. Landed in **M2**. |
| 2 | Overspeed into a bend | **Yes** — the full brick explosion, the same system as car-vs-car crashes (§5.5, §5.7). |
| 3 | Phone orientation | **Both** — near-free by design: the ortho camera already refits its frustum on resize/orientation change (portrait = narrower ground slice), so there is no code fork. Lock to one orientation later only if real-device testing turns up disproportionate complexity. |
| 4 | Road width | **Fixed**, never derived from stroke wobble. Width amended 5 → 7 voxels in the art pass (ART.md §1) so a 5-wide car fits with a brick of margin each side — the *fixedness* is unchanged. |
| 5 | Two roads drawn along the same path | **Keep** — the near-instant crash is emergent fun (edge case #6). |
| 6 | Very long strokes | **Truncate silently** at `strokeMaxLengthUnits` (edge case #2). |
| 7 | Score counters (M9) | **As proposed and built (M9, user request).** Small translucent counters: top-left "made it" (white), top-right "crashed" (curbRed) — accumulated across round resets, session-scoped. |
| 8 | Car character design | **Dropped.** No eyes or facial features — the McQueen-inspired archetype was cut after the first visual review; `red-racer` is now a toy-like NASCAR-style stock car, same red palette, slightly more bricks (128 → 146, ART.md §8). |
| 9 | Road forgiveness | **Required for young players.** Jerky input must never create punishing roads: every stroke is conditioned (arc-length smoothing + minimum-turn-radius floor, §5.1) so tremor can't build crash-traps. Deliberately drawn sharp turns must survive conditioning so high-speed crashes remain possible. The game is being designed for a 5-year-old learning the mouse. |
| 10 | Road edge smoothness | **Sub-voxel curbs.** Full-brick edges looked too jagged; each curb band now rasterizes at 0.5 sub-voxel resolution following the true edge line while interiors stay 1×1 (ART.md §1, PLAN.md §5.3). Config-revertible (`roadEdgeSubvoxelUnits`). |
| 11 | Car pace | **F1-style.** Much faster after first playtest: maxSpeed 28 → 64 u/s, launch 60 u/s², carbon-slam brakes 120 u/s², grip 130 u/s², lookahead 10u, heading τ 60ms. Gentle bends stay nearly flat-out; deliberately tight turns demand real braking — full-speed entries overshoot (clamp in M5, crash in M7). |
| 12 | Corner brakes & careen | **Weak brakes + careen formula.** After testing flat-out mode, brakes stay ON but at 10% power (12 u/s²) so corners are regularly overshot; the bend-crash logic is now probabilistic — ratio = v²/(grip·R) at the car's current position, a sustain gate (5u) that ignores conditioned tremor kinks (§12.9), then P(careen) per step scaling with (ratio − 1). Tighter × faster = more likely to fly off. M5 shows careens as coast-off-and-fade; M7 upgrades to the debris explosion. The careen formula runs in BOTH brake modes — disabling braking makes careens more likely, never impossible. |
| 13 | Launch burnout | **Planned (user note).** On launch from rest at the start of DRIVE: rear-wheel burnout — brief smoke puffs plus rubber strips on the road for a short section. Spec: ART.md §10; lands as a post-M7 art pass reusing M7's transient-brick machinery. |
| 14 | Spacebar skip | **Added (user, mid-tuning).** Space ends the draw-phase wait: whatever roads exist immediately advance to the car drop (an active stroke ends first, like lifting the pointer). Desktop convenience only — touch players keep using the idle timeout. **Extended (user):** Space also skips the END-of-round animations — in `DRIVE` with every car resolved (debris may still hold/tumble ~3.3s) and during `FADE`, it resets the round immediately. |
| 15 | Dev settings menu | **Added (user).** F1 (desktop/laptop), a two-finger triple tap (touch) or a one-finger long-press (~600ms hold) opens a minimal dev settings panel: simple true/false toggles plus a close button, nothing else — v1 flags: `careenEnabled` (new crash-free master switch, default on) and `brakeForCorners`. Toggles write runtime config directly (reset on reload); DEV builds only, tree-shaken from production. **Field test (Pixel 8, Firefox Android):** the two-finger triple tap is unreliable there (multi-touch pointer events — the pair never forms), so the pre-agreed long-press fallback shipped: hold one finger ~600ms without moving (~15px cancel threshold); a second finger defers to the triple tap. Both touch triggers stay live. |
| 16 | Careen spin-out | **Momentum + spin (user).** Flying off no longer departs perpendicular: the car slides along its momentum tangent (the segment it was following) while its nose spins into the corner's turn direction — rapid start, exponential ease, asymptotic ≤ ~120° (`careenMaxSpinRad`). A driving slip clamp (`carMaxSlipRad` ~30°) keeps the on-road nose tracking the path: at max-speed hairpins the raw damping lag reached 90°+, which was the true cause of the "sudden perpendicular" look. |
| 17 | Death kinds | **Split consequences (user).** Car-vs-car collisions and cars running into live debris explode into bricks — debris is an obstacle, so pile-ups cascade. Bend careens do NOT explode: they slide off with momentum + spin (§12.16) and follow the surface height (road top over road cells, ground elsewhere, damped `careenSurfaceTauMs`) like resting bricks — never falling through a road they cross. |
| 18 | Finish lines | **Added (user); refined.** The last 2 units of every road stamp as a black/white checker band (`black` + `white` by world-cell parity) across the road's INTERIOR — between the curbs, like a painted finish line. First cut spanned the full width incl. curb columns, which let single cubes poke past the true edge on diagonals; the interior-only band fixes that by construction. Dashes stop at the band; curbs continue alongside; paves in with the sweep. `finishLineLengthUnits` tunes it, 0 disables. |
| 19 | Centre dashes | **Off by default (user).** The dotted centreline is now optional — `centreDashEnabled: false`; the centre column stamps as plain asphalt parity. Toggleable at runtime in the dev settings menu (`centre dashes`). |
| 20 | Car roster | **Three types + recolour (user).** The stock car's red blended with the track's curb red → recoloured racing blue (`racingBlue` #2e6fdf + `racingBlueDark` #1c4a9e) and renamed red-racer → stock-car. Two new types designed: `formula-one` (papaya #ff7d2e / #c6581a — open-wheel: flush flat front edge, spine to the front axle (§12.22), exposed 3-long wheels, double rear wing, yellow helmet, 110 bricks) and `rally-car` (leafGreen + `rallyGreenDark` #39762f — boxy hatch: mudflaps, W-Y-W door panels, three nose light lamps, tall glass cabin, white roof with scoop + whip antenna, 126 bricks). Registry deals the three per road from a per-round shuffle (§12.21); debris worst case 382 ≤ 512. |
| 22 | F1 front end | **Horn removed (user, two passes).** Pass 1 flattened the wing (endplates removed); pass 2 pulled the front edge flush with the floor (no protruding tips) and shortened the spine to the front axle — the front now hugs the wheels with nothing sticking out. Length also standardized to the roster's 10 units (was 12). formula-one 123 → 121 → 115 → 110 bricks. |
| 23 | Post-end collisions | **Cars in motion always collide (user).** FINISHED cars coasting past their road ends now participate in car-vs-car and car-vs-debris detection — meeting anything disintegrates them at that point, mid-fade, via the standard crash pipeline. No timing changes: the debris hold/fade and round waits are untouched. Careened cars stay excluded (§12.17 — they are already crash exits). Counter semantics: a car that crashes after its line never counted as "made it". |
| 24 | Menu availability | **Ships in ALL builds (user report: F1/long-press 'not working').** Investigation: the code worked in dev, but the menu existed only in dev builds (and the long-lived dev server had died when the OpenCode server restarted) — anything else the user tested had no menu at all. Also fixed: the menu elements had no DOM ids (unreachable by tests/automation). The menu now ships in every build via static import (~2 KB); the FPS overlay remains dev-only. |
| 21 | Car deal order | **Randomised (user).** The three cars are dealt to the roads from a per-round Fisher–Yates shuffle at every round start (`shuffleCarOrder()` in the registry) — the blue car isn't always first, but a full three-road round still shows all three cars. No config keys; pure behaviour. |

Minimum stroke length stays at the proposed ≈14 units (taps discarded, edge case #1) — adopted by default, no objection raised.

---

## 13. Execution routing (multi-model workflow)

How the work is distributed across models. Phase 1 also stays available as fallback/reviewer.

| Phase | Model | Owns |
|---|---|---|
| 1 — plan & art | `opencode-go/glm-5.3` | PLAN.md, ART.md, architecture changes, diff reviews, debugging escalations, tricky math files if Phase 2 stalls |
| 2 — core prototype | `opencode-go/deepseek-v4.1-flash` | **M0–M7**, one milestone per session: numbers only from `config.ts`, no new dependencies, stop-and-ask instead of improvising |
| 3 — polish & shaders | `opencode-go/glm-5.3-flash` | **M8** + the art lift: brush-glow shader, road pop-in easing, drop/rev feel, baked voxel AO (ART.md §7), lighting balance, vignette |

Handoff rules:

- Every executor gets PLAN.md (plus ART.md for anything visual) as context; the milestone
  checkboxes and commits are the shared source of truth.
- **Any change to a `config.ts` value must name the key(s) and their old → new values** — in the
  commit message and in the report back to the user. The user tunes the game by these keys and
  needs to know exactly which dials moved.
- Phase 3 must **not** introduce a post-processing pipeline — effects stay in-material/CSS,
  and "AO" means baked vertex colour (ART.md §7).
- Any perf regression or cross-module bug escalates back to the Phase 1 model.
- Feel tuning (accel, bends, impulses) is done by editing `config.ts` directly — not by model iteration.
- If M9 is green-lit: counting logic is Phase-2 work, counter styling is Phase-3 work.

---

## Repo note

`origin/main` contained the repo-creation stub (a `LICENSE`). The plan commit was rebased onto it before the
first push, so history is linear and the LICENSE is preserved — nothing to do here; context for anyone
reading the log.
