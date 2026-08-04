/**
 * Cabinet geometry: shroud, bezel, side wings, marquee housing, button deck and
 * the light tubes that give the bloom pass something to chew on.
 */

import { Transform } from 'ogl';
import { REEL_COUNT, ROW_COUNT, SYM } from '../../game/symbols.js';
import { CELL_HEIGHT, REEL_WIDTH } from './reel.js';
import { box, cylinder, roundedBox, plane } from './geometry.js';
import { createGeometryCache, materialMesh } from './material.js';

export const WINDOW_HALF_W = (REEL_COUNT * REEL_WIDTH) / 2;
// One extra cell of height, split half above and half below the payline rows,
// so the window previews the symbol about to nudge in or out (half, full,
// full, full, half - four symbols' worth of vertical space for three rows).
export const WINDOW_HALF_H = ((ROW_COUNT + 1) * CELL_HEIGHT) / 2;

/** Opening in the marquee lip that the dot matrix shows through. */
export const MATRIX_WINDOW_W = 7.5;
export const MATRIX_WINDOW_H = 1.45;

/** And the one above it, for the top box. Shorter, and a shade narrower. */
export const TOPBOX_WINDOW_W = 7.4;
export const TOPBOX_WINDOW_H = 1.6;
/** How far the top box sits above the marquee. */
export const TOPBOX_RISE = 1.95;

/** Cell centre in cabinet space. */
export function cellPosition(reel, row) {
  return {
    x: (reel - (REEL_COUNT - 1) / 2) * REEL_WIDTH,
    y: (1 - row) * CELL_HEIGHT,
    z: 0,
  };
}

/**
 * Every neon part gets its own material (not a shared cache entry) so the stage
 * can breathe each one independently. That is only a uniform bag now, not a
 * separate shader program.
 */
function neonMaterial(material, color, intensity = 3.2) {
  return material.unique({ color: 0xffffff, emissive: color, emissiveIntensity: intensity, metalness: 0.1, roughness: 0.5, opacity: 1 });
}

/**
 * A rectangle with a rectangular hole, built as four boxes: above, below, left
 * and right of the hole. Our extruder cannot punch holes, and this is simpler
 * than the original shape-with-hole geometry anyway.
 */
function frameBoxes(gl, geo, mat, outerW, outerH, holeW, holeH, depth) {
  const topH = (outerH - holeH) / 2;
  const sideW = (outerW - holeW) / 2;
  const parts = [];
  const push = (w, h, x, y) => {
    // A hole wider or taller than the frame leaves no border on that side. Without
    // this the negative extent builds an inside-out box, which reads as a stray
    // dark wedge poking out of the frame.
    if (w <= 0 || h <= 0) return;
    // Keyed by the box itself, not by which frame asked for it: opposite sides
    // of one frame are the same box, and so is every one of the fifteen win
    // frames. Keying on the caller instead would share the wrong mesh the first
    // time two frames of different sizes passed the same name.
    const mesh = materialMesh(gl, geo(`box:${w.toFixed(4)}:${h.toFixed(4)}:${depth}`, () => box(w, h, depth)), mat);
    mesh.position.set(x, y, 0);
    parts.push(mesh);
  };
  push(outerW, topH, 0, (holeH + topH) / 2);   // above
  push(outerW, topH, 0, -(holeH + topH) / 2);  // below
  push(sideW, holeH, (holeW + sideW) / 2, 0);  // right
  push(sideW, holeH, -(holeW + sideW) / 2, 0); // left
  return parts;
}

