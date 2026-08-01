/**
 * The 3D stage: renderer, bloom pipeline, lighting, cabinet, reel drums and the
 * dot matrix. Knows nothing about the rules - `main.js` drives it.
 */

import { Renderer, Camera, Transform, Geometry, Vec3, Raycast, Vec2 } from 'ogl';

import { Reel } from './ogl/reel.js';
import { buildCabinet, cellPosition } from './ogl/cabinet.js';
import { DotMatrix } from './ogl/dotmatrix.js';
import { createSymbolFactory } from './ogl/symbols.js';
import { createMaterialCache, materialMesh, setMaterial } from './ogl/material.js';
import { createLightUniforms, MAX_POINT_LIGHTS, srgbToLinear } from './ogl/lighting.js';
import { plane } from './ogl/geometry.js';
import { Bloom } from './ogl/bloom.js';
import { REEL_COUNT, ROW_COUNT } from '../game/symbols.js';

// Framing extents in world units. CORE excludes the side wings, which are
// decorative and may run off the edge on narrow viewports.
const CABINET_WIDTH = 9.8;
const CABINET_CORE_WIDTH = 8.5;
const CABINET_HEIGHT = 9.6;
const CABINET_CENTRE_Y = 0.2;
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
    this.camera.position.set(0, this.cameraBaseY, 13.2);
    this.cameraTarget = new Vec3(0, CABINET_CENTRE_Y, 0);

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
    this._lastBulbStep = -1;
    this._highlightPhase = 0;
    this.neonPulse = 0;
    this.bulbPhase = 0;
    this.highlighted = [];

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

  /** name -> { enabled, lit, color } */
  setButton(name, { enabled = true, lit = false, color = null } = {}) {
    const b = this.buttonsByName.get(name);
    if (!b) return;
    b.userData.enabled = enabled;
    b.userData.lit = lit;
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
    const width = aspect < 1.1 ? CABINET_CORE_WIDTH : CABINET_WIDTH;
    const tanH = tanV * aspect;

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
    this.camera.position.z = distance * FIT_MARGIN;

    // Then centre the machine within that band.
    const visibleH = 2 * this.camera.position.z * tanV;
    const shift = visibleH * ((this._bottomInset - topInset) / Math.max(h, 1)) * 0.5;
    this.cameraBaseY = CABINET_CENTRE_Y - shift;
    this.cameraTarget.y = this.cameraBaseY;

    this.camera.perspective({ aspect });
    this.matrix.resize(this.renderer, this.camera);
  }

  update(dt) {
    this.time += dt;

    for (const reel of this.reels) reel.update(dt);
    this.matrix.update(dt);

    // Idle camera drift plus impact shake.
    this.shake = Math.max(0, this.shake - dt * 0.9);
    const driftX = Math.sin(this.time * 0.23) * 0.32;
    const driftY = Math.sin(this.time * 0.17 + 1.2) * 0.14;
    const shakeX = (Math.random() - 0.5) * this.shake;
    const shakeY = (Math.random() - 0.5) * this.shake;
    this.camera.position.x = driftX + shakeX;
    this.camera.position.y = this.cameraBaseY + driftY + shakeY;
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

    // Marquee bulb chase. The pattern only changes on whole-step boundaries, so
    // reassigning 26 materials every frame is wasted work - skip unless the
    // chase has actually advanced.
    this.bulbPhase += dt * (3 + this.neonPulse * 12);
    const bulbStep = Math.floor(this.bulbPhase);
    if (bulbStep !== this._lastBulbStep) {
      this._lastBulbStep = bulbStep;
      const bulbs = this.cabinet.bulbs;
      const { lit, dim } = this.cabinet.bulbMaterials;
      for (let i = 0; i < bulbs.length; i++) {
        setMaterial(bulbs[i], (bulbStep + i) % 3 === 0 ? lit : dim);
      }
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
      const targetOpacity = ud.enabled ? 0.95 : 0.5;
      u.uOpacity.value += (targetOpacity - u.uOpacity.value) * Math.min(1, dt * 8);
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
