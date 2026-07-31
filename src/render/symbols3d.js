/**
 * 3D geometry for each reel symbol.
 *
 * Every symbol is built once as a prototype Group and cloned onto the reels;
 * clones share geometry and materials, so 160 symbol instances cost 9 draw
 * material states rather than 160.
 */

import * as THREE from 'three';
import { SYM, SYMBOLS } from '../game/symbols.js';

const EXTRUDE = { depth: 0.16, bevelEnabled: true, bevelThickness: 0.035, bevelSize: 0.035, bevelSegments: 3, curveSegments: 12 };

function metal(color, emissive, { metalness = 0.9, roughness = 0.25, emissiveIntensity = 0.6 } = {}) {
  return new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity, metalness, roughness });
}

function glossy(color, emissive, emissiveIntensity = 0.45) {
  return new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity, metalness: 0.15, roughness: 0.18 });
}

/** Centre a group's geometry on the origin and scale it into a unit-ish cell. */
function fit(group, targetHeight = 0.78) {
  const box = new THREE.Box3().setFromObject(group);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const inner = new THREE.Group();
  group.position.sub(center);
  inner.add(group);

  const largest = Math.max(size.x, size.y);
  const scale = targetHeight / (largest || 1);
  inner.scale.setScalar(scale);

  const wrapper = new THREE.Group();
  wrapper.add(inner);
  return wrapper;
}

function shapeFromPoints(points) {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) shape.lineTo(points[i][0], points[i][1]);
  shape.closePath();
  return shape;
}

function starShape(spikes, outer, inner) {
  const shape = new THREE.Shape();
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / (spikes * 2)) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

function roundedRect(w, h, r) {
  const shape = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  shape.moveTo(x + r, y);
  shape.lineTo(x + w - r, y);
  shape.quadraticCurveTo(x + w, y, x + w, y + r);
  shape.lineTo(x + w, y + h - r);
  shape.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  shape.lineTo(x + r, y + h);
  shape.quadraticCurveTo(x, y + h, x, y + h - r);
  shape.lineTo(x, y + r);
  shape.quadraticCurveTo(x, y, x + r, y);
  return shape;
}

function buildCherry(def) {
  const g = new THREE.Group();
  const skin = glossy(def.color, def.glow, 0.35);
  const berry = new THREE.SphereGeometry(0.26, 24, 18);
  const left = new THREE.Mesh(berry, skin);
  left.position.set(-0.2, -0.22, 0);
  const right = new THREE.Mesh(berry, skin);
  right.position.set(0.22, -0.32, 0.02);
  right.scale.setScalar(0.92);

  const stemMat = metal(0x2f7d32, 0x0a2a0c, { metalness: 0.3, roughness: 0.6, emissiveIntensity: 0.2 });
  const stemGeo = new THREE.TorusGeometry(0.3, 0.028, 8, 20, Math.PI * 0.55);
  const stemL = new THREE.Mesh(stemGeo, stemMat);
  stemL.position.set(-0.2, 0.06, 0);
  stemL.rotation.z = Math.PI * 0.55;
  const stemR = new THREE.Mesh(stemGeo, stemMat);
  stemR.position.set(0.22, -0.04, 0.02);
  stemR.rotation.z = Math.PI * 0.32;

  const leaf = new THREE.Mesh(
    new THREE.ExtrudeGeometry(shapeFromPoints([[0, 0], [0.28, 0.14], [0.44, 0.02], [0.2, -0.12]]), { ...EXTRUDE, depth: 0.05, bevelSize: 0.015, bevelThickness: 0.015 }),
    metal(0x4caf50, 0x123d15, { metalness: 0.2, roughness: 0.5, emissiveIntensity: 0.25 }),
  );
  leaf.position.set(0.0, 0.3, 0);

  g.add(left, right, stemL, stemR, leaf);
  return g;
}

function buildLemon(def) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.SphereGeometry(0.34, 28, 20), glossy(def.color, def.glow, 0.4));
  body.scale.set(1.28, 0.86, 0.86);
  const nubGeo = new THREE.SphereGeometry(0.08, 12, 10);
  const nubL = new THREE.Mesh(nubGeo, glossy(0xffe680, def.glow, 0.4));
  nubL.position.set(-0.46, 0, 0);
  const nubR = nubL.clone();
  nubR.position.x = 0.46;
  g.add(body, nubL, nubR);
  return g;
}

function buildGrape(def) {
  const g = new THREE.Group();
  const skin = glossy(def.color, def.glow, 0.35);
  const berry = new THREE.SphereGeometry(0.17, 18, 14);
  const layout = [
    [-0.18, 0.2], [0.18, 0.2], [0, 0.04],
    [-0.3, -0.1], [0.3, -0.1], [-0.15, -0.24], [0.15, -0.24], [0, -0.44],
  ];
  layout.forEach(([x, y], i) => {
    const m = new THREE.Mesh(berry, skin);
    m.position.set(x, y, (i % 3) * 0.05 - 0.05);
    g.add(m);
  });
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.22, 8), metal(0x5d4037, 0x1a0f0a, { metalness: 0.2, roughness: 0.7, emissiveIntensity: 0.1 }));
  stem.position.set(0, 0.44, 0);
  g.add(stem);
  return g;
}