export function buildCabinet({ gl, material, drumRadius, createSymbol }) {
  const group = new Transform();
  const interactive = [];
  const neonParts = [];
  const geo = createGeometryCache(gl);

  // Chrome is deliberately rough: a near-mirror finish throws specular
  // highlights far above the bloom threshold and washes the whole frame out.
  const chrome = material({ color: 0xb2bccc, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.9, roughness: 0.42, opacity: 1 });
  const darkMetal = material({ color: 0x171a24, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.75, roughness: 0.42, opacity: 1 });
  const shell = material({ color: 0x2a1040, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.5, roughness: 0.38, opacity: 1 });

  const bezelZ = 0.62;
  // Thin enough that the reels fill almost the entire cabinet face - just
  // enough margin for the fascia to mask the round drums behind it.
  const outerW = WINDOW_HALF_W * 2 + 0.4;
  const outerH = WINDOW_HALF_H * 2 + 0.3;

  // --- interior shroud: five planes so the front stays open ----------------
  // Double-sided: the planes face inwards, so back-face culling would erase them.
  const shroudMat = material({ color: 0x08080e, emissive: 0x000000, emissiveIntensity: 0, metalness: 0.2, roughness: 0.95, opacity: 1 }, { cullFace: false });
  const depth = drumRadius * 2 + 1.2;
  const shroud = new Transform();
  const halfW = WINDOW_HALF_W + 0.6;
  const halfH = drumRadius + 0.8;

  const planeGeo = (key, w, h) => geo(key, () => plane(w, h));
  const back = materialMesh(gl, planeGeo('shroud-back', halfW * 2, halfH * 2), shroudMat);
  back.position.z = -depth;
  const top = materialMesh(gl, planeGeo('shroud-cap', halfW * 2, depth), shroudMat);
  top.rotation.x = Math.PI / 2;
  top.position.set(0, halfH, -depth / 2);
  const bottom = materialMesh(gl, planeGeo('shroud-cap', halfW * 2, depth), shroudMat);
  bottom.rotation.x = Math.PI / 2;
  bottom.position.set(0, -halfH, -depth / 2);
  const left = materialMesh(gl, planeGeo('shroud-side', depth, halfH * 2), shroudMat);
  left.rotation.y = Math.PI / 2;
  left.position.set(-halfW, 0, -depth / 2);
  const right = materialMesh(gl, planeGeo('shroud-side', depth, halfH * 2), shroudMat);
  right.rotation.y = Math.PI / 2;
  right.position.set(halfW, 0, -depth / 2);
  for (const m of [back, top, bottom, left, right]) m.setParent(shroud);
  shroud.setParent(group);

  // --- fascia: masks the drums outside the window --------------------------
  // Only as deep as it takes to reach behind the marquee housing above and the
  // button deck below, both of which mask everything past that. Sizing it to the
  // whole drum instead left a bare slab standing proud above the marquee.
  const FASCIA_OVERLAP = 0.92;
  const fasciaOuterW = outerW + 0.2;
  const fasciaOuterH = WINDOW_HALF_H * 2 + FASCIA_OVERLAP * 2;
  const fascia = frameBoxes(gl, geo, shell, fasciaOuterW, fasciaOuterH, WINDOW_HALF_W * 2, WINDOW_HALF_H * 2, 0.2);
  for (const m of fascia) { m.position.z += bezelZ - 0.14; m.setParent(group); }

  // Reel dividers.
  for (let i = 1; i < REEL_COUNT; i++) {
    const x = (i - REEL_COUNT / 2) * REEL_WIDTH;
    const div = materialMesh(gl, geo('divider', () => roundedBox(0.05, WINDOW_HALF_H * 2, 0.32, 0.02)), darkMetal);
    div.position.set(x, 0, bezelZ - 0.02);
    div.setParent(group);
  }

  // --- neon tubes around the bezel ---------------------------------------
  const tubeMatA = neonMaterial(material, 0x00e5ff, 1.5);
  const tubeMatB = neonMaterial(material, 0xff2bd6, 1.35);
  const tubeR = 0.05;
  // Each tube stops at the centreline of the two it meets, so the four join into
  // one rectangle. Running every tube the full span instead left all four corners
  // with a stub of tube overhanging past the joint.
  const tubeInset = 0.12;
  const tubeSpanW = outerW - tubeInset * 2;
  const tubeSpanH = outerH - tubeInset * 2;
  const tubeDefs = [
    { len: tubeSpanW, x: 0, y: tubeSpanH / 2, rot: [0, 0, Math.PI / 2], mat: tubeMatA },
    { len: tubeSpanW, x: 0, y: -tubeSpanH / 2, rot: [0, 0, Math.PI / 2], mat: tubeMatA },
    { len: tubeSpanH, x: -tubeSpanW / 2, y: 0, rot: [0, 0, 0], mat: tubeMatB },
    { len: tubeSpanH, x: tubeSpanW / 2, y: 0, rot: [0, 0, 0], mat: tubeMatB },
  ];
  for (const t of tubeDefs) {
    const tube = materialMesh(gl, geo(`tube-${t.len.toFixed(3)}`, () => cylinder(tubeR, tubeR, t.len, 12)), t.mat);
    tube.rotation.set(...t.rot);
    tube.position.set(t.x, t.y, bezelZ + 0.2);
    tube.setParent(group);
    neonParts.push(tube);
  }

  // --- side wings ---------------------------------------------------------
  for (const sign of [-1, 1]) {
    const wing = materialMesh(gl, geo('wing', () => roundedBox(0.55, outerH + 1.6, 2.6, 0.12)), shell);
    wing.position.set(sign * (outerW / 2 + 0.2), -0.3, bezelZ - 1.0);
    wing.setParent(group);

    const stripMat = neonMaterial(material, sign < 0 ? 0xff2bd6 : 0x00e5ff, 1.35);
    const strip = materialMesh(gl, geo('wing-strip', () => box(0.1, outerH + 1.0, 0.1)), stripMat);
    strip.position.set(sign * (outerW / 2 + 0.2), -0.3, bezelZ + 0.35);
    strip.setParent(group);
    neonParts.push(strip);
  }

  // --- marquee lip ---------------------------------------------------------
  const marqueeY = outerH / 2 + 1.35;

  // A frame, not a plate - no backing box, so nothing sits above the dot
  // matrix but the chrome lip and the neon tube over it.
  const lipOuterW = outerW + 1.0, lipOuterH = 2.0;
  const housingLip = frameBoxes(gl, geo, chrome, lipOuterW, lipOuterH, MATRIX_WINDOW_W, MATRIX_WINDOW_H, 0.14);
  for (const m of housingLip) { m.position.y += marqueeY; m.position.z += bezelZ + 0.22; m.setParent(group); }

  const topTubeMat = neonMaterial(material, 0xffc400, 1.6);
  const topTube = materialMesh(gl, geo('marquee-tube', () => cylinder(0.055, 0.055, outerW + 0.9, 12)), topTubeMat);
  topTube.rotation.z = Math.PI / 2;
  topTube.position.set(0, marqueeY + 1.02, bezelZ + 0.25);
  topTube.setParent(group);
  neonParts.push(topTube);

  // --- top box housing -----------------------------------------------------
  // The same lip again, higher and shorter, with its own tube capping the
  // machine. Built from the same helper so the two housings are visibly a pair
  // rather than two different ideas stacked on each other.
  const topBoxY = marqueeY + TOPBOX_RISE;
  const topBoxLip = frameBoxes(gl, geo, chrome, lipOuterW, TOPBOX_WINDOW_H + 0.5, TOPBOX_WINDOW_W, TOPBOX_WINDOW_H, 0.14);
  for (const m of topBoxLip) { m.position.y += topBoxY; m.position.z += bezelZ + 0.22; m.setParent(group); }

  const crownTubeMat = neonMaterial(material, 0xff2bd6, 1.5);
  const crownTube = materialMesh(gl, geo('marquee-tube', () => cylinder(0.055, 0.055, outerW + 0.9, 12)), crownTubeMat);
  crownTube.rotation.z = Math.PI / 2;
  crownTube.position.set(0, topBoxY + TOPBOX_WINDOW_H / 2 + 0.3, bezelZ + 0.25);
  crownTube.setParent(group);
  neonParts.push(crownTube);

  // --- button deck --------------------------------------------------------
  const deck = new Transform();
  const deckY = -outerH / 2 - 0.92;
  const deckPlate = materialMesh(gl, geo('deck-plate', () => roundedBox(outerW + 0.5, 1.45, 0.5, 0.12)), darkMetal);
  deckPlate.setParent(deck);

  const deckEdge = materialMesh(gl, geo('deck-edge', () => roundedBox(outerW + 0.6, 0.12, 0.6, 0.05)), chrome);
  deckEdge.position.set(0, 0.75, 0.05);
  deckEdge.setParent(deck);

  const buttons = [];
  const makeButton = (name, x, y, radius, colorHex) => {
    const holder = new Transform();
    const rim = materialMesh(gl, geo(`btn-rim-${radius}`, () => cylinder(radius + 0.05, radius + 0.06, 0.12, 28)), chrome);
    rim.rotation.x = Math.PI / 2;
    rim.setParent(holder);

    // Button caps animate independently (each lights up separately), so each
    // needs its own uniform bag rather than a shared cache entry. Cull back
    // faces despite being transparent - the cap is a closed cylinder, and
    // drawing its inside through the front looks muddy.
    const capMaterial = material.unique(
      { color: colorHex, emissive: colorHex, emissiveIntensity: 0.35, metalness: 0.35, roughness: 0.3, opacity: 0.95 },
      { cullFace: gl.BACK },
    );
    const cap = materialMesh(gl, geo(`btn-cap-${radius}`, () => cylinder(radius, radius * 0.94, 0.16, 28)), capMaterial);
    cap.rotation.x = Math.PI / 2;
    cap.position.z = 0.08;
    cap.setParent(holder);

    // Invisible hit disc: these buttons are the only way to nudge or hold, and
    // on a small phone the visible cap is barely 24px across. Sized just inside
    // the button pitch so neighbouring discs never overlap and steal the pick.
    // OGL's raycaster does not skip invisible meshes, and the renderer skips
    // drawing them, so this costs no draw call.
    const hit = materialMesh(gl, geo(`btn-hit-${radius}`, () => cylinder(radius * 1.45, radius * 1.45, 0.3, 12)), chrome);
    hit.rotation.x = Math.PI / 2;
    hit.position.z = 0.08;
    hit.visible = false;
    hit.setParent(holder);

    holder.position.set(x, y, 0.3);
    // `baseColor` is the moulded colour of the cap, kept so a button that tints
    // itself for a feature has something to ease back to afterwards. Taken from
    // the uniform rather than converted again, so it is already linear.
    holder.userData = {
      name, cap, capMaterial, baseZ: 0.3, enabled: true, litColor: colorHex,
      baseColor: capMaterial.uniforms.uColor.value.slice(),
    };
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
  const plinth = materialMesh(gl, geo('plinth', () => roundedBox(outerW + 1.4, 2.4, 2.2, 0.18)), shell);
  plinth.position.set(0, deckY - 2.0, bezelZ - 0.7);
  plinth.setParent(group);

  const plinthGlowMat = neonMaterial(material, 0x00e5ff, 0.9);
  const plinthGlow = materialMesh(gl, geo('plinth-glow', () => box(outerW + 1.0, 0.1, 0.1)), plinthGlowMat);
  plinthGlow.position.set(0, deckY - 1.1, bezelZ + 0.45);
  plinthGlow.setParent(group);
  neonParts.push(plinthGlow);

  // --- win frames: one per cell, hidden until a line pays -----------------
  // One material shared by all 15 frames; the stage animates its uOpacity,
  // uEmissive and uEmissiveIntensity uniforms once per frame.
  const frameMaterial = material.unique(
    { color: 0x101018, emissive: 0xffd54f, emissiveIntensity: 1.0, metalness: 0.2, roughness: 0.5, opacity: 0 },
    { transparent: true, cullFace: gl.BACK, depthWrite: false },
  );

  const frames = [];
  const fw = REEL_WIDTH * 0.92, fh = CELL_HEIGHT * 0.94, fth = 0.06;
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    frames.push([]);
    for (let row = 0; row < ROW_COUNT; row++) {
      const holder = new Transform();
      // Every cell's frame is the same size, so all fifteen share one pair of
      // boxes rather than tessellating sixty.
      const parts = frameBoxes(gl, geo, frameMaterial, fw, fh, fw - fth * 2, fh - fth * 2, 0.04);
      for (const m of parts) m.setParent(holder);
      const p = cellPosition(reel, row);
      holder.position.set(p.x, p.y, 0.46);
      holder.visible = false;
      holder.setParent(group);
      frames[reel].push(holder);
    }
  }

  // --- hold-and-spin plaques ----------------------------------------------
  // A locked cell is a lit tile standing in front of the window with the bonus
  // symbol held on its face, so the drum behind it can carry on turning for the
  // cells that are still in play. Fifteen of them cover the whole window, which
  // is exactly what a filled grid should look like.
  //
  // Built on demand rather than at boot: this is a one-in-three-hundred-spins
  // feature, and forty-five meshes is not a cost to pay on every load for it.
  let plaques = null;
  const buildPlaques = () => {
    if (plaques) return plaques;
    plaques = [];
    const pw = REEL_WIDTH * 0.9, ph = CELL_HEIGHT * 0.92;
    const plaqueGeo = geo('plaque', () => roundedBox(pw, ph, 0.16, 0.06));
    for (let reel = 0; reel < REEL_COUNT; reel++) {
      plaques.push([]);
      for (let row = 0; row < ROW_COUNT; row++) {
        const holder = new Transform();
        // Its own material: each plaque is tinted by what it is worth and pops
        // in on its own beat, so none of this can be shared.
        const plaqueMaterial = material.unique({
          color: 0x14141c, emissive: 0xff5a1f, emissiveIntensity: 1.0,
          metalness: 0.6, roughness: 0.3, opacity: 1,
        });
        const tile = materialMesh(gl, plaqueGeo, plaqueMaterial);
        tile.setParent(holder);

        const symbol = createSymbol(SYM.BONUS, holder);
        symbol.position.z = 0.12;
        symbol.scale.set(0.62, 0.62, 0.62);

        const p = cellPosition(reel, row);
        // In front of the drums, behind the win frames at 0.46 - a locked cell
        // can still be framed like any other winning one.
        holder.position.set(p.x, p.y, 0.38);
        holder.visible = false;
        holder.setParent(group);
        plaques[reel].push({ holder, material: plaqueMaterial });
      }
    }
    return plaques;
  };

  return {
    group, buttons, interactive, neonParts, frames, frameMaterial, buildPlaques,
    marqueeY, topBoxY, bezelZ, outerW, outerH, deck,
  };
}
