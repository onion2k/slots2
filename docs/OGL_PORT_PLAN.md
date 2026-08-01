# Port the renderer from three.js to OGL — execution plan

You are replacing the 3D renderer of this slot machine game. The game rules,
HUD, audio and round flow **do not change**. Only the files under `src/render/`
change, plus `package.json` and `vite.config.js`.

Work through the steps in order. **Do not skip the verification at the end of
each step.** Commit after each step so you can go back if something breaks.

---

## 0. Before you start — read this section fully

### Why we are doing this

three.js is 585 kB of the 634 kB bundle. A working prototype in `prototype/ogl/`
already proves OGL can render this game at ~84 kB. Your job is to finish that
prototype into the real renderer.

### The five traps

These have already caused five separate bugs in this project. **All of them fail
silently — nothing throws, and the screen still shows something plausible.**
Re-read this list whenever something looks wrong.

| # | Trap | Rule |
|---|------|------|
| 1 | OGL **silently ignores** array uniforms given as `Float32Array` | Array uniforms MUST be plain JS `Array`. `[[r,g,b],[r,g,b]]` for `vec3[]`, `[1,2,3]` for `float[]`. Never `new Float32Array(...)`. |
| 2 | Triangle winding decides face culling, **not** your normal attribute | Every triangle must be counter-clockwise seen from outside. Verify with `npm run check:geometry`. |
| 3 | Colour space | Material and clear colours are sRGB hex. Always pass them through `srgbToLinear()` before they reach a shader. The scene renders in **linear HDR**; tone mapping and sRGB conversion happen only in the bloom composite pass. |
| 4 | Canvas sizing | OGL's `renderer.setSize()` writes inline `style.width/height`. Reading `canvas.clientWidth` afterwards returns OGL's value, not the CSS size. **Always size from `window.innerWidth` / `window.innerHeight`.** |
| 5 | Framebuffer state | Never call `gl.bindFramebuffer()` directly. It desyncs OGL's internal state cache and later renders go to the wrong target. Let OGL manage it. |

### Console rule

**Set the browser console to show `warn`, not just `error`.** OGL warns instead
of throwing. Trap #1 prints `Active uniform uPointColor[0] has not been supplied`
and is otherwise invisible. If you ever see "Active uniform ... has not been
supplied", you have hit trap #1.

### Files you must NOT change

- `src/game/` (rules, RNG, symbol data) — no 3D code in here
- `src/ui/hud.js`
- `src/audio.js`
- `src/main.js` — **see step 6; if you did the port right this file needs zero changes**
- `src/render/font5x7.js` — pure data, no three.js

### Reference material

- `prototype/ogl/` — the working prototype. Copy from it liberally.
- Open two browser tabs to compare: `http://localhost:5178/` (three version) and
  `http://localhost:5178/prototype.html` (OGL prototype).
- Start the dev server with the preview tool, config name `tiny-slots`. Do not
  run `npm run dev` in a terminal.

---

## 1. Move the prototype modules into `src/render/ogl/`

### Do

```bash
mkdir -p src/render/ogl
git mv prototype/ogl/geometry.js src/render/ogl/geometry.js
git mv prototype/ogl/lighting.js src/render/ogl/lighting.js
git mv prototype/ogl/bloom.js    src/render/ogl/bloom.js
git mv prototype/ogl/symbols.js  src/render/ogl/symbols.js
```

Then fix the import paths that changed depth:

- In `src/render/ogl/symbols.js`, change `'../../src/game/symbols.js'` to `'../../game/symbols.js'`.
- In `scripts/check-geometry.js`, change `'../prototype/ogl/geometry.js'` to `'../src/render/ogl/geometry.js'`.

Leave `prototype/ogl/main.js` and `prototype.html` alone for now — they are your
working reference. You delete them in step 7.

### Add a `box` generator

`src/render/ogl/geometry.js` has no plain box. Add one (the cabinet needs it):

```js
/** Axis-aligned box, flat shaded. */
export function box(w = 1, h = 1, d = 1) {
  return roundedBox(w, h, d, 0.0001, 1, { size: 0, thickness: 0, segments: 1 });
}
```

