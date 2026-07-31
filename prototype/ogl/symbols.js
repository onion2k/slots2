/**
 * Symbol models for the spike, mirroring src/render/symbols3d.js so the two
 * renderers can be compared like for like.
 *
 * Each symbol is described as a list of parts; `buildSymbol` computes the union
 * bounds and applies the same centre-and-fit that the three version does.
 */

import { Transform, Mesh, Geometry, Program } from 'ogl';
import { SYM, SYMBOLS } from '../../src/game/symbols.js';
import {
  extrudePolygon, lathe, roundedBox, octahedron, sphere, cylinder, torus,
  starOutline, roundedRectOutline,
} from './geometry.js';
import { standardVertex, standardFragment, materialUniforms } from './lighting.js';

// Matching three's EXTRUDE options, which is where the edge catch-lights come from.
const BEVEL = { size: 0.035, thickness: 0.035, segments: 3 };
const SMALL_BEVEL = { size: 0.015, thickness: 0.015, segments: 2 };

const metal = (color, emissive, o = {}) => ({
  color, emissive, metalness: o.metalness ?? 0.9, roughness: o.roughness ?? 0.25,
  emissiveIntensity: o.emissiveIntensity ?? 0.6, opacity: o.opacity ?? 1,
});
const glossy = (color, emissive, emissiveIntensity = 0.45) => ({
  color, emissive, metalness: 0.15, roughness: 0.18, emissiveIntensity, opacity: 1,
});

/**
 * Programs are shared between every part using the same material, exactly as
 * three shares a material instance. The light uniform objects are shared by
 * reference so updating them once updates every program.
 */
export function createMaterialCache(gl, lightUniforms) {
  const cache = new Map();
  return function material(spec) {
    const key = JSON.stringify(spec);
    if (!cache.has(key)) {
      cache.set(key, new Program(gl, {
        vertex: standardVertex,
        fragment: standardFragment,
        uniforms: { ...lightUniforms, ...materialUniforms(spec) },
        transparent: spec.opacity < 1,
        cullFace: spec.opacity < 1 ? false : gl.BACK,
      }));
    }
    return cache.get(key);
  };
}

function geometryCache(gl) {
  const cache = new Map();
  return (key, make) => {
    if (!cache.has(key)) cache.set(key, new Geometry(gl, make()));
    return cache.get(key);
  };
}

// --- part lists per symbol -------------------------------------------------

