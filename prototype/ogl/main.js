/**
 * OGL spike: one reel drum, the specialised PBR program and the bloom chain,
 * built to be compared byte-for-byte and pixel-for-pixel against the three.js
 * build. World coordinates, light rig, materials and drum construction all match
 * src/render/ so the comparison is fair.
 *
 * Watch the console when working on this. OGL warns rather than throws when it
 * cannot resolve a uniform, and the three bugs found building it were all silent:
 * a canvas stuck at 300x150, a background double-encoded to sRGB, and array
 * uniforms supplied as Float32Arrays, which OGL skips entirely.
 */

import { Renderer, Camera, Transform, Mesh, Geometry, Program, Mat4, Vec3 } from 'ogl';

import { REEL_STRIPS } from '../../src/game/symbols.js';
import { cylinder, torus, plane, roundedBox } from '../../src/render/ogl/geometry.js';
import {
  standardVertex, standardFragment, materialUniforms, srgbToLinear,
  createLightUniforms, MAX_POINT_LIGHTS,
} from '../../src/render/ogl/lighting.js';
import { createSymbolFactory, createMaterialCache } from '../../src/render/ogl/symbols.js';
import { Bloom } from '../../src/render/ogl/bloom.js';

const CELL_HEIGHT = 0.84;
const REEL_WIDTH = 1.12;
const STRIP = REEL_STRIPS[2];
const LENGTH = STRIP.length;
const STEP = (Math.PI * 2) / LENGTH;
const RADIUS = (LENGTH * CELL_HEIGHT) / (Math.PI * 2);
const VISIBLE_ARC = STEP * 3.5;

const canvas = document.getElementById('scene');
const renderer = new Renderer({ canvas, dpr: Math.min(devicePixelRatio, 2), antialias: true, alpha: false });
const gl = renderer.gl;
// Linear, not sRGB: the scene renders into a linear HDR target and the composite
// pass applies the sRGB transfer at the end. Clearing with the raw sRGB value
// lifts the background to a washed-out navy once it is encoded a second time.
gl.clearColor(...srgbToLinear(0x05050a), 1);

const camera = new Camera(gl, { fov: 42, near: 0.1, far: 100 });
camera.position.set(0, 0.2, 6.6);

const scene = new Transform();

// --- lights: the same rig as src/render/stage.js ---------------------------
const lightUniforms = createLightUniforms();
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

lightUniforms.uAmbient.value = srgbToLinear(0x363c58).map((c) => c * 0.75);
lightUniforms.uSpotColor.value = srgbToLinear(SPOT.color).map((c) => c * SPOT.intensity);
lightUniforms.uSpotDistance.value = SPOT.distance;
lightUniforms.uSpotDecay.value = SPOT.decay;
lightUniforms.uSpotCosOuter.value = Math.cos(SPOT.angle);
lightUniforms.uSpotCosInner.value = Math.cos(SPOT.angle * (1 - SPOT.penumbra));
lightUniforms.uFogColor.value = srgbToLinear(0x05050a);

for (let i = 0; i < MAX_POINT_LIGHTS; i++) {
  const l = POINT_LIGHTS[i];
  lightUniforms.uPointColor.value[i] = srgbToLinear(l.color).map((v) => v * l.intensity);
  lightUniforms.uPointDistance.value[i] = l.distance;
  lightUniforms.uPointDecay.value[i] = l.decay;
}

// Light positions are uploaded in view space, so they follow the camera drift.
const tmp = new Vec3();
function updateLightPositions() {
  for (let i = 0; i < MAX_POINT_LIGHTS; i++) {
    tmp.set(...POINT_LIGHTS[i].position).applyMatrix4(camera.viewMatrix);
    lightUniforms.uPointPos.value[i] = [tmp.x, tmp.y, tmp.z];
  }
  tmp.set(...SPOT.position).applyMatrix4(camera.viewMatrix);
  lightUniforms.uSpotPos.value = [tmp.x, tmp.y, tmp.z];

  const dir = new Vec3(...SPOT.target).sub(new Vec3(...SPOT.position)).normalize();
  const view = camera.viewMatrix;
  lightUniforms.uSpotDir.value = [
    view[0] * dir.x + view[4] * dir.y + view[8] * dir.z,
    view[1] * dir.x + view[5] * dir.y + view[9] * dir.z,
    view[2] * dir.x + view[6] * dir.y + view[10] * dir.z,
  ];
}

// --- the drum --------------------------------------------------------------
const material = createMaterialCache(gl, lightUniforms);
const createSymbol = createSymbolFactory(gl, lightUniforms);

const drumRoot = new Transform();
drumRoot.setParent(scene);
drumRoot.position.set(0, 0, -RADIUS);

const drum = new Transform();
drum.setParent(drumRoot);

const bodyGeo = new Geometry(gl, cylinder(RADIUS - 0.02, RADIUS - 0.02, REEL_WIDTH * 0.86, 48));
const body = new Mesh(gl, { geometry: bodyGeo, program: material({ color: 0x14141c, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.55, roughness: 0.55, opacity: 1 }) });
body.rotation.z = Math.PI / 2;
body.setParent(drum);

