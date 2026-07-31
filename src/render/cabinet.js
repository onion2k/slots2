/**
 * Cabinet geometry: shroud, bezel, side wings, marquee housing, button deck and
 * the light tubes that give the bloom pass something to chew on.
 */

import * as THREE from 'three';
import { REEL_COUNT, ROW_COUNT } from '../game/symbols.js';
import { CELL_HEIGHT, REEL_WIDTH } from './reel.js';

export const WINDOW_HALF_W = (REEL_COUNT * REEL_WIDTH) / 2;
export const WINDOW_HALF_H = (ROW_COUNT * CELL_HEIGHT) / 2;

/** Opening in the marquee lip that the dot matrix shows through. */
export const MATRIX_WINDOW_W = 7.5;
export const MATRIX_WINDOW_H = 1.45;

// Chrome is deliberately rough: a near-mirror finish throws specular highlights
// far above the bloom threshold and washes the whole frame out.
const chrome = () => new THREE.MeshStandardMaterial({ color: 0xb2bccc, metalness: 0.9, roughness: 0.42 });
const darkMetal = () => new THREE.MeshStandardMaterial({ color: 0x171a24, metalness: 0.75, roughness: 0.42 });
const shell = () => new THREE.MeshStandardMaterial({ color: 0x2a1040, metalness: 0.5, roughness: 0.38 });

let grilleRings = null;
function grilleRingGeometry(r) {
  if (!grilleRings) {
    grilleRings = [];
    for (let i = 0; i < 5; i++) grilleRings.push(new THREE.TorusGeometry(0.06 + i * 0.05, 0.012, 6, 20));
  }
  return grilleRings[r];
}

let grilleMat = null;
function grilleMaterial() {
  if (!grilleMat) grilleMat = darkMetal();
  return grilleMat;
}

function neon(color, intensity = 3.2) {
  return new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: color, emissiveIntensity: intensity, metalness: 0.1, roughness: 0.5,
  });
}

function roundedBox(w, h, d, r = 0.08) {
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
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: d, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 2, curveSegments: 8,
  });
  geo.translate(0, 0, -d / 2);
  return geo;
}

/** Cell centre in cabinet space. */
export function cellPosition(reel, row) {
  return new THREE.Vector3(
    (reel - (REEL_COUNT - 1) / 2) * REEL_WIDTH,
    (1 - row) * CELL_HEIGHT,
    0,
  );
}