### Verify

```bash
npm run check:geometry
```

Every line must say `ok`, and the last line must be
`all geometry correctly oriented`. Then add `box` to the checked list in
`scripts/check-geometry.js` and run it again.

**Commit:** `Port: move OGL prototype modules into src/render/ogl`

---

## 2. Port the reel drum → `src/render/ogl/reel.js`

Replace `src/render/reel.js`. Read the old file first — you are translating it,
not redesigning it. All the maths, timings and easing functions stay **exactly**
the same. Only the graphics API changes.

### Required public API (main.js and stage.js call these)

| Member | Type | Notes |
|---|---|---|
| `CELL_HEIGHT` | export const `0.84` | keep the value |
| `REEL_WIDTH` | export const `1.12` | keep the value |
| `new Reel(gl, index, material)` | constructor | takes `gl` and a material factory now |
| `.group` | OGL `Transform` | stage parents this into the scene |
| `.radius` | number | `(32 * CELL_HEIGHT) / (2 * Math.PI)` |
| `.spinning` | boolean | |
| `.stop` | number | current strip index at centre row |
| `.isIdle` | getter → boolean | `!this.spinning` |
| `.setStop(stop)` | method | snap instantly |
| `.spinTo(stop, { delay, duration })` | method | seconds, not ms |
| `.nudge(duration = 0.34)` | method | |
| `.update(dt)` | method | dt in seconds |
| `.meshAtRow(row)` | method | returns the symbol Transform for row 0/1/2 |
| `.cells` | array of `Transform` | one per strip index |

### Translation table

| three | OGL |
|---|---|
| `new THREE.Group()` | `new Transform()` |
| `obj.add(child)` | `child.setParent(obj)` |
| `new THREE.Mesh(geo, mat)` | `new Mesh(gl, { geometry, program })` |
| `new THREE.CylinderGeometry(r, r, h, 48)` | `new Geometry(gl, cylinder(r, r, h, 48))` |
| `new THREE.TorusGeometry(r, t, 8, 56)` | `new Geometry(gl, torus(r, t, 8, 56))` |
| `new THREE.BoxGeometry(w, h, d)` | `new Geometry(gl, box(w, h, d))` |
| `new THREE.PlaneGeometry(w, h)` | `new Geometry(gl, plane(w, h))` |
| `new THREE.MeshStandardMaterial({...})` | `material({ color, emissive, emissiveIntensity, metalness, roughness, opacity })` |

`material` is the function returned by `createMaterialCache(gl, lightUniforms)`
in `src/render/ogl/symbols.js`. Stage creates it once and passes it in.

### Keep exactly as-is

- `_cullCells()` and `visibleArc = step * 3.5`
- `easeSettle` and `easeInOut`
- The three-phase spin (`rampIn` / `cruise` / `settle`) and all its numbers
- Shared geometry/material caching — do not create geometry per cell

### Verify

Geometry check still passes, then in the browser console on the OGL prototype
page confirm the drum still shows 7 visible cells:

```js
window.oglSpike.visibleCells()   // must be 7
```

**Commit:** `Port: reel drum to OGL`

---

## 3. Port the dot matrix → `src/render/ogl/dotmatrix.js`

Read `src/render/dotmatrix.js`. **All the message queue, scrolling, font
rendering, sparkle and border logic is pure JavaScript — copy it across
unchanged.** Only the three.js object creation changes.

### What changes

```js
// three
this.points = new THREE.Points(geo, this.material);

// OGL
this.points = new Mesh(gl, { geometry, program, mode: gl.POINTS });
```

Creating the program:

```js
this.program = new Program(gl, {
  vertex: VERT,            // same GLSL as the three version
  fragment: FRAG,          // same GLSL as the three version
  uniforms: { uSize: { value: dotSize }, uScale: { value: 400 } },
  transparent: true,
  depthWrite: false,
  cullFace: false,
});
this.program.setBlendFunc(gl.SRC_ALPHA, gl.ONE);   // additive, for bloom
```

Attribute updates each frame:

