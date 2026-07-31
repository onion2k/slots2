/**
 * Attribute built bundle bytes back to source modules, using the sourcemap.
 *
 * Dependency-free: decodes the VLQ mappings directly, walks each generated
 * segment and charges the bytes up to the next segment to whichever source that
 * segment came from. Run with `npm run analyze`.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = new Map([...CHARS].map((c, i) => [c, i]));

/** Decode one VLQ-encoded segment into its integer fields. */
function decodeVlq(text) {
  const values = [];
  let value = 0;
  let shift = 0;
  for (const ch of text) {
    const digit = LOOKUP.get(ch);
    if (digit === undefined) throw new Error(`bad VLQ char ${ch}`);
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
    } else {
      const negative = value & 1;
      value >>= 1;
      values.push(negative ? (value === 0 ? -0x80000000 : -value) : value);
      value = 0;
      shift = 0;
    }
  }
  return values;
}

/** Bucket a source path into something worth reporting on. */
function bucket(source) {
  const path = source.replace(/^(\.\.\/)+/, '');
  if (path.includes('three/examples/jsm')) {
    return `three/addons/${path.split('three/examples/jsm/')[1]}`;
  }
  if (path.includes('three/build')) return 'three/build (core)';
  if (path.includes('three/src')) {
    const rest = path.split('three/src/')[1];
    // Group by subsystem directory, which is the unit worth reasoning about.
    const parts = rest.split('/');
    return `three/src/${parts.length > 1 ? parts.slice(0, -1).join('/') : rest}`;
  }
  if (path.includes('node_modules')) {
    const parts = path.split('node_modules/')[1].split('/');
    return `node_modules/${parts[0]}`;
  }
  return path;
}

function analyse(mapPath, codePath) {
  const map = JSON.parse(readFileSync(mapPath, 'utf8'));
  const code = readFileSync(codePath, 'utf8');
  const lines = code.split('\n');

  const bytes = new Map();
  let sourceIndex = 0;
  let attributed = 0;

  map.mappings.split(';').forEach((lineMappings, lineNo) => {
    if (!lineMappings) return;
    const lineLength = (lines[lineNo] ?? '').length + 1;
    let column = 0;
    const segments = lineMappings.split(',').map((seg) => {
      const fields = decodeVlq(seg);
      column += fields[0];
      if (fields.length >= 4) sourceIndex += fields[1];
      return { column, source: fields.length >= 4 ? sourceIndex : null };
    });

    segments.forEach((seg, i) => {
      const end = i + 1 < segments.length ? segments[i + 1].column : lineLength;
      const size = Math.max(0, end - seg.column);
      if (seg.source === null) return;
      const name = bucket(map.sources[seg.source] ?? 'unknown');
      bytes.set(name, (bytes.get(name) ?? 0) + size);
      attributed += size;
    });
  });

  return { bytes, attributed, total: code.length };
}

const dir = 'dist/assets';
const jsFile = readdirSync(dir).find((f) => f.endsWith('.js'));
const mapFile = readdirSync(dir).find((f) => f.endsWith('.js.map'));
if (!jsFile || !mapFile) {
  console.error('Build with sourcemaps first: npx vite build --sourcemap');
  process.exit(1);
}

const { bytes, attributed, total } = analyse(join(dir, mapFile), join(dir, jsFile));
const rows = [...bytes.entries()].sort((a, b) => b[1] - a[1]);
const kb = (n) => `${(n / 1024).toFixed(1)} kB`;

console.log(`bundle ${jsFile}: ${kb(total)} total, ${kb(attributed)} attributed\n`);
const limit = Number(process.argv[2] ?? 25);
for (const [name, size] of rows.slice(0, limit)) {
  const pct = ((size / attributed) * 100).toFixed(1).padStart(5);
  console.log(`${kb(size).padStart(10)}  ${pct}%  ${name}`);
}
const rest = rows.slice(limit).reduce((sum, [, size]) => sum + size, 0);
if (rest > 0) console.log(`${kb(rest).padStart(10)}         ...${rows.length - limit} more`);
