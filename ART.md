# Line Racers — Art & Asset Rules

Companion to [`PLAN.md`](./PLAN.md), produced in Phase 1. **Binding for Phase 2/3 executors: if a
visual question isn't answered here or in PLAN.md, stop and ask — don't improvise.**

## 1. Voxel scale & world geometry

- 1 voxel = 1 world unit. Every brick is a 1×1×1 box; everything is built from bricks.
- Ground plane at y = 0 (visual surface). **Road bricks occupy y 0→1** (top surface = 1).
- **Cars sit on roads:** car brick world y = 1 + authored y.
- Roads are **7 cells wide**: `curb | asphalt | asphalt | dash | asphalt | asphalt | curb`
  (centre dash on the path centreline, curbs on the outer columns).
- Cars: footprint **5 wide × 10 long** (including tyres), **5 tall** — one brick of margin each side on a road.
- Ground checker cells are 2×2 units (`groundA` / `groundB`).

## 2. Car authoring format (the asset pipeline, v1)

A car type is **code**: one TS data file, parsed at load into bricks → merged vertex-coloured geometry
(1 draw call per car). Bricks map 1:1 to debris positions for crashes.

- **Canvas: 16 (x = forward) × 8 (y = up) × 8 (z = width).** The v1 car uses x 3..12, y 0..4, z 2..6.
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

- Core `#ffffff`; edge glow = **hue cycling by arc length + slow time drift** (HSL S 0.9 / L 0.6),
  additive blending, soft falloff. The rainbow is computed in-shader — it is not a palette entry.
- Phase 2 ships a simple version; Phase 3 refines it to the full brush feel (the one shader where
  quality really matters).

## 6. Vignette

- CSS radial gradient (black, transparent core ≈ 55% of radius), opacity = `vignetteStrength` (0.35).
  No post-processing pipeline anywhere (PLAN.md §7).

## 7. Baked voxel ambient occlusion (Phase 3)

- **No SSAO, no post-processing.** AO is baked into vertex colours when a geometry is built:
  any face with an adjacent neighbour brick is darkened **× 0.86**; downward-facing faces with a
  neighbour below **× 0.80**.
- One-time cost at build; zero runtime cost.

## 8. Hero asset — `red-racer` (v1's only car)

An original, cartoonish racer *inspired by* the archetype, not a copy: wide grin on the nose, big eyes
sitting symmetrically over the front tyres (pupils looking forward), chrome bumpers, side badges, roof
roundel, chrome wing on a dark-red engine hump. **128 bricks.**

Legend: `R` racerRed · `r` racerRedDark · `K` black · `W` white · `G` glass · `C` chrome · `Y` yellow · `.` empty
Rows are z 0→7 (top→bottom); each row is x 0→15 (left→right = forward).

```text
y=0 — tyre bottoms
................
................
....KK....KK....        front tyres x4–5, rear x10–11, at z2 & z6
................
................
................
....KK....KK....
................

y=1 — chrome bumpers, body base, hub glints
................
................
....KC....KC....        tyre tops with a chrome hub glint forward on each wheel
...CRRRRRRRRC...        bumper | body | bumper
...CRRRRRRRRC...
...CRRRRRRRRC...
....KC....KC....
................

y=2 — mouth, side badges, exhaust
................
................
................
...KRRWYWRRRR...        nose grin K-W-K across z3–5; flank badge W-Y-W
...WRRRRRRRRC...        centre mouth brick; twin exhaust C at the tail
...KRRWYWRRRR...        right flank badge
................
................

y=3 — hood, eye bottoms, windshield, cab, engine hump
................
................
......W.........        left eye, outer column (over the front-left tyre)
...RRRWGGRRr....        hood | eye | windshield glass | cab | dark-red hump
...RRRRGGRRr....        red bridge between the eyes
...RRRWGGRRr....
......W.........        right eye, outer column (over the front-right tyre)
................

y=4 — eye tops + pupils, roof + roundel, wing
................
................
......W.........        left eye top
......KRRRRCC...        pupil | roof | chrome wing
......RRWYRCC...        bridge | roof roundel W-Y | wing
......KRRRRCC...        pupil | roof | wing
......W.........        right eye top
................
```

**Acceptance:** parsing this model yields exactly **128 bricks** — assert it in a dev check.

Feature map: eyes 2×2 at (x6, y3–4, z2–3 & z5–6), pupils at the inner-top; mouth K-W-K at (x3, y2);
badges W-Y-W at (x6–8, y2) on both flanks; roof roundel W-Y at (x8–9, y4, z4); wing `C` at
(x11–12, y4); engine hump `r` at (x11, y3); hub glints `C` at (x5 / x11, y1, z2 & z6).

## 9. Recipe: adding a future car type

1. Copy `red-racer.ts` → new `id` / `name`; redraw layers within the canvas, palette, and 160-brick cap.
2. Register it in `cars/registry.ts`. Optionally override `physics`.
3. Done — no engine changes (PLAN.md §5.4).