const rimGeo = new Geometry(gl, torus(RADIUS + 0.01, 0.035, 8, 56));
const rimMat = material({ color: 0xb9c4d6, emissive: 0x0a2740, emissiveIntensity: 0.5, metalness: 0.9, roughness: 0.42, opacity: 1 });
for (const sign of [-1, 1]) {
  const rim = new Mesh(gl, { geometry: rimGeo, program: rimMat });
  rim.position.x = sign * REEL_WIDTH * 0.44;
  rim.rotation.y = Math.PI / 2;
  rim.setParent(drum);
}

const spokeGeo = new Geometry(gl, roundedBox(REEL_WIDTH * 0.9, 0.05, 0.05, 0.02, 1, { size: 0.008, thickness: 0.008, segments: 1 }));
const spokeMat = material({ color: 0x2a3040, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.8, roughness: 0.4, opacity: 1 });
for (let i = 0; i < 8; i++) {
  const a = (i / 8) * Math.PI * 2;
  const spoke = new Mesh(gl, { geometry: spokeGeo, program: spokeMat });
  spoke.position.set(0, Math.sin(a) * (RADIUS - 0.05), Math.cos(a) * (RADIUS - 0.05));
  spoke.rotation.x = -a;
  spoke.setParent(drum);
}

const tileGeo = new Geometry(gl, plane(REEL_WIDTH * 0.9, CELL_HEIGHT * 0.94));
const tileMat = material({ color: 0x0b0b13, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.3, roughness: 0.75, opacity: 1 });

const cells = [];
const mountRadius = RADIUS + 0.16;
for (let i = 0; i < LENGTH; i++) {
  const a = i * STEP;
  const cell = new Transform();
  cell.setParent(drum);

  const symbol = createSymbol(STRIP[i], cell);
  symbol.position.set(0, Math.sin(a) * mountRadius, Math.cos(a) * mountRadius);
  symbol.rotation.x = -a;

  const tile = new Mesh(gl, { geometry: tileGeo, program: tileMat });
  tile.position.set(0, Math.sin(a) * (RADIUS + 0.005), Math.cos(a) * (RADIUS + 0.005));
  tile.rotation.x = -a;
  tile.setParent(cell);

  cells.push(cell);
}

/** Same front-arc culling as Reel._cullCells. */
function cullCells(angle) {
  for (let i = 0; i < LENGTH; i++) {
    let offset = (i * STEP - angle) % (Math.PI * 2);
    if (offset > Math.PI) offset -= Math.PI * 2;
    else if (offset < -Math.PI) offset += Math.PI * 2;
    cells[i].visible = Math.abs(offset) <= VISIBLE_ARC;
  }
}

// --- post ------------------------------------------------------------------
const bloom = new Bloom(gl, { strength: 0.3, radius: 0.18, threshold: 1.4, exposure: 0.82 });

function resize() {
  // Measured from the window, not the canvas: OGL's setSize writes inline
  // style.width/height, so reading clientWidth back gives whatever OGL last set
  // (300x150 by default) rather than the CSS size. three's setSize takes an
  // updateStyle flag for exactly this reason; OGL always owns canvas sizing.
  const w = innerWidth;
  const h = innerHeight;
  renderer.setSize(w, h);
  camera.perspective({ aspect: w / h });
  bloom.resize(gl.drawingBufferWidth, gl.drawingBufferHeight);
}
addEventListener('resize', resize);
resize();

// --- loop ------------------------------------------------------------------
let angle = 0;
let spinning = false;
let spinVelocity = 0;
let last = performance.now();

const state = { angle: 0, fps: 0 };
let frames = 0;
let fpsTime = 0;

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (spinning) {
    spinVelocity = Math.min(spinVelocity + dt * 60, 22);
    angle += spinVelocity * dt;
  } else if (spinVelocity > 0) {
    spinVelocity = Math.max(0, spinVelocity - dt * 26);
    angle += spinVelocity * dt;
    if (spinVelocity === 0) angle = Math.round(angle / STEP) * STEP;
  }
  drum.rotation.x = angle;
  state.angle = angle;
  cullCells(angle);

  // Matching idle camera drift. `freeze` pins it for A/B screenshots.
  if (!state.freeze) {
    const t = now / 1000;
    camera.position.x = Math.sin(t * 0.23) * 0.32;
    camera.position.y = 0.2 + Math.sin(t * 0.17 + 1.2) * 0.14;
  }
  camera.lookAt([0, 0.2, 0]);
  camera.updateMatrixWorld();
  updateLightPositions();

  scene.updateMatrixWorld();
  renderer.render({ scene, camera, target: bloom.scene, clear: true });
  bloom.render(renderer);

  frames++;
  fpsTime += dt;
  if (fpsTime >= 0.5) { state.fps = Math.round(frames / fpsTime); frames = 0; fpsTime = 0; }

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

canvas.addEventListener('pointerdown', () => { spinning = !spinning; });

// Debug hook mirroring the main app's, so the same measurement scripts work.
window.oglSpike = {
  renderer, scene, camera, bloom, state, cells,
  visibleCells: () => cells.filter((c) => c.visible).length,
  setSpinning: (v) => { spinning = v; },
  /** Park the drum so strip index `i` sits in the centre row. */
  setIndex: (i) => { spinning = false; spinVelocity = 0; angle = i * STEP; },
  tick(seconds = 1, step = 1 / 60) {
    for (let t = 0; t < seconds; t += step) frame(performance.now() + t * 1000);
  },
};
