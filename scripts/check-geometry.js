/**
 * Orientation check for the OGL spike's geometry generators.
 *
 * Three separate bugs in this spike were inverted face winding: the extruded
 * walls, the lathe and the cylinder. None of them threw, none showed up in a
 * normals debug view, and the only symptom was that surfaces were quietly culled
 * and the render came out dark. This makes that failure loud.
 *
 * Two checks, because one is not enough:
 *   - windingErrorRate: triangle winding agrees with the normal attribute.
 *   - signedVolume: the mesh is not inside out. A generator with BOTH winding
 *     and normals inverted passes the first check and fails this one.
 *
 * Run with `npm run check:geometry`.
 */

import {
  extrudePolygon, lathe, roundedBox, box, octahedron, sphere, cylinder, torus, plane,
  starOutline, roundedRectOutline, windingErrorRate, signedVolume,
} from '../src/render/ogl/geometry.js';

const bellProfile = [];
for (let i = 0; i <= 12; i++) {
  const t = i / 12;
  bellProfile.push([0.42 * (1 - t) ** 0.62 + 0.04, -0.34 + t * 0.72]);
}
bellProfile.push([0.055, 0.42]);

const BEVEL = { size: 0.035, thickness: 0.035, segments: 3 };

// Closed meshes: both checks apply.
const closed = {
  'lathe (bell)': lathe(bellProfile, 24),
  'cylinder': cylinder(1, 1, 2, 24),
  'cylinder (cone)': cylinder(0.4, 1, 2, 16),
  'sphere': sphere(1, 16, 12),
  'torus': torus(1, 0.3, 8, 24),
  'octahedron': octahedron(1),
  'extrude (flat)': extrudePolygon([[-1, -1], [1, -1], [1, 1], [-1, 1]], 0.4),
  'extrude (bevel)': extrudePolygon([[-1, -1], [1, -1], [1, 1], [-1, 1]], 0.4, BEVEL),
  'extrude (star)': extrudePolygon(starOutline(5, 0.52, 0.22), 0.18, BEVEL),
  'extrude (seven)': extrudePolygon([
    [-0.34, 0.46], [0.36, 0.46], [0.36, 0.3], [0.06, -0.46],
    [-0.14, -0.46], [0.16, 0.28], [-0.34, 0.28],
  ], 0.2, BEVEL),
  'extrude (wild)': extrudePolygon([
    [-0.5, 0.42], [-0.3, 0.42], [-0.16, -0.06], [0, 0.26], [0.16, -0.06],
    [0.3, 0.42], [0.5, 0.42], [0.26, -0.44], [0.08, -0.44], [0, -0.16],
    [-0.08, -0.44], [-0.26, -0.44],
  ], 0.22, BEVEL),
  'roundedBox': roundedBox(1, 0.5, 0.2, 0.08, 4),
  'box': box(1, 0.5, 0.2),
  'roundedRect outline': extrudePolygon(roundedRectOutline(1, 0.5, 0.1), 0.2, BEVEL),
};

// Open surfaces: winding vs normals only; signed volume is meaningless.
const open = {
  'plane': plane(1, 1),
  'torus (arc)': torus(0.3, 0.028, 6, 14, Math.PI * 0.55),
};

let failures = 0;
const line = (ok, name, detail) => {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name.padEnd(22)} ${detail}`);
};

console.log('closed meshes (winding + orientation)');
for (const [name, geo] of Object.entries(closed)) {
  const winding = windingErrorRate(geo);
  const volume = signedVolume(geo);
  line(
    winding === 0 && volume > 0,
    name,
    `inverted=${(winding * 100).toFixed(1)}%  volume=${volume.toFixed(4)}`,
  );
}

console.log('\nopen surfaces (winding only)');
for (const [name, geo] of Object.entries(open)) {
  const winding = windingErrorRate(geo);
  line(winding === 0, name, `inverted=${(winding * 100).toFixed(1)}%`);
}

console.log(failures === 0 ? '\nall geometry correctly oriented' : `\n${failures} generator(s) inside out`);
process.exit(failures === 0 ? 0 : 1);
