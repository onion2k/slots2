/**
 * Dot matrix colours, as linear RGB triples.
 *
 * Kept apart from the dot matrix itself because the round flow names these
 * colours on nearly every message it shows, and the matrix drags the whole
 * renderer - OGL included - in behind it. Importing a seven-entry colour table
 * should not decide when the WebGL layer loads.
 */
export const PALETTE = {
  amber: [1.0, 0.55, 0.06],
  red: [1.0, 0.14, 0.08],
  green: [0.18, 1.0, 0.35],
  cyan: [0.25, 0.9, 1.0],
  white: [1.0, 0.95, 0.85],
  gold: [1.0, 0.8, 0.15],
  magenta: [1.0, 0.15, 0.85],
};
