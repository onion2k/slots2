/**
 * Deterministic RNG.
 *
 * The whole game outcome is derived from one 32-bit "game number". Feed the
 * same number in twice and every reel stop, feature award and free-spin result
 * comes out identical. Nothing in the outcome path is allowed to call Math.random.
 */

/** mulberry32 - small, fast, decent distribution, exactly reproducible. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A named stream. Sub-streams are derived by hashing the parent seed with a
 * label, so adding a new feature never shifts the numbers an existing feature
 * consumes - old game numbers keep replaying the same way.
 */
export class Rng {
  constructor(seed) {
    this.seed = seed >>> 0;
    this._next = mulberry32(this.seed);
  }

  /** float in [0,1) */
  float() {
    return this._next();
  }

  /** integer in [0,max) */
  int(max) {
    return Math.floor(this._next() * max);
  }

  /** true with probability p */
  chance(p) {
    return this._next() < p;
  }

  /** Derive an independent, reproducible child stream. */
  derive(label) {
    return new Rng(hashSeed(this.seed, label));
  }
}

/** FNV-1a over the label, mixed with the parent seed. */
export function hashSeed(seed, label) {
  let h = 0x811c9dc5 ^ (seed >>> 0);
  for (let i = 0; i < label.length; i++) {
    h ^= label.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A fresh game number. This is the only place entropy enters the game. */
export function newGameNumber() {
  const buf = new Uint32Array(1);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
    return buf[0] >>> 0;
  }
  return (Math.random() * 4294967296) >>> 0;
}

/** Game numbers are shown to the player as 8 hex digits. */
export function formatGameNumber(n) {
  return (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

export function parseGameNumber(text) {
  const cleaned = String(text).trim().replace(/^0x/i, '');
  if (!/^[0-9a-f]{1,8}$/i.test(cleaned)) return null;
  return parseInt(cleaned, 16) >>> 0;
}
