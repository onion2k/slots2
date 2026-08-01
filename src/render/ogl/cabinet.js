/**
 * Cabinet geometry: shroud, bezel, side wings, marquee housing, button deck and
 * the light tubes that give the bloom pass something to chew on.
 */

import { Transform, Mesh, Geometry, Program } from 'ogl';
import { REEL_COUNT, ROW_COUNT } from '../../game/symbols.js';
import { CELL_HEIGHT, REEL_WIDTH } from './reel.js';
import { box, cylinder, sphere, roundedBox, torus, plane } from './geometry.js';
import { standardVertex, standardFragment, materialUniforms } from './lighting.js';

export const WINDOW_HALF_W = (REEL_COUNT * REEL_WIDTH) / 2;
export const WINDOW_HALF_H = (ROW_COUNT * CELL_HEIGHT) / 2;

/** Opening in the marquee lip that the dot matrix shows through. */
export const MATRIX_WINDOW_W = 7.5;
export const MATRIX_WINDOW_H = 1.45;

/** Cell centre in cabinet space. */
export function cellPosition(reel, row) {
  return {
    x: (reel - (REEL_COUNT - 1) / 2) * REEL_WIDTH,
    y: (1 - row) * CELL_HEIGHT,
    z: 0,
  };
}

/**
 * Every neon part gets its own program (not the shared cache) so the stage can
 * breathe each one independently, exactly like the three version giving every
 * `neon()` call a fresh material instance.
 */
function neonProgram(gl, lightUniforms, color, intensity = 3.2) {
  return new Program(gl, {
    vertex: standardVertex,
    fragment: standardFragment,
    uniforms: { ...lightUniforms, ...materialUniforms({ color: 0xffffff, emissive: color, emissiveIntensity: intensity, metalness: 0.1, roughness: 0.5 }) },
  });
}

/**
 * A rectangle with a rectangular hole, built as four boxes: above, below, left
 * and right of the hole. Our extruder cannot punch holes, and this is simpler
 * than the original shape-with-hole geometry anyway.
 */
function frameBoxes(gl, program, outerW, outerH, holeW, holeH, depth) {
  const topH = (outerH - holeH) / 2;
  const sideW = (outerW - holeW) / 2;
  const parts = [];
  const push = (w, h, x, y) => {
    const geometry = new Geometry(gl, box(w, h, depth));
    const mesh = new Mesh(gl, { geometry, program });
    mesh.position.set(x, y, 0);
    parts.push(mesh);
  };
  push(outerW, topH, 0, (holeH + topH) / 2);   // above
  push(outerW, topH, 0, -(holeH + topH) / 2);  // below
  push(sideW, holeH, (holeW + sideW) / 2, 0);  // right
  push(sideW, holeH, -(holeW + sideW) / 2, 0); // left
  return parts;
}

