/**
 * The 3D stage: renderer, bloom pipeline, lighting, cabinet, reel drums and the
 * dot matrix. Knows nothing about the rules - `main.js` drives it.
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

import { Reel } from './reel.js';
import { buildCabinet, cellPosition } from './cabinet.js';
import { DotMatrix } from './dotmatrix.js';
import { REEL_COUNT, ROW_COUNT } from '../game/symbols.js';

// Framing extents in world units. CORE excludes the side wings, which are
// decorative and may run off the edge on narrow viewports.
const CABINET_WIDTH = 9.8;
const CABINET_CORE_WIDTH = 8.5;
const CABINET_HEIGHT = 9.6;
const CABINET_CENTRE_Y = 0.2;
const FIT_MARGIN = 1.06;

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.82;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x05050a);
    this.scene.fog = new THREE.Fog(0x05050a, 18, 34);

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
    // Distance and vertical offset are solved in resize() from the viewport.
    this.cameraBaseY = CABINET_CENTRE_Y;
    this._bottomInset = 0;
    this._topInset = 0;
    this.camera.position.set(0, this.cameraBaseY, 13.2);
    this.cameraTarget = new THREE.Vector3(0, CABINET_CENTRE_Y, 0);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    // RoomEnvironment carries very bright area lights; keep its contribution low
    // or every chrome surface reflects values far above the bloom threshold.
    this.scene.environmentIntensity = 0.05;

    this._buildLights();
    this._buildReels();
    this._buildCabinet();
    this._buildMatrix();
    this._buildFloor();
    this._buildComposer();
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
    this.scene.add(new THREE.AmbientLight(0x30364f, 0.5));

    // Off to one side on purpose: a key light square in front throws its
    // specular straight back at the camera and piles bloom up in the centre.
    const key = new THREE.SpotLight(0xfff4e0, 28, 40, 0.7, 0.6, 1.5);
    key.position.set(-7.5, 6, 8);
    key.target.position.set(0.8, 0, 0);
    this.scene.add(key, key.target);

    const fillL = new THREE.PointLight(0xff2bd6, 16, 26, 1.8);
    fillL.position.set(-7, 1.5, 5);
    const fillR = new THREE.PointLight(0x00e5ff, 16, 26, 1.8);
    fillR.position.set(7, 1.5, 5);
    this.scene.add(fillL, fillR);

    // Reel window lighting comes from a pair either side rather than one lamp
    // on the centre line, which would put a hot spot on the middle reel and the
    // middle button below it. The pair covers the window evenly instead.
    this.windowLights = [-1, 1].map((side) => {
      const light = new THREE.PointLight(0xfff2d0, 18, 8.5, 1.6);
      light.position.set(side * 2.8, 1.1, 2.6);
      this.scene.add(light);
      return light;
    });

    const under = new THREE.PointLight(0x7a3cff, 10, 18, 1.9);
    under.position.set(0, -4.5, 3);
    this.scene.add(under);
  }

  _buildReels() {
    this.reels = [];
    this.reelRoot = new THREE.Group();
    for (let i = 0; i < REEL_COUNT; i++) {
      const reel = new Reel(i);
      const p = cellPosition(i, 1);
      reel.group.position.set(p.x, 0, -reel.radius);
      this.reelRoot.add(reel.group);
      this.reels.push(reel);
    }
    this.scene.add(this.reelRoot);
    this.drumRadius = this.reels[0].radius;
  }

  _buildCabinet() {
    this.cabinet = buildCabinet({ drumRadius: this.drumRadius });
    this.scene.add(this.cabinet.group);
    this.buttonsByName = new Map();
    for (const b of this.cabinet.buttons) this.buttonsByName.set(b.userData.name, b);
  }

  _buildMatrix() {
    this.matrix = new DotMatrix({ width: 96, height: 16, spacing: 0.075 });
    this.matrix.group.position.set(0, this.cabinet.marqueeY, this.cabinet.bezelZ + 0.34);
    this.scene.add(this.matrix.group);
  }

  _buildFloor() {
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(60, 40),
      new THREE.MeshStandardMaterial({ color: 0x0a0a12, metalness: 0.6, roughness: 0.35 }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -7.6;
    this.scene.add(floor);
  }

  _buildComposer() {
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));

    // Threshold sits above the lit-surface range so only emissive parts bloom,
    // and the radius stays small so the glow reads as local rather than a haze.
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.3, 0.18, 1.4);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  _buildPicking() {
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.hovered = null;
    this._buttonHandlers = [];

    const toNdc = (event) => {
      const rect = this.canvas.getBoundingClientRect();
      this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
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
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.cabinet.interactive, true);
    if (!hits.length) return null;
    let obj = hits[0].object;
    while (obj && !obj.userData.name) obj = obj.parent;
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
    if (color !== null) b.userData.litColor = new THREE.Color(color);
  }

  /** Show glowing frames around the given {reel,row} cells. */
  highlightCells(cells, color = 0xffd54f) {
    this.clearHighlights();
    this.cabinet.frameMaterial.emissive.set(color);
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
    this.cabinet.frameMaterial.opacity = 0;
    this.highlighted.length = 0;
    for (const reel of this.reels) {
      for (let row = 0; row < ROW_COUNT; row++) {
        const m = reel.meshAtRow(row);
        if (m) m.scale.setScalar(1);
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
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloom.setSize(w, h);
    this.camera.aspect = w / h;

    // Solve for the distance that actually fits the cabinet on both axes. The
    // previous version scaled a fixed distance by aspect, which cropped the
    // sides on portrait viewports while leaving vertical space unused.
    // On narrow screens only the core is fitted - the decorative side wings are
    // allowed to run off the edge rather than shrinking the whole machine.
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const tanV = Math.tan(vFov / 2);
    const width = this.camera.aspect < 1.1 ? CABINET_CORE_WIDTH : CABINET_WIDTH;
    const tanH = tanV * this.camera.aspect;

    // The cabinet has to fit the band the HUD leaves free, not the whole
    // viewport - otherwise the shift that clears the controls pushes the marquee
    // off the top edge. The top panels only overlap the machine once it spans
    // the full width, which is the portrait case; on wide viewports they sit
    // clear in the corners and are ignored.
    const topInset = this.camera.aspect < 1.1 ? this._topInset : 0;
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

    this.camera.updateProjectionMatrix();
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
      const mat = part.material;
      if (mat.userData.baseEmissive === undefined) mat.userData.baseEmissive = mat.emissiveIntensity;
      mat.emissiveIntensity = mat.userData.baseEmissive * breathe;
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
        bulbs[i].material = (bulbStep + i) % 3 === 0 ? lit : dim;
      }
    }

    // Buttons: press travel and lamp state.
    for (const b of this.cabinet.buttons) {
      const ud = b.userData;
      ud.pressed = Math.max(0, (ud.pressed ?? 0) - dt * 0.8);
      b.position.z = ud.baseZ - ud.pressed;
      const cap = ud.cap;
      const wantLit = ud.lit && ud.enabled;
      const flash = wantLit ? 0.6 + Math.abs(Math.sin(this.time * 4)) * 1.9 : ud.enabled ? 0.3 : 0.05;
      cap.material.emissiveIntensity += (flash - cap.material.emissiveIntensity) * Math.min(1, dt * 12);
      cap.material.emissive.lerp(ud.litColor, Math.min(1, dt * 8));
      const targetOpacity = ud.enabled ? 0.95 : 0.5;
      cap.material.opacity += (targetOpacity - cap.material.opacity) * Math.min(1, dt * 8);
    }

    // Win frames pulse, and the symbol inside them swells. All lit frames share
    // one material, so the pulse is a single uniform update per frame.
    if (this.highlighted.length) {
      this._highlightPhase += dt;
      const p = 0.55 + Math.abs(Math.sin(this._highlightPhase * 4.2)) * 0.45;
      const mat = this.cabinet.frameMaterial;
      mat.opacity = 0.35 + p * 0.5;
      // Kept just above the bloom threshold: any higher and the glow swallows
      // the symbol sitting inside the frame.
      mat.emissiveIntensity = 0.6 + p * 0.85;
      const scale = 1 + p * 0.1;
      for (const h of this.highlighted) {
        const mesh = this.reels[h.reel].meshAtRow(h.row);
        if (mesh) mesh.scale.setScalar(scale);
      }
    }

    this.composer.render();
  }
}