function partsFor(id, geo) {
  const def = SYMBOLS[id];
  switch (id) {
    case SYM.CHERRY: {
      const skin = glossy(def.color, def.glow, 0.35);
      const berry = geo('berry', () => sphere(0.26, 20, 14));
      const stemGeo = geo('cherryStem', () => torus(0.3, 0.028, 6, 14, Math.PI * 0.55));
      const stemMat = metal(0x2f7d32, 0x0a2a0c, { metalness: 0.3, roughness: 0.6, emissiveIntensity: 0.2 });
      return [
        { geometry: berry, material: skin, position: [-0.2, -0.22, 0] },
        { geometry: berry, material: skin, position: [0.22, -0.32, 0.02], scale: [0.92, 0.92, 0.92] },
        { geometry: stemGeo, material: stemMat, position: [-0.2, 0.06, 0], rotation: [0, 0, Math.PI * 0.55] },
        { geometry: stemGeo, material: stemMat, position: [0.22, -0.04, 0.02], rotation: [0, 0, Math.PI * 0.32] },
        {
          geometry: geo('leaf', () => extrudePolygon([[0, 0], [0.28, 0.14], [0.44, 0.02], [0.2, -0.12]], 0.05, SMALL_BEVEL)),
          material: metal(0x4caf50, 0x123d15, { metalness: 0.2, roughness: 0.5, emissiveIntensity: 0.25 }),
          position: [0, 0.3, 0],
        },
      ];
    }
    case SYM.LEMON: {
      const body = geo('lemonBody', () => sphere(0.34, 22, 16));
      const nub = geo('lemonNub', () => sphere(0.08, 10, 8));
      return [
        { geometry: body, material: glossy(def.color, def.glow, 0.4), scale: [1.28, 0.86, 0.86] },
        { geometry: nub, material: glossy(0xffe680, def.glow, 0.4), position: [-0.46, 0, 0] },
        { geometry: nub, material: glossy(0xffe680, def.glow, 0.4), position: [0.46, 0, 0] },
      ];
    }
    case SYM.GRAPE: {
      const skin = glossy(def.color, def.glow, 0.35);
      const berry = geo('grapeBerry', () => sphere(0.17, 14, 10));
      const layout = [
        [-0.18, 0.2], [0.18, 0.2], [0, 0.04], [-0.3, -0.1],
        [0.3, -0.1], [-0.15, -0.24], [0.15, -0.24], [0, -0.44],
      ];
      const parts = layout.map(([x, y], i) => ({
        geometry: berry, material: skin, position: [x, y, (i % 3) * 0.05 - 0.05],
      }));
      parts.push({
        geometry: geo('grapeStem', () => cylinder(0.035, 0.045, 0.22, 8)),
        material: metal(0x5d4037, 0x1a0f0a, { metalness: 0.2, roughness: 0.7, emissiveIntensity: 0.1 }),
        position: [0, 0.44, 0],
      });
      return parts;
    }
    case SYM.BELL: {
      const profile = [];
      for (let i = 0; i <= 12; i++) {
        const t = i / 12;
        profile.push([0.42 * (1 - t) ** 0.62 + 0.04, -0.34 + t * 0.72]);
      }
      profile.push([0.055, 0.42]);
      return [
        { geometry: geo('bellBody', () => lathe(profile, 24)), material: metal(def.color, def.glow, { emissiveIntensity: 0.5, roughness: 0.18 }) },
        { geometry: geo('bellLip', () => torus(0.44, 0.05, 8, 24)), material: metal(0xfff0b0, def.glow, { emissiveIntensity: 0.6 }), position: [0, -0.34, 0], rotation: [Math.PI / 2, 0, 0] },
        { geometry: geo('bellClapper', () => sphere(0.12, 12, 8)), material: metal(0x3a2a00, 0x140d00, { emissiveIntensity: 0.2 }), position: [0, -0.42, 0] },
        { geometry: geo('bellRing', () => torus(0.08, 0.025, 6, 14)), material: metal(0xfff0b0, def.glow, { emissiveIntensity: 0.5 }), position: [0, 0.48, 0] },
      ];
    }
    case SYM.BAR: {
      const barMat = metal(def.color, def.glow, { emissiveIntensity: 0.55, roughness: 0.22 });
      const bar = geo('barBar', () => roundedBox(0.78, 0.11, 0.06, 0.05, 2, SMALL_BEVEL));
      const parts = [{
        geometry: geo('barPlate', () => roundedBox(1.0, 0.56, 0.14, 0.12, 3, BEVEL)),
        material: metal(0x1b1b22, 0x000000, { metalness: 0.85, roughness: 0.3, emissiveIntensity: 0 }),
      }];
      for (let i = 0; i < 3; i++) {
        parts.push({ geometry: bar, material: barMat, position: [0, 0.17 - i * 0.17, 0.12] });
      }
      return parts;
    }
    case SYM.SEVEN:
      return [{
        geometry: geo('seven', () => extrudePolygon([
          [-0.34, 0.46], [0.36, 0.46], [0.36, 0.3], [0.06, -0.46],
          [-0.14, -0.46], [0.16, 0.28], [-0.34, 0.28],
        ], 0.2, BEVEL)),
        material: metal(def.color, def.glow, { emissiveIntensity: 0.7, roughness: 0.15 }),
      }];
    case SYM.DIAMOND:
      return [
        {
          geometry: geo('gem', () => octahedron(0.46)),
          material: { color: def.color, emissive: def.glow, emissiveIntensity: 0.75, metalness: 0.25, roughness: 0.08, opacity: 0.82 },
          scale: [1, 1.15, 0.8],
        },
        {
          geometry: geo('gemHalo', () => torus(0.42, 0.02, 6, 24)),
          material: { color: 0xbdf3ff, emissive: 0x40e0ff, emissiveIntensity: 1.1, metalness: 0.2, roughness: 0.4, opacity: 1 },
          rotation: [Math.PI / 2, 0, 0],
        },
      ];
    case SYM.WILD:
      return [{
        geometry: geo('wild', () => extrudePolygon([
          [-0.5, 0.42], [-0.3, 0.42], [-0.16, -0.06], [0, 0.26], [0.16, -0.06],
          [0.3, 0.42], [0.5, 0.42], [0.26, -0.44], [0.08, -0.44], [0, -0.16],
          [-0.08, -0.44], [-0.26, -0.44],
        ], 0.22, BEVEL)),
        material: { color: def.color, emissive: def.color, emissiveIntensity: 0.9, metalness: 0.75, roughness: 0.2, opacity: 1 },
      }];
    case SYM.SCATTER:
      return [
        {
          geometry: geo('scatterStar', () => extrudePolygon(starOutline(5, 0.52, 0.22), 0.18, BEVEL)),
          material: { color: def.color, emissive: 0xffb300, emissiveIntensity: 1.0, metalness: 0.85, roughness: 0.18, opacity: 1 },
        },
        {
          geometry: geo('scatterRing', () => torus(0.56, 0.035, 8, 28)),
          material: { color: 0xfff3c4, emissive: 0xffd54f, emissiveIntensity: 0.8, metalness: 0.9, roughness: 0.25, opacity: 1 },
        },
      ];
    default:
      return [{
        geometry: geo('fallback', () => roundedRectFallback()),
        material: metal(def.color, def.glow),
      }];
  }
}

