/**
 * Geometry generators for the OGL spike.
 *
 * OGL ships Box / Sphere / Cylinder / Torus / Plane. These are the ones this
 * game needs on top of that, and they are the honest cost of leaving three:
 * lathe, extruded polygons (with triangulation), rounded boxes and octahedra.
 *
 * Every generator returns plain typed arrays, ready for `new Geometry(gl, ...)`.
 */

/** Build indexed geometry from flat vertex/normal lists. */
function build(positions, normals, indices) {
  return {
    position: { size: 3, data: new Float32Array(positions) },
    normal: { size: 3, data: new Float32Array(normals) },
    index: { data: indices.length > 65535 ? new Uint32Array(indices) : new Uint16Array(indices) },
  };
}

function faceNormal(a, b, c) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

// ---------------------------------------------------------------------------
// polygon triangulation (ear clipping) - enough for simple, non-self-crossing
// outlines, which is all the symbol shapes are.
// ---------------------------------------------------------------------------

function signedArea(pts) {
  let sum = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

function pointInTriangle(p, a, b, c) {
  const d1 = (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1]);
  const d2 = (p[0] - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (p[1] - c[1]);
  const d3 = (p[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (p[1] - a[1]);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/** Triangulate a simple polygon, returning index triples into `pts`. */
export function triangulate(pts) {
  const n = pts.length;
  if (n < 3) return [];
  const ccw = signedArea(pts) > 0;
  const remaining = [...Array(n).keys()];
  if (!ccw) remaining.reverse();

  const out = [];
  let guard = 0;
  while (remaining.length > 3 && guard++ < n * n) {
    let clipped = false;
    for (let i = 0; i < remaining.length; i++) {
      const i0 = remaining[(i + remaining.length - 1) % remaining.length];
      const i1 = remaining[i];
      const i2 = remaining[(i + 1) % remaining.length];
      const a = pts[i0], b = pts[i1], c = pts[i2];

      // Convex corner?
      if ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]) <= 0) continue;

      // No other vertex inside the candidate ear?
      let contains = false;
      for (const j of remaining) {
        if (j === i0 || j === i1 || j === i2) continue;
        if (pointInTriangle(pts[j], a, b, c)) { contains = true; break; }
      }
      if (contains) continue;

      out.push([i0, i1, i2]);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (remaining.length === 3) out.push([remaining[0], remaining[1], remaining[2]]);
  return out;
}

// ---------------------------------------------------------------------------
// generators
// ---------------------------------------------------------------------------

/**
 * Offset a CCW outline inward by `distance`, mitred at the corners.
 *
 * The miter factor is clamped so a very sharp corner cannot fire the vertex off
 * to infinity - the star's inner points and the 7's notch are sharp enough to
 * matter.
 */
function insetOutline(pts, distance) {
  const n = pts.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n], cur = pts[i], next = pts[(i + 1) % n];
    let e1x = cur[0] - prev[0], e1y = cur[1] - prev[1];
    const l1 = Math.hypot(e1x, e1y) || 1; e1x /= l1; e1y /= l1;
    let e2x = next[0] - cur[0], e2y = next[1] - cur[1];
    const l2 = Math.hypot(e2x, e2y) || 1; e2x /= l2; e2y /= l2;

    // Inward edge normals for a counter-clockwise outline.
    const n1x = -e1y, n1y = e1x;
    const n2x = -e2y, n2y = e2x;
    let bx = n1x + n2x, by = n1y + n2y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-6) { bx = n1x; by = n1y; } else { bx /= bl; by /= bl; }

    const miter = distance / Math.max(0.25, bx * n1x + by * n1y);
    out.push([cur[0] + bx * miter, cur[1] + by * miter]);
  }
  return out;
}

/**
 * Extrude a flat outline along Z, optionally with a chamfered edge.
 *
 * The bevel is what three's ExtrudeGeometry gives for free, and it is not
 * cosmetic detail: the chamfer ring carries a normal between the cap and the
 * wall, so it catches the key light and draws a bright edge around the symbol.
 * Without it the shapes read noticeably flatter.
 *
 * Rings run from the cap plane (fully inset) round a quarter turn to the wall
 * (not inset), matching three's cos/sin parameterisation.
 */
