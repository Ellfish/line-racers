# Line Racers — Art & Asset Rules

Companion to [`PLAN.md`](./PLAN.md), produced in Phase 1. **Binding for Phase 2/3 executors: if a
visual question isn't answered here or in PLAN.md, stop and ask — don't improvise.**

## 1. Voxel scale & world geometry

- 1 voxel = 1 world unit. Every brick is a 1×1×1 box; everything is built from bricks.
- Ground plane at y = 0 (visual surface). **Road bricks occupy y 0→1** (top surface = 1).
- **Cars sit on roads:** car brick world y = 1 + authored y.
- Roads are **7 cells wide**: `curb | asphalt | asphalt | centre | asphalt | asphalt | curb`
  (the centre column is an OPTIONAL dashed line — `centreDashEnabled`, off by default §12.19 —
  otherwise plain asphalt; curbs on the outer columns).
- **Road edges are sub-voxel:** each outer curb band is rasterized on a `roadEdgeSubvoxelUnits`
  (0.5) sub-lattice — 0.5 × 0.5 × 1 bricks following the true ±3.5 edge line — while the road
  interior keeps full 1 × 1 bricks. Mixed voxel resolutions give the "detailed voxel" look
  (think Crossy Road grass edges) instead of staircase jaggies; total road width is unchanged.
- **Finish lines:** the last `finishLineLengthUnits` (2) of every road is a black-and-white
  checker band (palette `black` + `white`, world-cell parity) across the road's **interior
  columns, between the curbs** — a painted finish line. Dashes stop where it begins; the curb
  band continues alongside. Interior cells always sit inside the true ±3.5 edge envelope, so
  no brick ever pokes past the road edge (§12.18).
- Cars: footprint **5 wide × 10 long** (including tyres), **6 tall** — one brick of margin each side on a road.
- Ground checker cells are 2×2 units (`groundA` / `groundB`).

## 2. Car authoring format (the asset pipeline, v1)

A car type is **code**: one TS data file, parsed at load into bricks → merged vertex-coloured geometry
(1 draw call per car). Bricks map 1:1 to debris positions for crashes.

- **Canvas: 16 (x = forward) × 8 (y = up) × 8 (z = width).** The v1 car uses x 3..12, y 0..5, z 2..6.
- **Anchor:** the point (8, 0, 4.5) — the centre of a car's footprint on its bottom face — rides the
  path centreline; +x is the heading. Bricks are unit cubes spanning [x, x+1) × [y, y+1) × [z, z+1),
  so the builder subtracts the anchor from brick positions to centre a model on its path point.
- **Hard cap: 160 bricks per car** (debris budget `512` = 3 cars with headroom).
- v1 cars are authored by hand in this format. Future option (not v1): sketch in MagicaVoxel and paste
  through a tiny `.vox`→layers converter script. **Rejected: `.glb`/mesh imports** — merged boxes beat
  imported meshes for this style and would break the brick↔debris 1:1 mapping.

```ts
// src/cars/model.ts
export interface CarModel {
  id: string
  name: string
  /** char → palette id, used when parsing layers ('.' always = empty) */
  legend: Record<string, PaletteId>
  /** layers[y][z] = 16-char row string (x 0..15, left→right = forward); y 0..7, z 0..7 */
  layers: string[][]
  /** optional per-car overrides of the driving config (PLAN.md §6) */
  physics?: Partial<CarPhysics>
}
```

## 3. Colour palette — single source of truth (`src/palette.ts`)

| id | hex | used for |
|---|---|---|
| `background` | `#000000` | clear colour |
| `groundA` | `#0a0a0c` | ground checker A |
| `groundB` | `#0e0e11` | ground checker B |
| `asphaltA` | `#2b2b31` | road interior shade A |
| `asphaltB` | `#26262c` | road interior shade B |
| `curbRed` | `#c62828` | curbs, alternating by arc length |
| `curbWhite` | `#e6e6e6` | curbs |
| `dashWhite` | `#f4f4f4` | centre dashes |
| `racerRed` | `#e03c28` | hero car body |
| `racerRedDark` | `#8f1f16` | engine hump, deep shading |
| `black` | `#17171a` | tyres, pupils, mouth corners |
| `white` | `#f4f4f4` | eyes, badges, roundel |
| `glass` | `#a9d7e8` | windshield band |
| `chrome` | `#c9ccd1` | bumpers, wing, hub glints, exhaust |
| `yellow` | `#f5c542` | badge centres |
| `skyBlue` | `#3fa7e0` | future car types |
| `leafGreen` | `#58b849` | future car types |
| `smokeGrey` | `#8a8a90` | launch burnout smoke puffs (§10) |

