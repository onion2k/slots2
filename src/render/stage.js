/**
 * The 3D stage: renderer, bloom pipeline, lighting, cabinet, reel drums and the
 * dot matrix. Knows nothing about the rules - `main.js` drives it.
 */

import { Renderer, Camera, Transform, Geometry, Vec3, Raycast, Vec2 } from 'ogl';

import { Reel } from './ogl/reel.js';
import { buildCabinet, cellPosition } from './ogl/cabinet.js';
import { DotMatrix } from './ogl/dotmatrix.js';
import { TopBox } from './ogl/topbox.js';
import { createSymbolFactory } from './ogl/symbols.js';
import { createMaterialCache, materialMesh } from './ogl/material.js';
import { createLightUniforms, MAX_POINT_LIGHTS, srgbToLinear } from './ogl/lighting.js';
import { plane } from './ogl/geometry.js';
import { Bloom } from './ogl/bloom.js';
import { REEL_COUNT, ROW_COUNT } from '../game/symbols.js';

// Framing extents in world units. CORE excludes the side wings, which are
// decorative and may run off the edge on narrow viewports.
const CABINET_WIDTH = 9.8;
const CABINET_CORE_WIDTH = 8.5;
// The top box added roughly 1.9 units above the marquee, and there was only 0.8
// of headroom to give it. Rather than pay for all of that by pulling the camera
// back - which shrinks the reels along with everything else - most of it comes
// off the bottom: the plinth already ran a unit and a third past the framed
// floor and is a decorative box, so raising the centre crops more of the least
// interesting part of the machine. The fit itself only grew by 1.2.
const CABINET_HEIGHT = 10.8;
const CABINET_CENTRE_Y = 1.3;
const FIT_MARGIN = 1.06;

const POINT_LIGHTS = [
  { color: 0xff2bd6, intensity: 16, position: [-7, 1.5, 5], distance: 26, decay: 1.8 },
  { color: 0x00e5ff, intensity: 16, position: [7, 1.5, 5], distance: 26, decay: 1.8 },
  { color: 0xfff2d0, intensity: 18, position: [-2.8, 1.1, 2.6], distance: 8.5, decay: 1.6 },
  { color: 0xfff2d0, intensity: 18, position: [2.8, 1.1, 2.6], distance: 8.5, decay: 1.6 },
  { color: 0x7a3cff, intensity: 10, position: [0, -4.5, 3], distance: 18, decay: 1.9 },
];
const SPOT = {
  color: 0xfff4e0, intensity: 28, position: [-7.5, 6, 8], target: [0.8, 0, 0],
  distance: 40, angle: 0.7, penumbra: 0.6, decay: 1.5,
};

// The camera tour an unattended machine runs. Deliberately not called "attract"
// - that is a machine state in main.js, and the tour is only what the camera
// does during it. Every shot is an offset from the framing resize() solves, not
// an absolute position, so the tour survives any viewport or HUD inset: yaw and
// pitch orbit the cabinet centre, dolly scales the fitted distance, and targetY
// slides what the camera aims at. All-zero (dolly 1) is the standard view, so
// the move home is the same interpolation as any other shot.
// `floor` is how much of the per-orientation push-in limit applies, interpolated
// like everything else so lifting it for a focus shot eases in rather than
// popping the framing the instant the limit stops binding.
const CAMERA_HOME = { yaw: 0, pitch: 0, dolly: 1, targetX: 0, targetY: 0, floor: 1 };
const CAMERA_KEYS = Object.keys(CAMERA_HOME);
// `move` is the glide into the shot, `hold` how long it sits there. Both are
// generous - this is scenery, not a camera move the player is waiting on.
const TOUR_SHOTS = [
  // Off to the left and low, looking up into the marquee.
  { yaw: -0.34, pitch: -0.13, dolly: 0.94, targetY: 1.6, move: 7, hold: 2.5 },
  // Pushed in on the reel window, angled enough to show the drums are round.
  // Aimed a little high: the HUD's bottom inset already lifts the machine in
  // frame, so a push-in that aims at the centre loses the marquee off the top.
  { yaw: 0.31, pitch: 0.03, dolly: 0.82, targetY: 0.7, move: 6.5, hold: 3 },
  // High and wide: the whole machine standing in its pool of light.
  { yaw: 0.13, pitch: 0.27, dolly: 1.08, targetY: -0.5, move: 6, hold: 2.5 },
  // Back to the left and looking down over the button deck.
  { yaw: -0.28, pitch: 0.2, dolly: 0.86, targetY: -1.1, move: 6.5, hold: 2.5 },
];
// resize() fits the cabinet with only FIT_MARGIN to spare, so any push-in crops
// it. That is the point of a close-up, but how much can be lost before it reads
// as a mistake depends on which axis is binding: a landscape viewport has slack
// at the sides to eat into, a portrait one has the machine already filling the
// width. Shots ask for a dolly and this floor decides how much of it they get.
const MIN_DOLLY_LANDSCAPE = 0.82;
const MIN_DOLLY_PORTRAIT = 0.93;
// The player is waiting on this one, so it is quick without being a cut.
const TOUR_RETURN = 1.1;

