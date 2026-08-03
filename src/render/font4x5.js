/**
 * 4x5 bitmap font for the dot matrix display - the small one.
 *
 * The 5x7 face fits 16 characters across the 96-dot panel, which a win line
 * ("LINE 20  5 DIAMOND  1000.00") runs well past. This face fits 19 per line and
 * two lines inside the border, so that message stacks instead of overflowing.
 *
 * Same interface as font5x7 so either can drive `drawText`: rows of 4 cells,
 * separated by '/', '#' = lit.
 */

const GLYPHS = {
  ' ': '..../..../..../..../....',
  A: '.##./#..#/####/#..#/#..#',
  B: '###./#..#/###./#..#/###.',
  C: '.###/#.../#.../#.../.###',
  D: '###./#..#/#..#/#..#/###.',
  E: '####/#.../###./#.../####',
  F: '####/#.../###./#.../#...',
  G: '.###/#.../#.##/#..#/.###',
  H: '#..#/#..#/####/#..#/#..#',
  I: '####/.##./.##./.##./####',
  J: '..##/...#/...#/#..#/.##.',
  K: '#..#/#.#./##../#.#./#..#',
  L: '#.../#.../#.../#.../####',
  M: '#..#/####/####/#..#/#..#',
  // The diagonal is what keeps this off H at four dots wide.
  N: '#..#/##.#/#.##/#..#/#..#',
  O: '.##./#..#/#..#/#..#/.##.',
  P: '###./#..#/###./#.../#...',
  Q: '.##./#..#/#..#/#.##/.###',
  R: '###./#..#/###./#.#./#..#',
  S: '.###/#.../.##./...#/###.',
  T: '####/.##./.##./.##./.##.',
  U: '#..#/#..#/#..#/#..#/.##.',
  V: '#..#/#..#/#..#/.##./.##.',
  W: '#..#/#..#/####/####/#..#',
  X: '#..#/.##./.##./.##./#..#',
  Y: '#..#/#..#/.##./.##./.##.',
  Z: '####/...#/.##./#.../####',
  0: '.##./#.##/####/##.#/.##.',
  1: '.#../##../.#../.#../###.',
  2: '###./...#/.##./#.../####',
  3: '###./...#/.##./...#/###.',
  4: '#..#/#..#/####/...#/...#',
  5: '####/#.../###./...#/###.',
  6: '.###/#.../###./#..#/.##.',
  7: '####/...#/..#./.#../.#..',
  8: '.##./#..#/.##./#..#/.##.',
  9: '.##./#..#/.###/...#/###.',
  '.': '..../..../..../..../.#..',
  ',': '..../..../..../.#../#...',
  ':': '..../.#../..../.#../....',
  '-': '..../..../####/..../....',
  // Chevrons, matching the 5x7 face. Set against a dash they read as an arrow:
  // the point sits on the middle row, which is the row the dash occupies.
  '<': '..#./.#../#.../.#../..#.',
  '>': '.#../..#./...#/..#./.#..',
  '+': '..../.#../###./.#../....',
  '/': '...#/..#./.#../#.../....',
  '!': '.#../.#../.#../..../.#..',
  '?': '###./...#/.##./..../.#..',
  '#': '.#.#/####/.#.#/####/.#.#',
  '×': '..../#..#/.##./#..#/....',
};

export const GLYPH_WIDTH = 4;
export const GLYPH_HEIGHT = 5;
export const GLYPH_SPACING = 1;

const compiled = new Map();

/** Column-major bitmask per glyph: cols[x] has bit y set when that dot is lit. */
function compile(ch) {
  const src = GLYPHS[ch] ?? GLYPHS['?'];
  const rows = src.split('/');
  const cols = new Array(GLYPH_WIDTH).fill(0);
  for (let y = 0; y < GLYPH_HEIGHT; y++) {
    const row = rows[y] ?? '....';
    for (let x = 0; x < GLYPH_WIDTH; x++) {
      if (row[x] === '#') cols[x] |= 1 << y;
    }
  }
  return cols;
}

export function glyph(ch) {
  const key = ch.toUpperCase();
  if (!compiled.has(key)) compiled.set(key, compile(key));
  return compiled.get(key);
}

export function textWidth(text) {
  if (!text.length) return 0;
  return text.length * (GLYPH_WIDTH + GLYPH_SPACING) - GLYPH_SPACING;
}