**Rules**
- Flat colours only — vertex/instance colours, no textures, no per-brick gradients.
- No inline hex at call sites; every colour is a `PaletteId`.
- Gameplay-relevant elements (line, road dashes/curbs, cars) keep high contrast against the black
  background; scenery stays near-black.
- Future car types use existing palette entries; new colours are added only in `palette.ts`.

## 4. Lighting (fixed & cheap)

- `HemisphereLight` sky `#e8ecf2` / ground `#101014`, intensity 0.9.
- One `DirectionalLight` at 0.6, from the upper-left of the camera.
- No shadow maps, no tone-mapping fiddling (PLAN.md §7).

## 5. The paint-brush line

**v2 design (Phase 3 art pass):** the stroke's **body** is the white brush fill — a thick
(`brushWidthUnits` 5.5) soft-edged `#ffffff` band — and the rainbow exists ONLY as a thin bright
band at the stroke's **boundary** (|side| ≈ 1): the outline of the brush stroke, with sharp
twinkling white glints travelling along it (in-shader sparkles: `pow(sin·sin, sharpness)` products
with incommensurate arc/time frequencies — discrete dashes that shimmer and drift). This returns to
the original brief's wording: "Colour can be white but perhaps glowing a little around the edge in
rainbow colours". No rainbow in the interior.

- Hue cycling by arc length + slow time drift (HSL S 0.9 / L 0.6) — computed in-shader, NOT a
  palette entry.
- Additive blending, soft final ~10% width cutoff at the mesh boundary (the outline band never
  hard-clips), subtle travelling brightness pulse.
- One mesh / one material for all strokes (1 draw call); **round caps** at both stroke ends —
  TRUE half-discs of radius `brushGlow.taperUnits` (default half the brush width) extending PAST
  each endpoint: the ribbon runs at full width right up to the end and the cap is real fan
  geometry (the rim carries the outline, so the rainbow wraps the circular cap). No width
  narrowing, no tip dimming.
- Phase 2 shipped a simple version (white core + rainbow fill); Phase 3 v2 is the design above.

## 6. Vignette

- CSS radial gradient (black, transparent core ≈ 55% of radius), opacity = `vignetteStrength` (0.35).
  No post-processing pipeline anywhere (PLAN.md §7).

## 7. Baked voxel ambient occlusion (Phase 3)

- **No SSAO, no post-processing.** AO is baked into vertex colours when a geometry is built:
  any face with an adjacent neighbour brick is darkened **× 0.86**; downward-facing faces with a
  neighbour below **× 0.80**.
- One-time cost at build; zero runtime cost.

## 8. Hero asset — `red-racer` (v1's only car)

A clean, toy-like **stock car** (NASCAR / matchbox style, no face — decision §12.8): long red body
over dark-red rocker skirts and valances, splitter lip at the nose, chrome exhaust at the tail,
white door number panels with a red number bar on both flanks, a full-width raked glass band
(windshield, side windows, rear window), red roof with a white roof-number patch, dark-red rear
spoiler blade, chrome hub glints, and tiny wing mirrors. **146 bricks.**

Orientation: forward = **+x = the RIGHT end of each row string**. Nose (splitter, valance, grille,
hood) sits at high x; tail (exhaust, deck, spoiler blade) at low x. (The first draft of this model
had nose and tail reversed relative to the +x convention — fixed here.)

Legend: `R` racerRed · `r` racerRedDark · `K` black · `W` white · `G` glass · `C` chrome · `.` empty
Rows are z 0→7 (top→bottom); each row is x 0→15 (left→right = rear→front).