/**
 * The anticipation push-in, aimed at whichever reels are still turning - so
 * `targetX` is filled in per call. `floor: 0` opts out of the push-in limit the
 * tour lives under: cropping the cabinet is the entire point here.
 */
const FOCUS_SHOT = { yaw: 0.06, pitch: 0.03, targetY: 0.3, floor: 0 };
// How far in the anticipation pushes. A landscape viewport frames the whole
// cabinet with room to spare, so it can afford a real close-up; a portrait one
// already fills the width with reels, and the same push turns into a macro shot
// of two and a half of them.
const FOCUS_DOLLY_LANDSCAPE = 0.6;
const FOCUS_DOLLY_PORTRAIT = 0.82;
const FOCUS_MOVE = 1.3;
const FOCUS_RELEASE = 0.9;

/** How fast the reels catch up with a change of time scale. */
const REEL_SCALE_RATE = 3;

const smoothstep = (t) => t * t * (3 - 2 * t);

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;

    this.renderer = new Renderer({
      canvas, dpr: Math.min(window.devicePixelRatio, 2), antialias: true, alpha: false,
    });
    this.gl = this.renderer.gl;
    // Linear, not sRGB: the scene renders into a linear HDR target and the
    // composite pass applies the sRGB transfer at the end. Clearing with the
    // raw sRGB value would lift the background to a washed-out navy once it is
    // encoded a second time.
    this.gl.clearColor(...srgbToLinear(0x05050a), 1);

    this.scene = new Transform();

    // near stays far enough back that the depth buffer keeps real precision at
    // the cabinet's actual distance (13+ units) - the camera never gets within
    // 1 unit of anything in normal play. With near this close to far, z-fighting
    // between near-coplanar surfaces (the marquee lip against the dot-matrix
    // panel behind it, roughly 0.01 units apart) becomes visible as the camera's
    // idle drift sweeps the view angle - hence the sinusoidal flicker.
    this.camera = new Camera(this.gl, { fov: 42, near: 1, far: 125 });
    // Distance and vertical offset are solved in resize() from the viewport.
    this.cameraBaseY = CABINET_CENTRE_Y;
    this._bottomInset = 0;
    this._topInset = 0;
    this._fitDistance = 13.2;
    this.camera.position.set(0, this.cameraBaseY, this._fitDistance);
    this.cameraTarget = new Vec3(0, CABINET_CENTRE_Y, 0);

    // Where the camera is now, and the shot it is gliding towards. `mix` is how
    // far the tour has taken over, and fades out the standing idle drift so the
    // two motions never fight each other.
    this.touring = false;
    this.focused = false;
    this._view = { ...CAMERA_HOME, mix: 0 };
    this._shot = -1;
    this._startMove(CAMERA_HOME, 1);

    // Reel-only time scale, eased so slow motion ramps in rather than snapping.
    this._reelScale = 1;
    this._reelScaleGoal = 1;

    // No environment map. RoomEnvironment plus PMREMGenerator cost real bundle
    // weight and a startup render, and its contribution here was already dialled
    // down to 0.05 to stop chrome blowing past the bloom threshold. The ambient
    // light below stands in for the little it was adding.

    this._buildLights();
    this._buildMaterials();
    this._buildReels();
    this._buildCabinet();
    this._buildMatrix();
    this._buildFloor();
    this._buildBloom();
    this._buildPicking();

    this.time = 0;
    this.shake = 0;
    this._highlightPhase = 0;
    this.neonPulse = 0;
    this.highlighted = [];
    this.locked = [];

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  _buildLights() {
    this.lightUniforms = createLightUniforms();
    this.lightUniforms.uAmbient.value = srgbToLinear(0x363c58).map((c) => c * 0.75);
    this.lightUniforms.uSpotColor.value = srgbToLinear(SPOT.color).map((c) => c * SPOT.intensity);
    this.lightUniforms.uSpotDistance.value = SPOT.distance;
    this.lightUniforms.uSpotDecay.value = SPOT.decay;
    this.lightUniforms.uSpotCosOuter.value = Math.cos(SPOT.angle);
    this.lightUniforms.uSpotCosInner.value = Math.cos(SPOT.angle * (1 - SPOT.penumbra));
    this.lightUniforms.uFogColor.value = srgbToLinear(0x05050a);

    for (let i = 0; i < MAX_POINT_LIGHTS; i++) {
      const l = POINT_LIGHTS[i];
      this.lightUniforms.uPointColor.value[i] = srgbToLinear(l.color).map((v) => v * l.intensity);
      this.lightUniforms.uPointDistance.value[i] = l.distance;
      this.lightUniforms.uPointDecay.value[i] = l.decay;
    }

    this._tmpV = new Vec3();
  }

  /** Light positions are uploaded in view space, so they must be recomputed
   * every frame - the camera drifts. */
  updateLightPositions() {
    const view = this.camera.viewMatrix;
    for (let i = 0; i < MAX_POINT_LIGHTS; i++) {
      this._tmpV.set(...POINT_LIGHTS[i].position).applyMatrix4(view);
      this.lightUniforms.uPointPos.value[i] = [this._tmpV.x, this._tmpV.y, this._tmpV.z];
    }
    this._tmpV.set(...SPOT.position).applyMatrix4(view);
    this.lightUniforms.uSpotPos.value = [this._tmpV.x, this._tmpV.y, this._tmpV.z];

    const dir = new Vec3(...SPOT.target).sub(new Vec3(...SPOT.position)).normalize();
    this.lightUniforms.uSpotDir.value = [
      view[0] * dir.x + view[4] * dir.y + view[8] * dir.z,
      view[1] * dir.x + view[5] * dir.y + view[9] * dir.z,
      view[2] * dir.x + view[6] * dir.y + view[10] * dir.z,
    ];
  }

  _buildMaterials() {
    this.material = createMaterialCache(this.gl, this.lightUniforms);
    this.createSymbol = createSymbolFactory(this.gl, this.lightUniforms);
  }

  _buildReels() {
    this.reels = [];
    this.reelRoot = new Transform();
    for (let i = 0; i < REEL_COUNT; i++) {
      const reel = new Reel(this.gl, i, { material: this.material, createSymbol: this.createSymbol });
      const p = cellPosition(i, 1);
      reel.group.position.set(p.x, 0, -reel.radius);
      reel.group.setParent(this.reelRoot);
      this.reels.push(reel);
    }
    this.reelRoot.setParent(this.scene);
    this.drumRadius = this.reels[0].radius;
  }

  _buildCabinet() {
    this.cabinet = buildCabinet({
      gl: this.gl, material: this.material, drumRadius: this.drumRadius,
      createSymbol: this.createSymbol,
    });
    this.cabinet.group.setParent(this.scene);
    this.buttonsByName = new Map();
    for (const b of this.cabinet.buttons) this.buttonsByName.set(b.userData.name, b);
  }

  _buildMatrix() {
    const panelMaterial = this.material({ color: 0x05050a, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.4, roughness: 0.85, opacity: 1 });
    this.matrix = new DotMatrix(this.gl, panelMaterial, { width: 96, height: 16, spacing: 0.075 });
    this.matrix.group.position.set(0, this.cabinet.marqueeY, this.cabinet.bezelZ + 0.34);
    this.matrix.group.setParent(this.scene);

    // The two share a panel material but nothing else: the marquee is a queue of
    // messages, the top box is a layout. Both are the same LED panel underneath.
    this.topBox = new TopBox(this.gl, panelMaterial);
    this.topBox.group.position.set(0, this.cabinet.topBoxY, this.cabinet.bezelZ + 0.34);
    this.topBox.group.setParent(this.scene);
  }

  _buildFloor() {
    const floorMaterial = this.material({ color: 0x0a0a12, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.6, roughness: 0.35, opacity: 1 });
    const floor = materialMesh(this.gl, new Geometry(this.gl, plane(60, 40)), floorMaterial);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -7.6;
    floor.setParent(this.scene);
  }

  _buildBloom() {
    // Threshold sits above the lit-surface range so only emissive parts bloom,
    // and the radius stays small so the glow reads as local rather than a haze.
    this.bloom = new Bloom(this.gl, { strength: 0.3, radius: 0.18, threshold: 1.4, exposure: 0.82 });
  }

  _buildPicking() {
    this.raycast = new Raycast();
    this.mouse = new Vec2();
    this.hovered = null;
    this._buttonHandlers = [];

    const toNdc = (event) => {
      const rect = this.canvas.getBoundingClientRect();
      this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    };

    this.canvas.addEventListener('pointermove', (e) => {
      toNdc(e);
      const hit = this._pick();
      this.hovered = hit;
      this.canvas.style.cursor = hit && hit.userData.enabled ? 'pointer' : 'default';
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      toNdc(e);
      const hit = this._pick();
      if (hit && hit.userData.enabled) {
        hit.userData.pressed = 0.14;
        for (const cb of this._buttonHandlers) cb(hit.userData.name);
      }
    });
  }

  _pick() {
    this.raycast.castMouse(this.camera, this.mouse);
    const hits = this.raycast.intersectBounds(this.cabinet.interactive);
    if (!hits.length) return null;
    let obj = hits[0];
    while (obj && !obj.userData) obj = obj.parent;
    return obj ?? null;
  }

  onButton(cb) {
    this._buttonHandlers.push(cb);
  }

  /**
   * Set a deck button's state: `enabled` for whether it can be pressed, `lit`
   * for whether its lamp pulses, `color` for the lamp colour.
   *
   * `tint` drives the cap's own colour as well as its lamp. Off by default: a
   * deck button is moulded in one blue and only its lamp changes, which is right
   * when the colour means "this wants pressing". Turn it on where the colour
   * itself is the message and a blue cap glowing gold would read as neither.
   */
  setButton(name, { enabled = true, lit = false, color = null, tint = false } = {}) {
    const b = this.buttonsByName.get(name);
    if (!b) return;
    b.userData.enabled = enabled;
    b.userData.lit = lit;
    b.userData.tint = tint;
    if (color !== null) b.userData.litColor = color;
  }

  /** Show glowing frames around the given {reel,row} cells. */
  highlightCells(cells, color = 0xffd54f) {
    this.clearHighlights();
    this.cabinet.frameMaterial.uniforms.uEmissive.value = srgbToLinear(color);
    this._highlightPhase = 0;
    for (const { reel, row } of cells) {
      const frame = this.cabinet.frames[reel]?.[row];
      if (!frame) continue;
      frame.visible = true;
      this.highlighted.push({ frame, reel, row });
    }
  }

  /**
   * Lock a cell behind a prize plaque, tinted `color` for what it is worth. The
   * drum keeps turning behind it - a reel is only finished once all three of its
   * cells are locked - so the plaque has to stand in front of the window rather
   * than dress the symbol underneath.
   */
  lockCell(reel, row, color = 0xff5a1f) {
    const plaque = this.cabinet.buildPlaques()[reel]?.[row];
    if (!plaque) return;
    plaque.holder.visible = true;
    plaque.material.uniforms.uEmissive.value = srgbToLinear(color);
    // Popped in from nothing, and eased back to full size by update().
    plaque.holder.scale.set(0.01, 0.01, 0.01);
    this.locked.push(plaque);
  }

  clearLockedCells() {
    for (const plaque of this.locked) plaque.holder.visible = false;
    this.locked.length = 0;
  }

  clearHighlights() {
    for (const { frame } of this.highlighted) frame.visible = false;
    this.cabinet.frameMaterial.uniforms.uOpacity.value = 0;
    this.highlighted.length = 0;
    for (const reel of this.reels) {
      for (let row = 0; row < ROW_COUNT; row++) {
        const m = reel.meshAtRow(row);
        if (m) m.scale.set(1, 1, 1);
      }
    }
  }

  bump(amount = 0.14) {
    this.shake = Math.max(this.shake, amount);
  }

  pulse(amount = 1) {
    this.neonPulse = Math.max(this.neonPulse, amount);
  }

  /**
   * Start or stop the slow tour of the cabinet. Turning it off glides back to
   * the standard view rather than cutting, so a player who has just pressed
   * spin sees the camera settle as the reels get going.
   */
  setTouring(on) {
    // A focus owns the camera outright. The idle tour is scenery; an
    // anticipation is the spin the player is actually watching.
    if (this.focused || on === this.touring) return;
    this.touring = on;
    if (on) {
      this._shot = 0;
      this._startMove(TOUR_SHOTS[0], TOUR_SHOTS[0].move);
    } else {
      this._shot = -1;
      this._startMove(CAMERA_HOME, TOUR_RETURN);
    }
  }

  /**
   * Push in on the reels from `fromIndex` rightwards - the ones still to land
   * during an anticipation. Takes the camera off the tour for the duration.
   */
  focusReels(fromIndex) {
    const first = Math.max(0, Math.min(REEL_COUNT - 1, fromIndex));
    // Aimed at the middle of the reels still turning, not the middle of a
    // machine whose left half has already stopped.
    let sum = 0;
    for (let i = first; i < REEL_COUNT; i++) sum += cellPosition(i, 1).x;

    this.focused = true;
    this.touring = false;
    this._shot = -1;
    // Pan in proportion to the push. A viewport that can only afford a gentle
    // zoom cannot afford to swing sideways either - the machine would slide out
    // of one edge of the frame and leave dead space at the other.
    const aim = (1 - this._focusDolly) / (1 - FOCUS_DOLLY_LANDSCAPE);
    this._startMove({
      ...FOCUS_SHOT,
      dolly: this._focusDolly,
      targetX: (sum / (REEL_COUNT - first)) * aim,
    }, FOCUS_MOVE);
  }

  /** Let the camera back out to the standard view after an anticipation. */
  releaseFocus() {
    if (!this.focused) return;
    this.focused = false;
    this._startMove(CAMERA_HOME, FOCUS_RELEASE);
  }

  /**
   * Slow the drums without slowing the marquee or the camera - the reels stretch
   * out while the message above them still reads at normal speed.
   */
  setReelTimeScale(scale) {
    this._reelScaleGoal = scale;
  }

  /** Glide from wherever the camera is now to `goal` over `duration` seconds. */
  _startMove(goal, duration) {
    this._moveFrom = { ...this._view };
    this._moveGoal = goal;
    this._moveDur = Math.max(0.001, duration);
    this._moveT = 0;
  }

  _updateTour(dt) {
    this._moveT += dt;
    const k = smoothstep(Math.min(1, this._moveT / this._moveDur));
    for (const key of CAMERA_KEYS) {
      // A shot only lists what it changes; anything it leaves out returns to the
      // standard view rather than holding the previous shot's value.
      const goal = this._moveGoal[key] ?? CAMERA_HOME[key];
      this._view[key] = this._moveFrom[key] + (goal - this._moveFrom[key]) * k;
    }
    const mixGoal = this.touring ? 1 : 0;
    this._view.mix = this._moveFrom.mix + (mixGoal - this._moveFrom.mix) * k;

    if (!this.touring) return;
    // Held long enough - move on to the next angle.
    if (this._moveT >= this._moveDur + TOUR_SHOTS[this._shot].hold) {
      this._shot = (this._shot + 1) % TOUR_SHOTS.length;
      this._startMove(TOUR_SHOTS[this._shot], TOUR_SHOTS[this._shot].move);
    }
  }

  /** Pixels of the viewport covered by HUD furniture at each edge. */
  setInsets(top, bottom) {
    if (top === this._topInset && bottom === this._bottomInset) return;
    this._topInset = top;
    this._bottomInset = bottom;
    this.resize();
  }

  resize() {
    // Measured from the window, not the canvas: OGL's setSize writes inline
    // style.width/height, so reading clientWidth back gives whatever OGL last
    // set rather than the CSS size.
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.bloom.resize(this.gl.drawingBufferWidth, this.gl.drawingBufferHeight);

    // Solve for the distance that actually fits the cabinet on both axes. The
    // previous version scaled a fixed distance by aspect, which cropped the
    // sides on portrait viewports while leaving vertical space unused.
    // On narrow screens only the core is fitted - the decorative side wings are
    // allowed to run off the edge rather than shrinking the whole machine.
    const aspect = w / h;
    const vFov = (this.camera.fov * Math.PI) / 180;
    const tanV = Math.tan(vFov / 2);
    const narrow = aspect < 1.1;
    const width = narrow ? CABINET_CORE_WIDTH : CABINET_WIDTH;
    const tanH = tanV * aspect;
    this._minDolly = narrow ? MIN_DOLLY_PORTRAIT : MIN_DOLLY_LANDSCAPE;
    this._focusDolly = narrow ? FOCUS_DOLLY_PORTRAIT : FOCUS_DOLLY_LANDSCAPE;

    // The cabinet has to fit the band the HUD leaves free, not the whole
    // viewport - otherwise the shift that clears the controls pushes the marquee
    // off the top edge. The top panels only overlap the machine once it spans
    // the full width, which is the portrait case; on wide viewports they sit
    // clear in the corners and are ignored.
    const topInset = aspect < 1.1 ? this._topInset : 0;
    // Floored so a HUD-heavy small screen cannot zoom the camera out
    // indefinitely; past this point the machine keeps its size and the HUD is
    // allowed to sit slightly over the cabinet's edges instead.
    const free = Math.min(1, Math.max(0.5, (h - topInset - this._bottomInset) / Math.max(h, 1)));
    const distance = Math.max(
      (CABINET_HEIGHT / free / 2) / tanV,
      (width / 2) / tanH,
    );
    // update() rebuilds the position from this every frame, so the tour orbits
    // whatever framing the viewport currently calls for.
    this._fitDistance = distance * FIT_MARGIN;

    // Then centre the machine within that band.
    const visibleH = 2 * this._fitDistance * tanV;
    const shift = visibleH * ((this._bottomInset - topInset) / Math.max(h, 1)) * 0.5;
    this.cameraBaseY = CABINET_CENTRE_Y - shift;
    this.cameraTarget.y = this.cameraBaseY;

    this.camera.perspective({ aspect });
    this.matrix.resize(this.renderer, this.camera);
    this.topBox.resize(this.renderer, this.camera);
  }

  update(dt) {
    this.time += dt;

    this._reelScale += (this._reelScaleGoal - this._reelScale) * Math.min(1, dt * REEL_SCALE_RATE);
    const reelDt = dt * this._reelScale;
    for (const reel of this.reels) reel.update(reelDt);
    this.matrix.update(dt);
    this.topBox.update(dt);

    // Attract tour first, then the standing idle drift and impact shake on top
    // of wherever it has put the camera.
    this.shake = Math.max(0, this.shake - dt * 0.9);
    this._updateTour(dt);

    const view = this._view;
    const still = 1 - view.mix;
    const driftX = Math.sin(this.time * 0.23) * 0.32 * still;
    const driftY = Math.sin(this.time * 0.17 + 1.2) * 0.14 * still;
    const shakeX = (Math.random() - 0.5) * this.shake;
    const shakeY = (Math.random() - 0.5) * this.shake;

    const radius = this._fitDistance * Math.max(view.dolly, this._minDolly * view.floor);
    const cosPitch = Math.cos(view.pitch);
    this.cameraTarget.set(view.targetX, this.cameraBaseY + view.targetY, 0);
    this.camera.position.set(
      this.cameraTarget.x + radius * Math.sin(view.yaw) * cosPitch + driftX + shakeX,
      this.cameraTarget.y + radius * Math.sin(view.pitch) + driftY + shakeY,
      radius * Math.cos(view.yaw) * cosPitch,
    );
    this.camera.lookAt(this.cameraTarget);

    // Neon breathing, boosted briefly by pulse().
    this.neonPulse = Math.max(0, this.neonPulse - dt * 1.4);
    // Celebration lift is kept modest - a large multiplier here pushes the neon
    // so far past the bloom threshold that a big win turns into a white haze.
    const breathe = 1 + Math.sin(this.time * 1.6) * 0.12 + this.neonPulse * 0.5;
    for (const part of this.cabinet.neonParts) {
      const u = part.material.uniforms.uEmissiveIntensity;
      if (part.material.userData === undefined) part.material.userData = { baseEmissive: u.value };
      u.value = part.material.userData.baseEmissive * breathe;
    }

    // Buttons: press travel and lamp state.
    for (const b of this.cabinet.buttons) {
      const ud = b.userData;
      ud.pressed = Math.max(0, (ud.pressed ?? 0) - dt * 0.8);
      b.position.z = ud.baseZ - ud.pressed;
      const u = ud.capMaterial.uniforms;
      const wantLit = ud.lit && ud.enabled;
      const flash = wantLit ? 0.6 + Math.abs(Math.sin(this.time * 4)) * 1.9 : ud.enabled ? 0.3 : 0.05;
      u.uEmissiveIntensity.value += (flash - u.uEmissiveIntensity.value) * Math.min(1, dt * 12);
      const litLinear = srgbToLinear(ud.litColor);
      const k = Math.min(1, dt * 8);
      u.uEmissive.value = u.uEmissive.value.map((c, i) => c + (litLinear[i] - c) * k);
      // A tinted button eases its cap to the lamp colour too, and back to the
      // moulded blue when the feature that tinted it is over.
      const albedo = ud.tint ? litLinear : ud.baseColor;
      u.uColor.value = u.uColor.value.map((c, i) => c + (albedo[i] - c) * k);
      const targetOpacity = ud.enabled ? 0.95 : 0.5;
      u.uOpacity.value += (targetOpacity - u.uOpacity.value) * Math.min(1, dt * 8);
    }

    // Locked plaques ease up to full size from the pop-in, then sit steady. They
    // deliberately do not pulse: a filled grid is fifteen of these at once, and
    // fifteen throbbing tiles is a fault light, not a jackpot.
    for (const plaque of this.locked) {
      const s = plaque.holder.scale;
      if (s.x < 0.999) {
        const k = s.x + (1 - s.x) * Math.min(1, dt * 9);
        s.set(k, k, k);
      }
    }

    // Win frames pulse, and the symbol inside them swells. All lit frames share
    // one program, so the pulse is a single set of uniform updates per frame.
    if (this.highlighted.length) {
      this._highlightPhase += dt;
      const p = 0.55 + Math.abs(Math.sin(this._highlightPhase * 4.2)) * 0.45;
      const u = this.cabinet.frameMaterial.uniforms;
      u.uOpacity.value = 0.35 + p * 0.5;
      // Kept just above the bloom threshold: any higher and the glow swallows
      // the symbol sitting inside the frame.
      u.uEmissiveIntensity.value = 0.6 + p * 0.85;
      const scale = 1 + p * 0.1;
      for (const h of this.highlighted) {
        const mesh = this.reels[h.reel].meshAtRow(h.row);
        if (mesh) mesh.scale.set(scale, scale, scale);
      }
    }

    this.camera.updateMatrixWorld();
    this.updateLightPositions();
    this.scene.updateMatrixWorld();
    this.renderer.render({ scene: this.scene, camera: this.camera, target: this.bloom.scene, clear: true });
    this.bloom.render(this.renderer);
  }
}
