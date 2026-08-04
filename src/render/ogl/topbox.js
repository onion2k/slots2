/**
 * The top box: the panel above the marquee.
 *
 * Not a second voice - the marquee does the talking. This is an instrument
 * panel, and it draws whatever is currently true rather than a queue of things
 * to say: the grid on the left, and on the right either the progressive meters
 * or, while a round is running, the pot and the respins left.
 *
 * Cells carry a multiple of the total bet rather than a cash figure, because
 * cash does not fit at every stake: `0.50` in the small face makes the grid
 * eight units wide, past the panel and past the width a portrait viewport
 * frames, and at ten a line a top cell reads `1000.00` and takes thirteen. A
 * multiple is two characters at any bet the machine offers.
 */

import { DotPanel, PALETTE, SMALL } from './dotpanel.js';

/**
 * An empty cell is still drawn, so the shape of the grid always reads - the
 * panel spends most of its life with all fifteen empty, and a dark rectangle
 * with two numbers in the corner does not look like a grid waiting to be
 * filled. Lit enough to be a structure, far enough under a filled cell's 1.5
 * that the two are never confused.
 */
const EMPTY = [0.34, 0.2, 0.07];

// 120x24 at a finer pitch than the marquee's 96x16, so the two read as
// different instruments rather than one display sawn in half. The grid takes
// five columns of twelve dots and three rows of seven; the readout gets the
// rest, as two blocks of a label over a figure.
const PANEL = { width: 120, height: 24, spacing: 0.06 };
const CELL_W = 12;
const CELL_H = 7;
const GRID_X = 2;
const GRID_Y = 2;
const READOUT_X = 66;
const ROW_TOP = 1;
const ROW_BOTTOM = 12;

export class TopBox extends DotPanel {
  constructor(gl, panelMaterial, options) {
    super(gl, panelMaterial, { ...PANEL, ...options });

    this.cells = [];
    this.round = null;
    this.major = 0;
    this.grand = 0;
    this.borderMode = 'idle';
  }

  /** Locked cells, display-ready: `{ reel, row, label, color }`. */
  setGrid(cells) {
    this.cells = cells;
  }

  /** `{ pot, respinsLeft, filled }` while a round runs, or null between them. */
  setRound(round) {
    this.round = round;
    this.borderMode = round ? 'party' : 'idle';
  }

  setMeters(major, grand) {
    this.major = major;
    this.grand = grand;
  }

  draw() {
    this._drawGrid();
    if (this.round) this._drawRound();
    else this._drawMeters();
  }

  _drawGrid() {
    for (let reel = 0; reel < 5; reel++) {
      for (let row = 0; row < 3; row++) {
        const x = GRID_X + reel * CELL_W;
        const y = GRID_Y + row * CELL_H;
        const cell = this.cells.find((c) => c.reel === reel && c.row === row);
        if (!cell) {
          // A dash rather than a dot: fifteen lone dots read as noise on a panel
          // that is mostly dark, where fifteen dashes read as a grid.
          for (let i = 0; i < 5; i++) this.setDot(x + 2 + i, y + 2, EMPTY, 1);
          continue;
        }
        const w = SMALL.textWidth(cell.label);
        this.drawText(cell.label, x + Math.round((CELL_W - 3 - w) / 2), y, cell.color, 1.5, null, SMALL);
      }
    }
  }

  _drawRound() {
    const { pot, respinsLeft, filled } = this.round;
    this._block(ROW_TOP, 'POT', pot.toFixed(2), PALETTE.gold);
    this._block(ROW_BOTTOM, filled >= 15 ? 'GRID' : `${filled} OF 15`,
      filled >= 15 ? 'FULL' : `${respinsLeft} LEFT`,
      respinsLeft <= 1 && filled < 15 ? PALETTE.red : PALETTE.cyan);
  }

  _drawMeters() {
    this._block(ROW_TOP, 'GRAND', this.grand.toFixed(2), PALETTE.magenta);
    this._block(ROW_BOTTOM, 'MAJOR', this.major.toFixed(2), PALETTE.gold);
  }

  /**
   * A dim label with its figure bright underneath - one meter, one block, both
   * centred in the space the grid leaves rather than hard against its edge. The
   * figures change width as the meters climb, and a left-aligned block visibly
   * lurches sideways when one rolls past a power of ten.
   */
  _block(y, label, value, color) {
    this._centred(label, y, color, 0.7);
    if (value) this._centred(value, y + 6, color, 1.6);
  }

  _centred(text, y, color, intensity) {
    const room = this.width - 2 - READOUT_X;
    const x = READOUT_X + Math.round((room - SMALL.textWidth(text)) / 2);
    this.drawText(text, x, y, color, intensity, null, SMALL);
  }
}