```js
// three:  this.points.geometry.attributes.aColor.needsUpdate = true;
// OGL:
this.points.geometry.attributes.aColor.needsUpdate = true;
```

(Same line — OGL uses the same flag name.)

### Keep the FOV-aware point size

`resize(renderer, camera)` must keep this formula. It is not optional; without
the FOV term the dots come out about 2.6× too large and the marquee turns into a
white block:

```js
const h = renderer.gl.drawingBufferHeight;
const halfFov = (camera.fov * Math.PI) / 360;
this.program.uniforms.uScale.value = (h * 0.5) / Math.tan(halfFov);
```

### Panel behind the dots

`new THREE.BoxGeometry(panelW, panelH, 0.16)` → `new Geometry(gl, box(panelW, panelH, 0.16))`
with a dark material (`color: 0x05050a, metalness: 0.4, roughness: 0.85`).

### Verify

In the browser, the marquee must show readable text with **individual dots
visible**. If it is a solid glowing bar, the `uScale` formula is wrong.

**Commit:** `Port: dot matrix display to OGL`

---

## 4. Port the cabinet → `src/render/ogl/cabinet.js`

This is the largest file (361 lines). Work through it top to bottom.

### Required exports

```js
export const WINDOW_HALF_W, WINDOW_HALF_H, MATRIX_WINDOW_W, MATRIX_WINDOW_H;
export function cellPosition(reel, row);   // returns { x, y, z }
export function buildCabinet({ gl, material, drumRadius });
```

`buildCabinet` must return an object with **exactly** these keys, because
`stage.js` reads all of them:

```js
{ group, buttons, interactive, neonParts, bulbs, bulbMaterials,
  frames, frameMaterial, marqueeY, bezelZ, outerW, outerH, deck }
```

### 4a. Shapes with holes — the one real redesign

Three places use a rectangle with a rectangular hole punched in it. Our extruder
**cannot do holes**. Rebuild each as four separate rectangles forming a frame.
This is simpler than the original, not harder.

| Original | Replace with |
|---|---|
| `fascia` (windowed plate) | 4 boxes: above, below, left, right of the reel window |
| `bezel` (windowed plate) | 4 boxes, same idea |
| `housingLip` (frame around marquee) | 4 boxes around `MATRIX_WINDOW_W` × `MATRIX_WINDOW_H` |
| win frames (`ShapeGeometry` + hole) | 4 thin boxes per cell forming a rectangle outline |

For the fascia, the four pieces must together cover from `-(drumRadius + 1.1)`
to `+(drumRadius + 1.1)` vertically and `outerW + 1.0` wide, so the drums are
hidden outside the window. Test by looking for drum symbols leaking above the
bezel.

### 4b. Per-button materials — do NOT use the shared cache

Button caps animate independently (each lights up separately). The material
cache returns the *same* program for identical specs, so cached buttons would
all animate together. Create each button cap program directly:

```js
const capProgram = new Program(gl, {
  vertex: standardVertex,
  fragment: standardFragment,
  uniforms: { ...lightUniforms, ...materialUniforms({ color, emissive: color,
              emissiveIntensity: 0.35, metalness: 0.35, roughness: 0.3, opacity: 0.95 }) },
  transparent: true,
});
```

Store it on the holder as before: `holder.userData = { name, cap, capProgram, baseZ, enabled, litColor }`.
(OGL `Transform` has no `userData` by default — just assign the property; plain
JS objects accept it.)

### 4c. Invisible hit discs — keep them

Each of the 5 reel buttons has an invisible larger disc for touch targets. Keep
this. Create it with `visible = false` — OGL still raycasts it, and it costs no
draw call.

Collect these discs into the returned `interactive` array (not the visible caps).

### 4d. Bulb materials

Return `bulbMaterials: { lit, dim }` as two **programs**. The stage swaps
`bulbMesh.program` between them. Do not animate 26 separate uniforms.

### 4e. Win frames

Return `frameMaterial` as one shared program used by all 15 frames. Create it
with `transparent: true, depthWrite: false`. The stage animates its
`uOpacity`, `uEmissive` and `uEmissiveIntensity` uniforms once per frame.