export function extrudePolygon(outline, depth = 0.2, bevel = {}) {
  let pts = outline;
  if (signedArea(pts) < 0) pts = [...pts].reverse();

  const half = depth / 2;
  const { size = 0, segments = 3 } = bevel;
  const thickness = Math.min(bevel.thickness ?? size, half);
  const bevelled = size > 0 && thickness > 0;

  const positions = [], normals = [], indices = [];
  let next = 0;
  const push = (p, n) => {
    positions.push(p[0], p[1], p[2]);
    normals.push(n[0], n[1], n[2]);
    return next++;
  };
  /**
   * Vertices must be given counter-clockwise as seen from OUTSIDE the surface.
   * That makes faceNormal point outward and makes GL treat the face as
   * front-facing, so it survives back-face culling. Getting this backwards is
   * invisible in a normals debug view but silently culls the whole face.
   */
  const quad = (v0, v1, v2, v3) => {
    const nrm = faceNormal(v0, v1, v2);
    const a = push(v0, nrm), b = push(v1, nrm), c = push(v2, nrm), d = push(v3, nrm);
    indices.push(a, b, c, a, c, d);
  };

  // Rings of the chamfer, outermost (wall) last.
  const rings = [];
  if (bevelled) {
    for (let k = 0; k <= segments; k++) {
      const a = (k / segments) * (Math.PI / 2);
      rings.push({ pts: insetOutline(pts, size * Math.cos(a)), z: half - thickness * Math.sin(a) });
    }
  } else {
    rings.push({ pts, z: half });
  }

  const capPts = rings[0].pts;
  const wallZ = rings[rings.length - 1].z;

  // Caps, built on the innermost ring.
  for (const [a, b, c] of triangulate(capPts)) {
    const fa = [capPts[a][0], capPts[a][1], half];
    const fb = [capPts[b][0], capPts[b][1], half];
    const fc = [capPts[c][0], capPts[c][1], half];
    indices.push(push(fa, [0, 0, 1]), push(fb, [0, 0, 1]), push(fc, [0, 0, 1]));
    const ba = [capPts[a][0], capPts[a][1], -half];
    const bb = [capPts[b][0], capPts[b][1], -half];
    const bc = [capPts[c][0], capPts[c][1], -half];
    indices.push(push(bc, [0, 0, -1]), push(bb, [0, 0, -1]), push(ba, [0, 0, -1]));
  }

  const n = pts.length;

  // Chamfer rings, mirrored front and back.
  for (let k = 0; k < rings.length - 1; k++) {
    const inner = rings[k], outer = rings[k + 1];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      quad(
        [inner.pts[i][0], inner.pts[i][1], inner.z],
        [outer.pts[i][0], outer.pts[i][1], outer.z],
        [outer.pts[j][0], outer.pts[j][1], outer.z],
        [inner.pts[j][0], inner.pts[j][1], inner.z],
      );
      quad(
        [inner.pts[j][0], inner.pts[j][1], -inner.z],
        [outer.pts[j][0], outer.pts[j][1], -outer.z],
        [outer.pts[i][0], outer.pts[i][1], -outer.z],
        [inner.pts[i][0], inner.pts[i][1], -inner.z],
      );
    }
  }

  // Straight wall between the two chamfers.
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    quad([p[0], p[1], -wallZ], [q[0], q[1], -wallZ], [q[0], q[1], wallZ], [p[0], p[1], wallZ]);
  }

  return build(positions, normals, indices);
}

/** Revolve a 2D profile (x = radius, y = height) around the Y axis. */
export function lathe(profile, segments = 24) {
  const positions = [], normals = [], indices = [];
  const rows = profile.length;

  for (let s = 0; s <= segments; s++) {
    const theta = (s / segments) * Math.PI * 2;
    const cos = Math.cos(theta), sin = Math.sin(theta);
    for (let r = 0; r < rows; r++) {
      const [radius, y] = profile[r];
      positions.push(radius * cos, y, radius * sin);

      // Normal from the profile tangent, rotated into place.
      const prev = profile[Math.max(0, r - 1)];
      const nextP = profile[Math.min(rows - 1, r + 1)];
      const dx = nextP[0] - prev[0], dy = nextP[1] - prev[1];
      const len = Math.hypot(dx, dy) || 1;
      const nr = dy / len, ny = -dx / len;
      normals.push(nr * cos, ny, nr * sin);
    }
  }

  for (let s = 0; s < segments; s++) {
    for (let r = 0; r < rows - 1; r++) {
      const a = s * rows + r, b = a + rows, c = a + 1, d = b + 1;
      // Wound so the faces point outward, matching the normal attribute.
      indices.push(a, c, b, c, d, b);
    }
  }
  return build(positions, normals, indices);
}