```text
y=0 — tyre bottoms + splitter lip
................
................
....KKK..KKK....        rear tyres x4–6, front tyres x9–11, at z2 & z6
............r...        splitter lip at the nose (x12, z3–5)
............r...
............r...
....KKK..KKK....
................

y=1 — lower body: rockers + valances, chrome exhaust, hub glints
................
................
....KKC..KKC....        tyre tops, chrome hub glint on the forward brick of each wheel
...rrrrrrrrrr...        dark-red rocker skirt line
...CRRRRRRRRr...        chrome exhaust at the tail (x3) · red sills · dark nose valance (x12)
...rrrrrrrrrr...
....KKC..KKC....
................

y=2 — beltline: door number panels, grille accent
................
................
................
...RRWrWRRRRR...        door panel W-r-W on the left flank (x5–7)
...RRRRRRRRRr...        grille accent at the nose centre (x12)
...RRWrWRRRRR...        right flank door panel
................
................

y=3 — shoulder: rear deck, full-width glass band, long hood
................
................
................
...RGGGGRRRRR...        deck (x3) · glass band (x4–7) · hood + fenders (x8–12)
...RGGGGRRRRR...
...RGGGGRRRRR...
................
................

y=4 — glass band top, spoiler blade, wing mirrors
................
................
.......R........        wing mirror (x7, z2)
...rGGGG........        spoiler blade at the tail (x3) · glass band top (x4–7)
...rGGGG........
...rGGGG........
.......R........        wing mirror (x7, z6)
................

y=5 — roof + roof number patch
................
................
................
....RRRR........
....RWWR........        white roof-number patch (x5–6, z4)
....RRRR........
................
................
```

**Acceptance:** parsing this model yields exactly **146 bricks** — assert it in a dev check.

Feature map: splitter lip `r` at (x12, y0, z3–5); nose valance `r` at (x12, y1); grille `r` at
(x12, y2, z4); exhaust `C` at (x3, y1, z4); door panels W-r-W at (x5–7, y2) on both flanks; glass
band `G` at (x4–7, y3–4); spoiler blade `r` at (x3, y4, z3–5); roof patch `W` at (x5–6, y5, z4);
mirrors `R` at (x7, y4, z2 & z6); hub glints `C` at (x6 & x11, y1, z2 & z6).

## 9. Recipe: adding a future car type

1. Copy `red-racer.ts` → new `id` / `name`; redraw layers within the canvas, palette, and 160-brick cap.
2. Register it in `cars/registry.ts`. Optionally override `physics`.
3. Done — no engine changes (PLAN.md §5.4).

## 10. Launch burnout — planned effect (post-M7 art pass, §12.13)

When a car launches from rest at the start of DRIVE, its rear wheels do a brief burnout:

- **Smoke**: a few small translucent grey puffs rising from behind the rear wheels, expanding and
  fading over ~0.4s with a slight per-wheel stagger. Transient instances (add a `smokeGrey`
  palette entry when this lands) — NOT permanent pool bricks.
- **Rubber**: dark strips laid on the road surface for the first few units of travel — thin flat
  bricks just above the road top (`black`), cleared with the round at reset. Needs a height option
  on the VoxelPool's instance scale (currently footprint-only) or a small dedicated decal mesh.
- Trigger: launch from rest ONLY (the DRIVE start); cars never re-burnout mid-round.
- Config: `burnoutDurationMs` (~450), `rubberLengthUnits` (~6).

Implementation rides on M7's transient-brick machinery (per-instance fades) — hence post-M7.

**Landed (Phase 3 art pass):** `src/cars/burnout.ts` (shared smoke mesh + per-car scheduling),
triggered by `CarController` construction (the launch), advanced from `update()`. Rubber rides
the road VoxelPool via `RoadBuilder.addSurfaceDecal` + the new `sizeY` option on
`VoxelPool.add`. Smoke = per-instance colour fading toward black with additive blending
(per-puff opacity is not supported on InstancedMesh). All tunables under `config.burnout`.