function buildBell(def) {
  const g = new THREE.Group();
  const profile = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const y = -0.34 + t * 0.72;
    const r = 0.42 * Math.pow(1 - t, 0.62) + 0.04;
    profile.push(new THREE.Vector2(r, y));
  }
  profile.push(new THREE.Vector2(0.055, 0.42));
  const body = new THREE.Mesh(new THREE.LatheGeometry(profile, 32), metal(def.color, def.glow, { emissiveIntensity: 0.5, roughness: 0.18 }));

  const lip = new THREE.Mesh(new THREE.TorusGeometry(0.44, 0.05, 10, 32), metal(0xfff0b0, def.glow, { emissiveIntensity: 0.6 }));
  lip.position.y = -0.34;
  lip.rotation.x = Math.PI / 2;

  const clapper = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), metal(0x3a2a00, 0x140d00, { emissiveIntensity: 0.2 }));
  clapper.position.y = -0.42;

  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.08, 0.025, 8, 20), metal(0xfff0b0, def.glow, { emissiveIntensity: 0.5 }));
  ring.position.y = 0.48;

  g.add(body, lip, clapper, ring);
  return g;
}

function buildBar(def) {
  const g = new THREE.Group();
  const plate = new THREE.Mesh(
    new THREE.ExtrudeGeometry(roundedRect(1.0, 0.56, 0.12), { ...EXTRUDE, depth: 0.14 }),
    metal(0x1b1b22, 0x000000, { metalness: 0.85, roughness: 0.3, emissiveIntensity: 0 }),
  );
  const barMat = metal(def.color, def.glow, { emissiveIntensity: 0.55, roughness: 0.22 });
  for (let i = 0; i < 3; i++) {
    const bar = new THREE.Mesh(new THREE.ExtrudeGeometry(roundedRect(0.78, 0.11, 0.05), { ...EXTRUDE, depth: 0.06, bevelSize: 0.015, bevelThickness: 0.015 }), barMat);
    bar.position.set(0, 0.17 - i * 0.17, 0.16);
    g.add(bar);
  }
  g.add(plate);
  return g;
}

function buildSeven(def) {
  const pts = [
    [-0.34, 0.46], [0.36, 0.46], [0.36, 0.3], [0.06, -0.46],
    [-0.14, -0.46], [0.16, 0.28], [-0.34, 0.28],
  ];
  const mesh = new THREE.Mesh(
    new THREE.ExtrudeGeometry(shapeFromPoints(pts), { ...EXTRUDE, depth: 0.2 }),
    metal(def.color, def.glow, { emissiveIntensity: 0.7, roughness: 0.15 }),
  );
  const g = new THREE.Group();
  g.add(mesh);
  return g;
}

function buildDiamond(def) {
  const g = new THREE.Group();
  // Deliberately a standard material, not a physical one. `transmission` makes
  // three.js render the entire opaque scene a second time into a transmission
  // target every frame, and MeshPhysicalMaterial drags the whole physical shader
  // path into the bundle - both for one symbol a few dozen pixels across. A low
  // roughness standard material with some transparency reads the same at size.
  const mat = new THREE.MeshStandardMaterial({
    color: def.color,
    emissive: def.glow,
    emissiveIntensity: 0.75,
    metalness: 0.25,
    roughness: 0.08,
    transparent: true,
    opacity: 0.82,
  });
  const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.46, 0), mat);
  gem.scale.set(1, 1.15, 0.8);
  const halo = new THREE.Mesh(
    new THREE.TorusGeometry(0.42, 0.02, 6, 28),
    new THREE.MeshStandardMaterial({ color: 0xbdf3ff, emissive: 0x40e0ff, emissiveIntensity: 1.1, metalness: 0.2, roughness: 0.4 }),
  );
  halo.rotation.x = Math.PI / 2;
  g.add(gem, halo);
  return g;
}

function buildWild(def) {
  const pts = [
    [-0.5, 0.42], [-0.3, 0.42], [-0.16, -0.06], [0, 0.26], [0.16, -0.06],
    [0.3, 0.42], [0.5, 0.42], [0.26, -0.44], [0.08, -0.44], [0, -0.16],
    [-0.08, -0.44], [-0.26, -0.44],
  ];
  const mesh = new THREE.Mesh(
    new THREE.ExtrudeGeometry(shapeFromPoints(pts), { ...EXTRUDE, depth: 0.22 }),
    new THREE.MeshStandardMaterial({ color: def.color, emissive: def.color, emissiveIntensity: 0.9, metalness: 0.75, roughness: 0.2 }),
  );
  const g = new THREE.Group();
  g.add(mesh);
  return g;
}

function buildScatter(def) {
  const g = new THREE.Group();
  const star = new THREE.Mesh(
    new THREE.ExtrudeGeometry(starShape(5, 0.52, 0.22), { ...EXTRUDE, depth: 0.18 }),
    new THREE.MeshStandardMaterial({ color: def.color, emissive: 0xffb300, emissiveIntensity: 1.0, metalness: 0.85, roughness: 0.18 }),
  );
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.56, 0.035, 10, 40),
    new THREE.MeshStandardMaterial({ color: 0xfff3c4, emissive: 0xffd54f, emissiveIntensity: 0.8, metalness: 0.9, roughness: 0.25 }),
  );
  g.add(star, ring);
  return g;
}

const BUILDERS = {
  [SYM.CHERRY]: buildCherry,
  [SYM.LEMON]: buildLemon,
  [SYM.GRAPE]: buildGrape,
  [SYM.BELL]: buildBell,
  [SYM.BAR]: buildBar,
  [SYM.SEVEN]: buildSeven,
  [SYM.DIAMOND]: buildDiamond,
  [SYM.WILD]: buildWild,
  [SYM.SCATTER]: buildScatter,
};

const prototypes = new Map();

/** Prototype for a symbol id, built on first use. */
export function symbolPrototype(id) {
  if (!prototypes.has(id)) {
    const def = SYMBOLS[id];
    prototypes.set(id, fit(BUILDERS[id](def)));
  }
  return prototypes.get(id);
}

/** A clone ready to mount on a reel. Shares geometry and material. */
export function createSymbolMesh(id) {
  const mesh = symbolPrototype(id).clone(true);
  mesh.userData.symbolId = id;
  return mesh;
}