export function buildCabinet({ gl, material, lightUniforms, drumRadius }) {
  const group = new Transform();
  const interactive = [];
  const neonParts = [];

  // Chrome is deliberately rough: a near-mirror finish throws specular
  // highlights far above the bloom threshold and washes the whole frame out.
  const chrome = material({ color: 0xb2bccc, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.9, roughness: 0.42, opacity: 1 });
  const darkMetal = material({ color: 0x171a24, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.75, roughness: 0.42, opacity: 1 });
  const shell = material({ color: 0x2a1040, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.5, roughness: 0.38, opacity: 1 });
  const grilleMaterial = darkMetal;

  const bezelZ = 0.62;
  const outerW = WINDOW_HALF_W * 2 + 1.7;
  const outerH = WINDOW_HALF_H * 2 + 1.0;

  // --- interior shroud: five planes so the front stays open ----------------
  const shroudProgram = new Program(gl, {
    vertex: standardVertex,
    fragment: standardFragment,
    uniforms: { ...lightUniforms, ...materialUniforms({ color: 0x08080e, metalness: 0.2, roughness: 0.95, opacity: 1 }) },
    cullFace: false,
  });
  const depth = drumRadius * 2 + 1.2;
  const shroud = new Transform();
  const halfW = WINDOW_HALF_W + 0.6;
  const halfH = drumRadius + 0.8;

  const planeGeo = (w, h) => new Geometry(gl, plane(w, h));
  const back = new Mesh(gl, { geometry: planeGeo(halfW * 2, halfH * 2), program: shroudProgram });
  back.position.z = -depth;
  const top = new Mesh(gl, { geometry: planeGeo(halfW * 2, depth), program: shroudProgram });
  top.rotation.x = Math.PI / 2;
  top.position.set(0, halfH, -depth / 2);
  const bottom = new Mesh(gl, { geometry: planeGeo(halfW * 2, depth), program: shroudProgram });
  bottom.rotation.x = Math.PI / 2;
  bottom.position.set(0, -halfH, -depth / 2);
  const left = new Mesh(gl, { geometry: planeGeo(depth, halfH * 2), program: shroudProgram });
  left.rotation.y = Math.PI / 2;
  left.position.set(-halfW, 0, -depth / 2);
  const right = new Mesh(gl, { geometry: planeGeo(depth, halfH * 2), program: shroudProgram });
  right.rotation.y = Math.PI / 2;
  right.position.set(halfW, 0, -depth / 2);
  for (const m of [back, top, bottom, left, right]) m.setParent(shroud);
  shroud.setParent(group);

  // --- fascia: tall enough to hide the parts of the drums outside the window
  const fasciaOuterW = outerW + 1.0;
  const fasciaOuterH = (drumRadius + 1.1) * 2;
  const fascia = frameBoxes(gl, shell, fasciaOuterW, fasciaOuterH, WINDOW_HALF_W * 2, WINDOW_HALF_H * 2, 0.2);
  for (const m of fascia) { m.position.z += bezelZ - 0.14; m.setParent(group); }

  // --- bezel: the decorative frame that sits on top of the fascia ---------
  const bezel = frameBoxes(gl, darkMetal, outerW, outerH, WINDOW_HALF_W * 2, WINDOW_HALF_H * 2, 0.34);
  for (const m of bezel) { m.position.z += bezelZ; m.setParent(group); }

  // Chrome lip around the window opening.
  const lipThickness = 0.07;
  const lips = [
    { w: WINDOW_HALF_W * 2 + lipThickness * 2, h: lipThickness, x: 0, y: WINDOW_HALF_H },
    { w: WINDOW_HALF_W * 2 + lipThickness * 2, h: lipThickness, x: 0, y: -WINDOW_HALF_H },
    { w: lipThickness, h: WINDOW_HALF_H * 2, x: -WINDOW_HALF_W, y: 0 },
    { w: lipThickness, h: WINDOW_HALF_H * 2, x: WINDOW_HALF_W, y: 0 },
  ];
  for (const l of lips) {
    const m = new Mesh(gl, { geometry: new Geometry(gl, roundedBox(l.w, l.h, 0.5, 0.03)), program: chrome });
    m.position.set(l.x, l.y, bezelZ + 0.05);
    m.setParent(group);
  }

  // Reel dividers.
  for (let i = 1; i < REEL_COUNT; i++) {
    const x = (i - REEL_COUNT / 2) * REEL_WIDTH;
    const div = new Mesh(gl, { geometry: new Geometry(gl, roundedBox(0.05, WINDOW_HALF_H * 2, 0.32, 0.02)), program: darkMetal });
    div.position.set(x, 0, bezelZ - 0.02);
    div.setParent(group);
  }

  // --- neon tubes around the bezel ---------------------------------------
  const tubeMatA = neonProgram(gl, lightUniforms, 0x00e5ff, 1.5);
  const tubeMatB = neonProgram(gl, lightUniforms, 0xff2bd6, 1.35);
  const tubeR = 0.05;
  const tubeDefs = [
    { len: outerW, x: 0, y: outerH / 2 - 0.12, rot: [0, 0, Math.PI / 2], mat: tubeMatA },
    { len: outerW, x: 0, y: -outerH / 2 + 0.12, rot: [0, 0, Math.PI / 2], mat: tubeMatA },
    { len: outerH, x: -outerW / 2 + 0.12, y: 0, rot: [0, 0, 0], mat: tubeMatB },
    { len: outerH, x: outerW / 2 - 0.12, y: 0, rot: [0, 0, 0], mat: tubeMatB },
  ];
  for (const t of tubeDefs) {
    const tube = new Mesh(gl, { geometry: new Geometry(gl, cylinder(tubeR, tubeR, t.len, 12)), program: t.mat });
    tube.rotation.set(...t.rot);
    tube.position.set(t.x, t.y, bezelZ + 0.2);
    tube.setParent(group);
    neonParts.push(tube);
  }

  // --- side wings ---------------------------------------------------------
  const grilleRingGeo = [];
  // radialSeg/tubularSeg well above the old 6/20: at 6 segments round the tube's
  // cross-section, the per-vertex normal still interpolates correctly (winding
  // checks out clean) but the specular highlight from the point lights changes
  // direction in visible discrete steps around the ring - Mach banding that reads
  // as a toothed/broken circle on this reflective a material. More segments
  // narrows each step below the eye's sensitivity to it.
  for (let r = 0; r < 5; r++) grilleRingGeo.push(new Geometry(gl, torus(0.06 + r * 0.05, 0.012, 14, 40)));

  for (const sign of [-1, 1]) {
    const wing = new Mesh(gl, { geometry: new Geometry(gl, roundedBox(0.55, outerH + 1.6, 2.6, 0.12)), program: shell });
    wing.position.set(sign * (outerW / 2 + 0.2), -0.3, bezelZ - 1.0);
    wing.setParent(group);

    const stripProgram = neonProgram(gl, lightUniforms, sign < 0 ? 0xff2bd6 : 0x00e5ff, 1.35);
    const strip = new Mesh(gl, { geometry: new Geometry(gl, box(0.1, outerH + 1.0, 0.1)), program: stripProgram });
    strip.position.set(sign * (outerW / 2 + 0.2), -0.3, bezelZ + 0.35);
    strip.setParent(group);
    neonParts.push(strip);

    // Speaker grille.
    const grille = new Transform();
    for (let r = 0; r < 5; r++) {
      const ring = new Mesh(gl, { geometry: grilleRingGeo[r], program: grilleMaterial });
      ring.setParent(grille);
    }
    grille.position.set(sign * (outerW / 2 + 0.2), outerH / 2 + 0.35, bezelZ + 0.3);
    grille.rotation.y = sign * 0.1;
    grille.setParent(group);
  }

  // --- marquee housing ----------------------------------------------------
  const marqueeY = outerH / 2 + 1.35;
  const housing = new Mesh(gl, { geometry: new Geometry(gl, roundedBox(outerW + 0.9, 2.4, 0.7, 0.14)), program: shell });
  housing.position.set(0, marqueeY, bezelZ - 0.15);
  housing.setParent(group);

  // The lip is a frame, not a plate - the dot matrix shows through the hole.
  const lipOuterW = outerW + 1.0, lipOuterH = 2.0;
  const housingLip = frameBoxes(gl, chrome, lipOuterW, lipOuterH, MATRIX_WINDOW_W, MATRIX_WINDOW_H, 0.14);
  for (const m of housingLip) { m.position.y += marqueeY; m.position.z += bezelZ + 0.22; m.setParent(group); }

  const topTubeProgram = neonProgram(gl, lightUniforms, 0xffc400, 1.6);
  const topTube = new Mesh(gl, { geometry: new Geometry(gl, cylinder(0.055, 0.055, outerW + 0.9, 12)), program: topTubeProgram });
  topTube.rotation.z = Math.PI / 2;
  topTube.position.set(0, marqueeY + 1.02, bezelZ + 0.25);
  topTube.setParent(group);
  neonParts.push(topTube);

  // Bulb chase around the marquee.
  // The chase only ever has two states, so two shared programs cover all the
  // bulbs; the stage swaps `bulb.program` between them instead of animating 26
  // separate uniform sets.
  const bulbMaterials = {
    lit: neonProgram(gl, lightUniforms, 0xfff0c0, 1.7),
    dim: neonProgram(gl, lightUniforms, 0xfff0c0, 0.15),
  };
  const bulbs = [];
  const bulbGeo = new Geometry(gl, sphere(0.07, 10, 8));
  const bulbCount = 26;
  for (let i = 0; i < bulbCount; i++) {
    const t = i / bulbCount;
    const bulb = new Mesh(gl, { geometry: bulbGeo, program: bulbMaterials.dim });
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
    bulb.setParent(group);
    bulbs.push(bulb);
  }

  // --- button deck --------------------------------------------------------
  const deck = new Transform();
  const deckY = -outerH / 2 - 0.92;
  const deckPlate = new Mesh(gl, { geometry: new Geometry(gl, roundedBox(outerW + 0.5, 1.45, 0.5, 0.12)), program: darkMetal });
  deckPlate.setParent(deck);

  const deckEdge = new Mesh(gl, { geometry: new Geometry(gl, roundedBox(outerW + 0.6, 0.12, 0.6, 0.05)), program: chrome });
  deckEdge.position.set(0, 0.75, 0.05);
  deckEdge.setParent(deck);

  const buttons = [];
  const makeButton = (name, x, y, radius, colorHex) => {
    const holder = new Transform();
    const rim = new Mesh(gl, { geometry: new Geometry(gl, cylinder(radius + 0.05, radius + 0.06, 0.12, 28)), program: chrome });
    rim.rotation.x = Math.PI / 2;
    rim.setParent(holder);

    // Button caps animate independently (each lights up separately). The
    // shared material cache would return the *same* program for identical
    // specs, so cached buttons would all animate together - build this one
    // directly instead.
    const capProgram = new Program(gl, {
      vertex: standardVertex,
      fragment: standardFragment,
      uniforms: {
        ...lightUniforms,
        ...materialUniforms({ color: colorHex, emissive: colorHex, emissiveIntensity: 0.35, metalness: 0.35, roughness: 0.3, opacity: 0.95 }),
      },
      transparent: true,
    });
    const cap = new Mesh(gl, { geometry: new Geometry(gl, cylinder(radius, radius * 0.94, 0.16, 28)), program: capProgram });
    cap.rotation.x = Math.PI / 2;
    cap.position.z = 0.08;
    cap.setParent(holder);

    // Invisible hit disc: these buttons are the only way to nudge or hold, and
    // on a small phone the visible cap is barely 24px across. Sized just inside
    // the button pitch so neighbouring discs never overlap and steal the pick.
    // OGL's raycaster does not skip invisible meshes, and the renderer skips
    // drawing them, so this costs no draw call.
    const hit = new Mesh(gl, { geometry: new Geometry(gl, cylinder(radius * 1.45, radius * 1.45, 0.3, 12)), program: chrome });
    hit.rotation.x = Math.PI / 2;
    hit.position.z = 0.08;
    hit.visible = false;
    hit.setParent(holder);

    holder.position.set(x, y, 0.3);
    holder.userData = { name, cap, capProgram, baseZ: 0.3, enabled: true, litColor: colorHex };
    holder.setParent(deck);
    buttons.push(holder);
    interactive.push(hit);
    return holder;
  };

  // Nudge and hold are the only things the deck does; spinning and skipping are
  // handled by the DOM controls. With the deck to themselves the reel buttons
  // sit centred and are large enough to be a comfortable touch target.
  for (let i = 0; i < REEL_COUNT; i++) {
    const x = (i - (REEL_COUNT - 1) / 2) * REEL_WIDTH;
    makeButton(`reel-${i}`, x, -0.05, 0.38, 0x1f6feb);
  }

  deck.position.set(0, deckY, bezelZ + 0.5);
  deck.rotation.x = -0.42;
  deck.setParent(group);

  // --- plinth -------------------------------------------------------------
  const plinth = new Mesh(gl, { geometry: new Geometry(gl, roundedBox(outerW + 1.4, 2.4, 2.2, 0.18)), program: shell });
  plinth.position.set(0, deckY - 2.0, bezelZ - 0.7);
  plinth.setParent(group);

  const plinthGlowProgram = neonProgram(gl, lightUniforms, 0x00e5ff, 0.9);
  const plinthGlow = new Mesh(gl, { geometry: new Geometry(gl, box(outerW + 1.0, 0.1, 0.1)), program: plinthGlowProgram });
  plinthGlow.position.set(0, deckY - 1.1, bezelZ + 0.45);
  plinthGlow.setParent(group);
  neonParts.push(plinthGlow);

  // --- win frames: one per cell, hidden until a line pays -----------------
  // One shared program used by all 15 frames; the stage animates its uOpacity,
  // uEmissive and uEmissiveIntensity uniforms once per frame.
  const frameMaterial = new Program(gl, {
    vertex: standardVertex,
    fragment: standardFragment,
    uniforms: {
      ...lightUniforms,
      ...materialUniforms({ color: 0x101018, emissive: 0xffd54f, emissiveIntensity: 1.0, metalness: 0.2, roughness: 0.5, opacity: 0 }),
    },
    transparent: true,
    depthWrite: false,
  });

  const frames = [];
  const fw = REEL_WIDTH * 0.92, fh = CELL_HEIGHT * 0.94, fth = 0.06;
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    frames.push([]);
    for (let row = 0; row < ROW_COUNT; row++) {
      const holder = new Transform();
      const parts = frameBoxes(gl, frameMaterial, fw, fh, fw - fth * 2, fh - fth * 2, 0.04);
      for (const m of parts) m.setParent(holder);
      const p = cellPosition(reel, row);
      holder.position.set(p.x, p.y, 0.46);
      holder.visible = false;
      holder.setParent(group);
      frames[reel].push(holder);
    }
  }

  return {
    group, buttons, interactive, neonParts, bulbs, bulbMaterials, frames, frameMaterial,
    marqueeY, bezelZ, outerW, outerH, deck,
  };
}