export function buildCabinet({ drumRadius }) {
  const group = new THREE.Group();
  const interactive = [];
  const neonParts = [];

  const bezelZ = 0.62;
  const outerW = WINDOW_HALF_W * 2 + 1.7;
  const outerH = WINDOW_HALF_H * 2 + 1.0;

  // --- interior shroud: five planes so the front stays open ----------------
  const shroudMat = new THREE.MeshStandardMaterial({ color: 0x08080e, metalness: 0.2, roughness: 0.95, side: THREE.DoubleSide });
  const depth = drumRadius * 2 + 1.2;
  const shroud = new THREE.Group();
  const halfW = WINDOW_HALF_W + 0.6;
  const halfH = drumRadius + 0.8;

  const back = new THREE.Mesh(new THREE.PlaneGeometry(halfW * 2, halfH * 2), shroudMat);
  back.position.z = -depth;
  const top = new THREE.Mesh(new THREE.PlaneGeometry(halfW * 2, depth), shroudMat);
  top.rotation.x = Math.PI / 2;
  top.position.set(0, halfH, -depth / 2);
  const bottom = top.clone();
  bottom.position.y = -halfH;
  const left = new THREE.Mesh(new THREE.PlaneGeometry(depth, halfH * 2), shroudMat);
  left.rotation.y = Math.PI / 2;
  left.position.set(-halfW, 0, -depth / 2);
  const right = left.clone();
  right.position.x = halfW;
  shroud.add(back, top, bottom, left, right);
  group.add(shroud);

  /** A rectangle with the reel window punched out of it. */
  const windowedPlate = (w, h, cy = 0) => {
    const plate = new THREE.Shape();
    plate.moveTo(-w / 2, -h / 2 + cy);
    plate.lineTo(w / 2, -h / 2 + cy);
    plate.lineTo(w / 2, h / 2 + cy);
    plate.lineTo(-w / 2, h / 2 + cy);
    plate.closePath();
    const hole = new THREE.Path();
    hole.moveTo(-WINDOW_HALF_W, -WINDOW_HALF_H);
    hole.lineTo(-WINDOW_HALF_W, WINDOW_HALF_H);
    hole.lineTo(WINDOW_HALF_W, WINDOW_HALF_H);
    hole.lineTo(WINDOW_HALF_W, -WINDOW_HALF_H);
    hole.closePath();
    plate.holes.push(hole);
    return plate;
  };

  // --- fascia: tall enough to hide the parts of the drums outside the window
  const fascia = new THREE.Mesh(
    new THREE.ExtrudeGeometry(windowedPlate(outerW + 1.0, drumRadius * 2 + 2.2, -1.1), { depth: 0.2, bevelEnabled: false }),
    shell(),
  );
  fascia.position.z = bezelZ - 0.14;
  group.add(fascia);

  // --- bezel: the decorative frame that sits on top of the fascia ---------
  const bezel = new THREE.Mesh(
    new THREE.ExtrudeGeometry(windowedPlate(outerW, outerH), { depth: 0.34, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 2 }),
    darkMetal(),
  );
  bezel.position.z = bezelZ;
  group.add(bezel);

  // Chrome lip around the window opening.
  const lipMat = chrome();
  const lipThickness = 0.07;
  const lips = [
    { w: WINDOW_HALF_W * 2 + lipThickness * 2, h: lipThickness, x: 0, y: WINDOW_HALF_H },
    { w: WINDOW_HALF_W * 2 + lipThickness * 2, h: lipThickness, x: 0, y: -WINDOW_HALF_H },
    { w: lipThickness, h: WINDOW_HALF_H * 2, x: -WINDOW_HALF_W, y: 0 },
    { w: lipThickness, h: WINDOW_HALF_H * 2, x: WINDOW_HALF_W, y: 0 },
  ];
  for (const l of lips) {
    const m = new THREE.Mesh(roundedBox(l.w, l.h, 0.5, 0.03), lipMat);
    m.position.set(l.x, l.y, bezelZ + 0.05);
    group.add(m);
  }

  // Reel dividers.
  for (let i = 1; i < REEL_COUNT; i++) {
    const x = (i - REEL_COUNT / 2) * REEL_WIDTH;
    const div = new THREE.Mesh(roundedBox(0.05, WINDOW_HALF_H * 2, 0.32, 0.02), darkMetal());
    div.position.set(x, 0, bezelZ - 0.02);
    group.add(div);
  }

  // --- neon tubes around the bezel ---------------------------------------
  const tubeMatA = neon(0x00e5ff, 1.5);
  const tubeMatB = neon(0xff2bd6, 1.35);
  const tubeR = 0.05;
  const tubeDefs = [
    { len: outerW, x: 0, y: outerH / 2 - 0.12, rot: [0, 0, Math.PI / 2], mat: tubeMatA },
    { len: outerW, x: 0, y: -outerH / 2 + 0.12, rot: [0, 0, Math.PI / 2], mat: tubeMatA },
    { len: outerH, x: -outerW / 2 + 0.12, y: 0, rot: [0, 0, 0], mat: tubeMatB },
    { len: outerH, x: outerW / 2 - 0.12, y: 0, rot: [0, 0, 0], mat: tubeMatB },
  ];
  for (const t of tubeDefs) {
    const tube = new THREE.Mesh(new THREE.CylinderGeometry(tubeR, tubeR, t.len, 12), t.mat);
    tube.rotation.set(...t.rot);
    tube.position.set(t.x, t.y, bezelZ + 0.2);
    group.add(tube);
    neonParts.push(tube);
  }

  // --- side wings ---------------------------------------------------------
  for (const sign of [-1, 1]) {
    const wing = new THREE.Mesh(roundedBox(0.55, outerH + 1.6, 2.6, 0.12), shell());
    wing.position.set(sign * (outerW / 2 + 0.2), -0.3, bezelZ - 1.0);
    group.add(wing);

    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.1, outerH + 1.0, 0.1), neon(sign < 0 ? 0xff2bd6 : 0x00e5ff, 1.35));
    strip.position.set(sign * (outerW / 2 + 0.2), -0.3, bezelZ + 0.35);
    group.add(strip);
    neonParts.push(strip);

    // Speaker grille.
    const grille = new THREE.Group();
    for (let r = 0; r < 5; r++) {
      const ring = new THREE.Mesh(grilleRingGeometry(r), grilleMaterial());
      grille.add(ring);
    }
    grille.position.set(sign * (outerW / 2 + 0.2), outerH / 2 + 0.35, bezelZ + 0.3);
    grille.rotation.y = sign * 0.1;
    group.add(grille);
  }

  // --- marquee housing ----------------------------------------------------
  const marqueeY = outerH / 2 + 1.35;
  const housing = new THREE.Mesh(roundedBox(outerW + 0.9, 2.4, 0.7, 0.14), shell());
  housing.position.set(0, marqueeY, bezelZ - 0.15);
  group.add(housing);

  // The lip is a frame, not a plate - the dot matrix shows through the hole.
  const lipOuterW = outerW + 1.0, lipOuterH = 2.0;
  const lipShape = new THREE.Shape();
  lipShape.moveTo(-lipOuterW / 2, -lipOuterH / 2);
  lipShape.lineTo(lipOuterW / 2, -lipOuterH / 2);
  lipShape.lineTo(lipOuterW / 2, lipOuterH / 2);
  lipShape.lineTo(-lipOuterW / 2, lipOuterH / 2);
  lipShape.closePath();
  const lipHole = new THREE.Path();
  const hw = MATRIX_WINDOW_W / 2, hh = MATRIX_WINDOW_H / 2;
  lipHole.moveTo(-hw, -hh);
  lipHole.lineTo(-hw, hh);
  lipHole.lineTo(hw, hh);
  lipHole.lineTo(hw, -hh);
  lipHole.closePath();
  lipShape.holes.push(lipHole);

  const housingLip = new THREE.Mesh(
    new THREE.ExtrudeGeometry(lipShape, { depth: 0.14, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 2 }),
    chrome(),
  );
  housingLip.position.set(0, marqueeY, bezelZ + 0.22);
  group.add(housingLip);

  const topTube = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, outerW + 0.9, 12), neon(0xffc400, 1.6));
  topTube.rotation.z = Math.PI / 2;
  topTube.position.set(0, marqueeY + 1.02, bezelZ + 0.25);
  group.add(topTube);
  neonParts.push(topTube);

  // Bulb chase around the marquee.
  // The chase only ever has two states, so two shared materials cover all the
  // bulbs; cloning one per bulb was 26 materials to express an on/off flag.
  const bulbMaterials = { lit: neon(0xfff0c0, 1.7), dim: neon(0xfff0c0, 0.15) };
  const bulbs = [];
  const bulbGeo = new THREE.SphereGeometry(0.07, 10, 8);
  const bulbCount = 26;
  for (let i = 0; i < bulbCount; i++) {
    const t = i / bulbCount;
    const bulb = new THREE.Mesh(bulbGeo, bulbMaterials.dim);
    const w = outerW + 1.0, h = 2.0;
    // Walk the perimeter of the marquee housing.
    const per = 2 * (w + h);
    let d = t * per;
    let x, y;
    if (d < w) { x = -w / 2 + d; y = h / 2; }
    else if (d < w + h) { x = w / 2; y = h / 2 - (d - w); }
    else if (d < 2 * w + h) { x = w / 2 - (d - w - h); y = -h / 2; }
    else { x = -w / 2; y = -h / 2 + (d - 2 * w - h); }
    bulb.position.set(x, marqueeY + y, bezelZ + 0.3);
    group.add(bulb);
    bulbs.push(bulb);
  }

  // --- button deck --------------------------------------------------------
  const deck = new THREE.Group();
  const deckY = -outerH / 2 - 0.92;
  const deckPlate = new THREE.Mesh(roundedBox(outerW + 0.5, 1.45, 0.5, 0.12), darkMetal());
  deck.add(deckPlate);

  const deckEdge = new THREE.Mesh(roundedBox(outerW + 0.6, 0.12, 0.6, 0.05), chrome());
  deckEdge.position.set(0, 0.75, 0.05);
  deck.add(deckEdge);

  const buttons = [];
  const makeButton = (name, x, y, radius, colorHex, label) => {
    const holder = new THREE.Group();
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(radius + 0.05, radius + 0.06, 0.12, 28), chrome());
    rim.rotation.x = Math.PI / 2;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 0.94, 0.16, 28), new THREE.MeshStandardMaterial({
      color: colorHex, emissive: colorHex, emissiveIntensity: 0.35, metalness: 0.35, roughness: 0.3,
      transparent: true, opacity: 0.95,
    }));
    cap.rotation.x = Math.PI / 2;
    cap.position.z = 0.08;

    // Invisible hit disc: these buttons are the only way to nudge or hold, and
    // on a small phone the visible cap is barely 24px across. Sized just inside
    // the button pitch so neighbouring discs never overlap and steal the pick.
    const hit = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * 1.45, radius * 1.45, 0.3, 12),
      new THREE.MeshBasicMaterial(),
    );
    hit.rotation.x = Math.PI / 2;
    hit.position.z = 0.08;
    hit.visible = false;

    holder.add(rim, cap, hit);
    holder.position.set(x, y, 0.3);
    holder.userData = { name, cap, baseZ: 0.3, label, enabled: true, litColor: new THREE.Color(colorHex) };
    deck.add(holder);
    buttons.push(holder);
    interactive.push(holder);
    return holder;
  };

  // Nudge and hold are the only things the deck does; spinning and skipping are
  // handled by the DOM controls. With the deck to themselves the reel buttons
  // sit centred and are large enough to be a comfortable touch target.
  for (let i = 0; i < REEL_COUNT; i++) {
    const x = (i - (REEL_COUNT - 1) / 2) * REEL_WIDTH;
    makeButton(`reel-${i}`, x, -0.05, 0.38, 0x1f6feb, `REEL ${i + 1}`);
  }

  deck.position.set(0, deckY, bezelZ + 0.5);
  deck.rotation.x = -0.42;
  group.add(deck);

  // --- plinth -------------------------------------------------------------
  const plinth = new THREE.Mesh(roundedBox(outerW + 1.4, 2.4, 2.2, 0.18), shell());
  plinth.position.set(0, deckY - 2.0, bezelZ - 0.7);
  group.add(plinth);

  const plinthGlow = new THREE.Mesh(new THREE.BoxGeometry(outerW + 1.0, 0.1, 0.1), neon(0x00e5ff, 0.9));
  plinthGlow.position.set(0, deckY - 1.1, bezelZ + 0.45);
  group.add(plinthGlow);
  neonParts.push(plinthGlow);

  // --- win frames: one per cell, hidden until a line pays -----------------
  const frames = [];
  const frameMat = new THREE.MeshStandardMaterial({
    color: 0x101018, emissive: 0xffd54f, emissiveIntensity: 1.0, transparent: true, opacity: 0,
    metalness: 0.2, roughness: 0.5,
  });
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    frames.push([]);
    for (let row = 0; row < ROW_COUNT; row++) {
      const shapeOuter = new THREE.Shape();
      const w = REEL_WIDTH * 0.92, h = CELL_HEIGHT * 0.94, th = 0.06;
      shapeOuter.moveTo(-w / 2, -h / 2);
      shapeOuter.lineTo(w / 2, -h / 2);
      shapeOuter.lineTo(w / 2, h / 2);
      shapeOuter.lineTo(-w / 2, h / 2);
      shapeOuter.closePath();
      const inner = new THREE.Path();
      inner.moveTo(-w / 2 + th, -h / 2 + th);
      inner.lineTo(-w / 2 + th, h / 2 - th);
      inner.lineTo(w / 2 - th, h / 2 - th);
      inner.lineTo(w / 2 - th, -h / 2 + th);
      inner.closePath();
      shapeOuter.holes.push(inner);

      const frame = new THREE.Mesh(new THREE.ShapeGeometry(shapeOuter), frameMat);
      const p = cellPosition(reel, row);
      frame.position.set(p.x, p.y, 0.46);
      frame.visible = false;
      group.add(frame);
      frames[reel].push(frame);
    }
  }

  return {
    group, buttons, interactive, neonParts, bulbs, bulbMaterials, frames, frameMaterial: frameMat,
    marqueeY, bezelZ, outerW, outerH, deck,
  };
}