/** Box with rounded corners in the XY plane, extruded (and chamfered) along Z. */
export function roundedBox(w, h, d, radius = 0.08, cornerSegments = 4, bevel = { size: 0.02, thickness: 0.02, segments: 2 }) {
  const r = Math.min(radius, w / 2, h / 2);
  const outline = [];
  const corners = [
    [w / 2 - r, h / 2 - r, 0],
    [-w / 2 + r, h / 2 - r, Math.PI / 2],
    [-w / 2 + r, -h / 2 + r, Math.PI],
    [w / 2 - r, -h / 2 + r, -Math.PI / 2],
  ];
  for (const [cx, cy, start] of corners) {
    for (let i = 0; i <= cornerSegments; i++) {
      const a = start + (i / cornerSegments) * (Math.PI / 2);
      outline.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  }
  return extrudePolygon(outline, d, bevel);
}

/** Axis-aligned box, flat shaded. */
export function box(w = 1, h = 1, d = 1) {
  return roundedBox(w, h, d, 0.0001, 1, { size: 0, thickness: 0, segments: 1 });
}

export function octahedron(radius = 1) {
  const v = [
    [radius, 0, 0], [-radius, 0, 0], [0, radius, 0],
    [0, -radius, 0], [0, 0, radius], [0, 0, -radius],
  ];
  const faces = [
    [0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4],
    [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5],
  ];
  const positions = [], normals = [], indices = [];
  let next = 0;
  for (const [a, b, c] of faces) {
    const n = faceNormal(v[a], v[b], v[c]);
    for (const i of [a, b, c]) {
      positions.push(...v[i]);
      normals.push(...n);
      indices.push(next++);
    }
  }
  return build(positions, normals, indices);
}

/** Sphere, matching three's segment conventions closely enough to compare. */
export function sphere(radius = 1, widthSeg = 16, heightSeg = 12) {
  const positions = [], normals = [], indices = [];
  for (let y = 0; y <= heightSeg; y++) {
    const v = y / heightSeg;
    for (let x = 0; x <= widthSeg; x++) {
      const u = x / widthSeg;
      const nx = -Math.cos(u * Math.PI * 2) * Math.sin(v * Math.PI);
      const ny = Math.cos(v * Math.PI);
      const nz = Math.sin(u * Math.PI * 2) * Math.sin(v * Math.PI);
      positions.push(nx * radius, ny * radius, nz * radius);
      normals.push(nx, ny, nz);
    }
  }
  const stride = widthSeg + 1;
  for (let y = 0; y < heightSeg; y++) {
    for (let x = 0; x < widthSeg; x++) {
      const a = y * stride + x, b = a + stride;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return build(positions, normals, indices);
}

export function cylinder(radiusTop = 1, radiusBottom = 1, height = 1, segments = 24, capped = true) {
  const positions = [], normals = [], indices = [];
  const half = height / 2;
  const slope = (radiusBottom - radiusTop) / height;

  for (let s = 0; s <= segments; s++) {
    const theta = (s / segments) * Math.PI * 2;
    const cos = Math.cos(theta), sin = Math.sin(theta);
    const len = Math.hypot(1, slope);
    for (const [r, y] of [[radiusTop, half], [radiusBottom, -half]]) {
      positions.push(r * cos, y, r * sin);
      normals.push((cos * 1) / len, slope / len, (sin * 1) / len);
    }
  }
  for (let s = 0; s < segments; s++) {
    const a = s * 2, b = a + 1, c = a + 2, d = a + 3;
    indices.push(a, c, b, c, d, b);
  }

  if (capped) {
    for (const [r, y, ny] of [[radiusTop, half, 1], [radiusBottom, -half, -1]]) {
      if (r <= 0) continue;
      const centre = positions.length / 3;
      positions.push(0, y, 0);
      normals.push(0, ny, 0);
      const start = positions.length / 3;
      for (let s = 0; s <= segments; s++) {
        const theta = (s / segments) * Math.PI * 2;
        positions.push(Math.cos(theta) * r, y, Math.sin(theta) * r);
        normals.push(0, ny, 0);
      }
      for (let s = 0; s < segments; s++) {
        if (ny > 0) indices.push(centre, start + s + 1, start + s);
        else indices.push(centre, start + s, start + s + 1);
      }
    }
  }
  return build(positions, normals, indices);
}

export function torus(radius = 1, tube = 0.3, radialSeg = 8, tubularSeg = 24, arc = Math.PI * 2) {
  const positions = [], normals = [], indices = [];
  for (let j = 0; j <= radialSeg; j++) {
    for (let i = 0; i <= tubularSeg; i++) {
      const u = (i / tubularSeg) * arc;
      const v = (j / radialSeg) * Math.PI * 2;
      const cx = radius * Math.cos(u), cy = radius * Math.sin(u);
      const x = (radius + tube * Math.cos(v)) * Math.cos(u);
      const y = (radius + tube * Math.cos(v)) * Math.sin(u);
      const z = tube * Math.sin(v);
      positions.push(x, y, z);
      const nx = x - cx, ny = y - cy;
      const len = Math.hypot(nx, ny, z) || 1;
      normals.push(nx / len, ny / len, z / len);
    }
  }
  const stride = tubularSeg + 1;
  for (let j = 1; j <= radialSeg; j++) {
    for (let i = 1; i <= tubularSeg; i++) {
      const a = (stride * j) + i - 1;
      const b = (stride * (j - 1)) + i - 1;
      const c = (stride * (j - 1)) + i;
      const d = (stride * j) + i;
      indices.push(a, b, d, b, c, d);
    }
  }
  return build(positions, normals, indices);
}

export function plane(width = 1, height = 1) {
  const w = width / 2, h = height / 2;
  return build(
    [-w, -h, 0, w, -h, 0, w, h, 0, -w, h, 0],
    [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    [0, 1, 2, 0, 2, 3],
  );
}

// ---------------------------------------------------------------------------
// outline helpers
// ---------------------------------------------------------------------------

export function starOutline(spikes, outer, inner) {
  const pts = [];
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / (spikes * 2)) * Math.PI * 2 - Math.PI / 2;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return pts;
}

export function roundedRectOutline(w, h, r, segments = 3) {
  const pts = [];
  const corners = [
    [w / 2 - r, h / 2 - r, 0],
    [-w / 2 + r, h / 2 - r, Math.PI / 2],
    [-w / 2 + r, -h / 2 + r, Math.PI],
    [w / 2 - r, -h / 2 + r, -Math.PI / 2],
  ];
  for (const [cx, cy, start] of corners) {
    for (let i = 0; i <= segments; i++) {
      const a = start + (i / segments) * (Math.PI / 2);
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  }
  return pts;
}

/**
 * Check that triangle winding agrees with the normal attribute.
 *
 * GL decides facing from screen-space winding, not from the normal you supply,
 * so a geometry can carry perfectly correct normals and still be culled away
 * entirely - which is exactly what happened to the extruded walls, the lathe and
 * the cylinder here. Nothing throws and a normals debug view looks right, so it
 * is worth asserting explicitly.
 *
 * Returns the fraction of triangles whose winding disagrees with their normals.
 */
export function windingErrorRate({ position, normal, index }) {
  const pos = position.data, nrm = normal.data, idx = index.data;
  let bad = 0, total = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const [i0, i1, i2] = [idx[t] * 3, idx[t + 1] * 3, idx[t + 2] * 3];
    const ux = pos[i1] - pos[i0], uy = pos[i1 + 1] - pos[i0 + 1], uz = pos[i1 + 2] - pos[i0 + 2];
    const vx = pos[i2] - pos[i0], vy = pos[i2 + 1] - pos[i0 + 1], vz = pos[i2 + 2] - pos[i0 + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    if (Math.hypot(fx, fy, fz) < 1e-12) continue;
    const ax = (nrm[i0] + nrm[i1] + nrm[i2]) / 3;
    const ay = (nrm[i0 + 1] + nrm[i1 + 1] + nrm[i2 + 1]) / 3;
    const az = (nrm[i0 + 2] + nrm[i1 + 2] + nrm[i2 + 2]) / 3;
    total++;
    if (fx * ax + fy * ay + fz * az < 0) bad++;
  }
  return total ? bad / total : 0;
}

/**
 * Absolute orientation check for a closed mesh.
 *
 * windingErrorRate only proves winding and normals agree with each other - a
 * generator that has both inverted passes it. The signed volume of a closed mesh
 * is positive only when its triangles are wound counter-clockwise as seen from
 * outside, which pins the orientation down absolutely.
 *
 * Returns the signed volume; negative means the whole surface is inside out.
 */
export function signedVolume({ position, index }) {
  const pos = position.data, idx = index.data;
  let total = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
    const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];
    total += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return total / 6;
}