function roundedRectFallback() {
  return extrudePolygon(roundedRectOutline(0.7, 0.7, 0.1), 0.15);
}

// --- assembly --------------------------------------------------------------

/** Bounds of a part list, so the symbol can be centred and scaled like three's. */
function partBounds(parts) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    const data = part.geometry.attributes.position.data;
    const [sx, sy, sz] = part.scale ?? [1, 1, 1];
    const [px, py, pz] = part.position ?? [0, 0, 0];
    for (let i = 0; i < data.length; i += 3) {
      const v = [data[i] * sx + px, data[i + 1] * sy + py, data[i + 2] * sz + pz];
      for (let k = 0; k < 3; k++) {
        if (v[k] < min[k]) min[k] = v[k];
        if (v[k] > max[k]) max[k] = v[k];
      }
    }
  }
  return { min, max };
}

export function createSymbolFactory(gl, lightUniforms) {
  const material = createMaterialCache(gl, lightUniforms);
  const geo = geometryCache(gl);
  const specs = new Map();

  return function createSymbol(id, parent) {
    if (!specs.has(id)) {
      const parts = partsFor(id, geo);
      const { min, max } = partBounds(parts);
      const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
      const centre = [(max[0] + min[0]) / 2, (max[1] + min[1]) / 2, (max[2] + min[2]) / 2];
      const scale = 0.78 / (Math.max(size[0], size[1]) || 1);
      specs.set(id, { parts, centre, scale });
    }
    const { parts, centre, scale } = specs.get(id);

    const wrapper = new Transform();
    wrapper.setParent(parent);
    const inner = new Transform();
    inner.setParent(wrapper);
    inner.scale.set(scale, scale, scale);

    for (const part of parts) {
      const mesh = new Mesh(gl, { geometry: part.geometry, program: material(part.material) });
      const [px, py, pz] = part.position ?? [0, 0, 0];
      mesh.position.set(px - centre[0], py - centre[1], pz - centre[2]);
      if (part.rotation) mesh.rotation.set(...part.rotation);
      if (part.scale) mesh.scale.set(...part.scale);
      mesh.setParent(inner);
    }
    return wrapper;
  };
}