### 4f. Shroud

The 5 shroud planes use `side: THREE.DoubleSide` → create their program with
`cullFace: false`.

### Verify

```bash
npm run check:geometry     # still all ok
```

In the browser: the cabinet renders, no drum symbols visible above the bezel or
below the reel window, marquee frame surrounds the dot matrix without covering
it.

**Commit:** `Port: cabinet geometry to OGL`

---

## 5. Port the stage → `src/render/stage.js`

**Keep the file at `src/render/stage.js`** (same path as now) so `main.js` does
not need to change its import.

### Required public API — main.js calls all of these

| Member | Signature |
|---|---|
| `new Stage(canvas)` | constructor |
| `.reels` | array of 5 `Reel` |
| `.matrix` | the `DotMatrix` |
| `.update(dt)` | dt in seconds; renders one frame |
| `.setInsets(top, bottom)` | pixels; triggers reframe |
| `.onButton(cb)` | `cb(name)` where name is `'reel-0'`…`'reel-4'` |
| `.setButton(name, { enabled, lit, color })` | |
| `.highlightCells(cells, color)` | `cells` = `[{reel,row},…]` |
| `.clearHighlights()` | |
| `.bump(amount)` | camera shake |
| `.pulse(amount)` | neon flare |

### 5a. Renderer and camera

```js
this.renderer = new Renderer({ canvas, dpr: Math.min(devicePixelRatio, 2),
                               antialias: true, alpha: false });
this.gl = this.renderer.gl;
this.gl.clearColor(...srgbToLinear(0x05050a), 1);   // TRAP #3: linear!
this.camera = new Camera(this.gl, { fov: 42, near: 0.1, far: 100 });
```

### 5b. Camera framing — copy the existing maths exactly

Copy `resize()` from the current `src/render/stage.js` verbatim, including these
constants and the inset logic:

```js
const CABINET_WIDTH = 9.8, CABINET_CORE_WIDTH = 8.5;
const CABINET_HEIGHT = 9.6, CABINET_CENTRE_Y = 0.2, FIT_MARGIN = 1.06;
```

Only two lines change:
- size from `window.innerWidth/innerHeight` (**TRAP #4**), not `canvas.clientWidth`
- `this.camera.perspective({ aspect: w / h })` instead of `updateProjectionMatrix()`

Also call `this.bloom.resize(gl.drawingBufferWidth, gl.drawingBufferHeight)` and
`this.matrix.resize(this.renderer, this.camera)`.

### 5c. Lights

Copy the light rig from `prototype/ogl/main.js` lines under
`// --- lights`. It already matches the three version exactly. **The point light
arrays must stay plain Arrays (TRAP #1).**

Keep `updateLightPositions()` — light positions are uploaded in **view space** and
must be recomputed every frame because the camera drifts.

### 5d. Picking

```js
import { Raycast, Vec2 } from 'ogl';

this.raycast = new Raycast();
this.mouse = new Vec2();

_pick() {
  this.raycast.castMouse(this.camera, this.mouse);   // mouse in NDC, -1..1
  const hits = this.raycast.intersectBounds(this.cabinet.interactive);
  if (!hits.length) return null;
  // hits are Meshes, nearest first. Walk up to the holder that carries userData.
  let obj = hits[0];
  while (obj && !obj.userData) obj = obj.parent;
  return obj ?? null;
}
```

Convert pointer events to NDC exactly as the current stage does.

Two things to know about OGL's raycaster, both of which work in our favour:

- It **does not skip invisible meshes**, so the hit discs from step 4c are
  pickable even though `visible = false`. The renderer skips them, so they cost
  no draw call.
- `intersectBounds` tests a bounding **sphere**, so the effective hit area is a
  little larger than the disc. That is good for touch — leave it.

### 5e. The update loop

Port each block from the current `update(dt)`:

| Block | OGL equivalent |
|---|---|
| reels update | unchanged |
| matrix update | unchanged |
| camera drift + shake | set `camera.position`, then `camera.lookAt([0, y, 0])` |
| neon breathing | `part.program.uniforms.uEmissiveIntensity.value = base * breathe` |
| bulb chase | `bulb.program = on ? bulbMaterials.lit : bulbMaterials.dim` (only when the step changes) |
| button press/lamp | animate each button's **own** `capProgram` uniforms |
| win frames | animate the single `frameMaterial` program's uniforms once, then scale the symbol meshes |
| render | see below |

Render must be two calls, in this order:

```js
this.camera.updateMatrixWorld();
this.updateLightPositions();
this.scene.updateMatrixWorld();
this.renderer.render({ scene: this.scene, camera: this.camera,
                       target: this.bloom.scene, clear: true });
this.bloom.render(this.renderer);
```

### Verify

The game should now run end to end. Check in the browser:

```js
// no errors, and:
window.tinySlots.stage.reels.length          // 5
window.tinySlots.stage.cabinet.buttons.length // 5
```

**Commit:** `Port: stage, lighting and picking to OGL`

---

## 6. Remove three.js

`src/main.js` should need **no changes**. If it does, your Stage API does not
match — go back and fix the API rather than editing `main.js`.

### Do

```bash
git rm src/render/reel.js src/render/cabinet.js src/render/symbols3d.js src/render/dotmatrix.js
npm uninstall three
```

In `vite.config.js`:
- delete the `resolve.alias` block for `three`
- change `manualChunks` to split on `/ogl/` instead of `/three/`, or delete the
  `rollupOptions.output` block entirely (the bundle is small enough not to need
  splitting now)

### Verify no three.js remains

```bash
grep -rn "three" src/ vite.config.js package.json || echo "clean"
```

The only acceptable hits are the words "three" in prose comments.

**Commit:** `Port: remove three.js`

---

## 7. Final verification

Run all of these. **Every one must pass.**

```bash
npm run check:geometry     # all ok
npm run simulate 100000    # determinism PASS, RTP ~95-96%
npm run build              # no errors
```

Record the bundle size:

```bash
ls -l dist/assets/*.js
```

**Target: under 200 kB raw for the whole app.** The prototype was 84 kB for one
drum plus the renderer; the full app should land near 125–160 kB. If you are over
250 kB, three.js is probably still being bundled — check step 6.

### Browser checks

Open the game and confirm each of these:

- [ ] Console clean at **warn** level (no "Active uniform … not supplied")
- [ ] Reels spin and land; symbols are lit and colourful, not dark or flat
- [ ] Marquee shows readable text with individual dots
- [ ] Bloom glows on neon tubes and emissive symbols, no full-screen haze
- [ ] Clicking a cabinet reel button during a nudge nudges that reel
- [ ] Win lines light up with glowing frames
- [ ] Resize the window from wide to narrow — cabinet stays fully framed, HUD does not cover the reels

Determinism spot check in the console:

```js
const nd = window.tinySlots;
nd.setForcedSeed(0x1F6, false); nd.playRound();
// let it finish, then:
nd.machine.outcome.stops    // must be [22, 21, 25, 25, 29]
nd.machine.lastWin          // must be 200
```

### Clean up

```bash
git rm prototype/ogl/main.js prototype.html
```

Remove the `prototype` entry from `rollupOptions.input` in `vite.config.js`.

**Commit:** `Port: complete migration to OGL`

---

## If you get stuck

| Symptom | Almost certainly |
|---|---|
| Everything dark, only ambient light visible | Trap #1 — a light array is a `Float32Array` |
| A shape is invisible or you can see inside it | Trap #2 — run `npm run check:geometry` |
| Background is washed-out navy instead of black | Trap #3 — clear colour not converted to linear |
| Scene renders tiny in the top-left corner | Trap #4 — sized from `canvas.clientWidth` |
| Renders go to the wrong target after a readback | Trap #5 — direct `gl.bindFramebuffer` call |
| Marquee is a solid white bar | `uScale` missing the `tan(fov/2)` term |
| Colours look washed out / too bright | A colour skipped `srgbToLinear`, or tone mapping applied twice |

If a step's verification fails, **fix it before moving on**. Do not stack changes
on top of a broken step — every bug in this project so far has been silent, and
they compound.
