/**
 * Slot machine rules engine.
 *
 * Everything the machine decides for a spin comes out of `resolveSpin`, which
 * is a pure function of (game number, stake, lines, free-spin flag). The class
 * below only tracks bankroll and feature state on top of it.
 */

import { Rng } from './rng.js';
import {
  REEL_COUNT, ROW_COUNT, PAYLINES, PAYTABLE, SCATTER_PAYS, SCATTER_FREE_SPINS,
  FREE_SPIN_MULTIPLIER, BONUS_TRIGGER, BONUS_KINDS, BONUS_FREE_SPINS,
  SPINNER_PRIZES, BIG_WIN_SYMBOLS, SYM, symbolAt, stripLength,
} from './symbols.js';

/** Strip indices visible on a reel, top row first, for a given stop position. */
export function visibleIndices(stop) {
  return [stop + 1, stop, stop - 1];
}

/** Build the 5x3 window (window[reel][row], row 0 = top) from five stops. */
export function buildWindow(stops) {
  const win = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const col = visibleIndices(stops[reel]).map((i) => symbolAt(reel, i));
    win.push(col);
  }
  return win;
}

/** Best paying combination on one line, honouring wild substitution. */
function evaluateLine(symbols) {
  const candidates = new Set();
  // Scatter and bonus pay nothing on a line and never substitute, so neither can
  // open a line or stand in as the symbol being matched.
  if (symbols[0] === SYM.SCATTER || symbols[0] === SYM.BONUS) return null;
  candidates.add(symbols[0]);
  for (const s of symbols) {
    if (s !== SYM.WILD && s !== SYM.SCATTER && s !== SYM.BONUS) {
      candidates.add(s);
      break;
    }
  }

  let best = null;
  for (const target of candidates) {
    if (target === SYM.SCATTER || target === SYM.BONUS) continue;
    let count = 0;
    for (const s of symbols) {
      if (s === target || s === SYM.WILD) count++;
      else break;
    }
    if (count < 3) continue;
    const pay = PAYTABLE[target]?.[count - 3] ?? 0;
    if (pay > 0 && (!best || pay > best.pay)) {
      best = { symbol: target, count, pay, wild: symbols.slice(0, count).includes(SYM.WILD) };
    }
  }
  return best;
}

/** Score a window: line wins, scatter win and any free spins triggered. */
export function evaluateWindow(window, stakePerLine, lines, freeSpin) {
  const totalStake = stakePerLine * lines;
  const multiplier = freeSpin ? FREE_SPIN_MULTIPLIER : 1;
  const wins = [];
  let lineWin = 0;

  for (let i = 0; i < lines; i++) {
    const pattern = PAYLINES[i];
    const symbols = pattern.map((row, reel) => window[reel][row]);
    const result = evaluateLine(symbols);
    if (!result) continue;
    const amount = result.pay * stakePerLine * multiplier;
    lineWin += amount;
    wins.push({
      line: i,
      pattern,
      symbol: result.symbol,
      count: result.count,
      amount,
      cells: pattern.slice(0, result.count).map((row, reel) => ({ reel, row })),
    });
  }

  // Scatters and bonus symbols both pay from anywhere on the window rather than
  // along a line, so they come out of one sweep. Bonus pays nothing itself - it
  // opens the bonus round instead.
  let scatterCount = 0;
  const scatterCells = [];
  let bonusCount = 0;
  const bonusCells = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    for (let row = 0; row < ROW_COUNT; row++) {
      const sym = window[reel][row];
      if (sym === SYM.SCATTER) {
        scatterCount++;
        scatterCells.push({ reel, row });
      } else if (sym === SYM.BONUS) {
        bonusCount++;
        bonusCells.push({ reel, row });
      }
    }
  }

  const scatterWin = (SCATTER_PAYS[scatterCount] ?? 0) * totalStake;
  const freeSpinsAwarded = SCATTER_FREE_SPINS[scatterCount] ?? 0;

  return {
    wins,
    lineWin,
    scatterCount,
    scatterCells,
    scatterWin,
    bonusCount,
    bonusCells,
    freeSpinsAwarded,
    total: lineWin + scatterWin,
    multiplier,
  };
}

/**
 * The one call that turns a game number into an outcome. Deterministic:
 * identical arguments always produce an identical result object.
 */
export function resolveSpin({ gameNumber, stakePerLine, lines, freeSpin = false, heldReels = null, heldStops = null }) {
  const rng = new Rng(gameNumber);
  const stopRng = rng.derive('stops');

  const stops = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const held = heldReels && heldReels[reel];
    // The stop is drawn for every reel whether held or not, so holding a reel
    // never shifts the numbers the other reels would have consumed.
    const drawn = stopRng.int(stripLength(reel));
    stops.push(held ? heldStops[reel] : drawn);
  }

  const window = buildWindow(stops);
  const score = evaluateWindow(window, stakePerLine, lines, freeSpin);

  // The bonus round comes off its own stream, so reweighting the kinds later
  // cannot shift the nudge and hold draws for a game number already in the wild.
  // Base game only, like every other feature offer here.
  const bonus = !freeSpin && score.bonusCount >= BONUS_TRIGGER
    ? drawBonus(rng.derive('bonus'), stakePerLine * lines)
    : null;

  // Feature offers are drawn from their own streams and only apply to losing
  // base-game spins, so they never dilute a paying result. A bonus spin is
  // already carrying a feature and does not get a second one on top.
  const featureRng = rng.derive('features');
  let nudges = 0;
  let holdOffer = false;

  if (!freeSpin && !bonus && score.total === 0 && score.freeSpinsAwarded === 0) {
    const roll = featureRng.float();
    if (roll < 0.04) nudges = 3;
    else if (roll < 0.10) nudges = 2;
    else if (roll < 0.22) nudges = 1;

    if (nudges === 0 && featureRng.chance(0.25)) holdOffer = true;
  }

  return {
    gameNumber: gameNumber >>> 0,
    stakePerLine,
    lines,
    freeSpin,
    stops,
    window,
    score,
    nudges,
    holdOffer,
    bonus,
  };
}

/**
 * Pick the bonus game and everything it needs, up front. The player's stop in
 * the winner spinner is the one thing the game number cannot predict; the wheel
 * they are stopping is fixed here, so a replay offers the same prizes.
 */
function drawBonus(rng, totalStake) {
  const kind = BONUS_KINDS[rng.int(BONUS_KINDS.length)];

  if (kind === 'freeSpins') {
    return { kind, freeSpins: BONUS_FREE_SPINS[rng.int(BONUS_FREE_SPINS.length)] };
  }
  if (kind === 'spinner') {
    return { kind, prizes: SPINNER_PRIZES.map((m) => round2(m * totalStake)) };
  }
  return { kind, symbol: BIG_WIN_SYMBOLS[rng.int(BIG_WIN_SYMBOLS.length)] };
}

/** Re-score an outcome after the player has nudged reels. */
export function applyNudge(outcome, reel) {
  const stops = outcome.stops.slice();
  stops[reel] = stops[reel] + 1;
  const window = buildWindow(stops);
  const score = evaluateWindow(window, outcome.stakePerLine, outcome.lines, outcome.freeSpin);
  return { ...outcome, stops, window, score, nudged: true };
}

/**
 * Re-score an outcome on a different set of stops. The big-win bonus lands a
 * real board and lets it score itself, rather than inventing a payout that the
 * reels would then have to be dressed up to justify.
 */
export function applyStops(outcome, stops) {
  const next = stops.slice();
  const window = buildWindow(next);
  const score = evaluateWindow(window, outcome.stakePerLine, outcome.lines, outcome.freeSpin);
  return { ...outcome, stops: next, window, score };
}

/**
 * Stops that put `symbol` on the centre row of every reel - payline 1, which is
 * always in play since lines run 1..n. Returns null if any strip lacks it.
 */
export function stopsForFiveOfAKind(symbol) {
  const stops = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    // Row 1 of the window is the strip index equal to the stop itself.
    let found = -1;
    for (let i = 0; i < stripLength(reel); i++) {
      if (symbolAt(reel, i) === symbol) { found = i; break; }
    }
    if (found < 0) return null;
    stops.push(found);
  }
  return stops;
}

export const MACHINE_STATE = {
  IDLE: 'idle',
  SPINNING: 'spinning',
  NUDGING: 'nudging',
  HOLDING: 'holding',
  BONUS: 'bonus',
  PAYING: 'paying',
};

/**
 * Bankroll + feature state. Holds no rendering concerns; the presentation layer
 * polls it and reacts to the events it emits.
 */
export class SlotMachine {
  constructor({ credits = 100, stakePerLine = 0.2, lines = 20 } = {}) {
    this.credits = credits;
    this.stakePerLine = stakePerLine;
    this.lines = lines;
    this.state = MACHINE_STATE.IDLE;

    this.outcome = null;
    this.lastWin = 0;
    this.totalWon = 0;
    this.totalStaked = 0;
    this.spinCount = 0;

    this.freeSpinsLeft = 0;
    this.freeSpinTotal = 0;
    this.freeSpinWinnings = 0;
    this.nudgesLeft = 0;
    this.nudgesUsed = 0;
    // Banked by the bonus round and paid out with the rest of the spin, so the
    // meter is only ever credited in one place.
    this.bonusWin = 0;
    this.heldReels = new Array(REEL_COUNT).fill(false);
    this.holdsAvailable = false;
    this.consecutiveHolds = 0;
    this.lastStops = null;
  }

  get totalStake() {
    return round2(this.stakePerLine * this.lines);
  }

  get inFreeSpins() {
    return this.freeSpinsLeft > 0;
  }

  canSpin() {
    if (this.state !== MACHINE_STATE.IDLE) return false;
    if (this.inFreeSpins) return true;
    return this.credits >= this.totalStake - 1e-9;
  }

  setStake(value) {
    if (this.state !== MACHINE_STATE.IDLE || this.inFreeSpins) return false;
    this.stakePerLine = value;
    return true;
  }

  setLines(value) {
    if (this.state !== MACHINE_STATE.IDLE || this.inFreeSpins) return false;
    this.lines = value;
    return true;
  }

  /** At most REEL_COUNT - 1 reels may be held, so something always respins. */
  toggleHold(reel) {
    if (!this.holdsAvailable || this.state !== MACHINE_STATE.IDLE) return false;
    if (!this.heldReels[reel] && this.heldReels.filter(Boolean).length >= REEL_COUNT - 1) return false;
    this.heldReels[reel] = !this.heldReels[reel];
    return true;
  }

  /**
   * Take the stake and resolve a spin. `gameNumber` is supplied by the caller so
   * a player can replay a specific number.
   */
  spin(gameNumber) {
    if (!this.canSpin()) return null;

    const isFree = this.inFreeSpins;
    const anyHeld = this.heldReels.some(Boolean);

    if (!isFree) {
      this.credits = round2(this.credits - this.totalStake);
      this.totalStaked = round2(this.totalStaked + this.totalStake);
    } else {
      this.freeSpinsLeft--;
    }

    const outcome = resolveSpin({
      gameNumber,
      stakePerLine: this.stakePerLine,
      lines: this.lines,
      freeSpin: isFree,
      heldReels: anyHeld ? this.heldReels.slice() : null,
      heldStops: anyHeld ? this.lastStops : null,
    });

    this.spinCount++;
    this.outcome = outcome;
    this.state = MACHINE_STATE.SPINNING;
    this.lastWin = 0;
    this.consecutiveHolds = anyHeld ? this.consecutiveHolds + 1 : 0;
    this.heldReels.fill(false);
    this.holdsAvailable = false;
    this.nudgesLeft = 0;
    this.nudgesUsed = 0;
    this.bonusWin = 0;
    return outcome;
  }

  /** Called by the presentation layer once the reels have physically stopped. */
  settle() {
    const outcome = this.outcome;
    if (!outcome) return null;

    this.lastStops = outcome.stops.slice();

    if (outcome.nudges > 0) {
      this.nudgesLeft = outcome.nudges;
      this.state = MACHINE_STATE.NUDGING;
      return { kind: 'nudges', count: outcome.nudges };
    }
    if (outcome.bonus) {
      this.state = MACHINE_STATE.BONUS;
      return { kind: 'bonus', bonus: outcome.bonus };
    }
    return this.finishSpin();
  }

  nudge(reel) {
    if (this.state !== MACHINE_STATE.NUDGING || this.nudgesLeft <= 0) return null;
    this.nudgesLeft--;
    this.nudgesUsed++;
    this.outcome = applyNudge(this.outcome, reel);
    this.lastStops = this.outcome.stops.slice();
    return this.outcome;
  }

  endNudges() {
    if (this.state !== MACHINE_STATE.NUDGING) return null;
    this.nudgesLeft = 0;
    return this.finishSpin();
  }

  // ---- bonus round --------------------------------------------------------

  /**
   * Bank a bonus prize. Deliberately does not touch the meter: `finishSpin`
   * credits the round once, so a prize and a line win on the same spin cannot
   * pay the player twice or race each other onto the meter.
   */
  awardBonus(amount) {
    if (this.state !== MACHINE_STATE.BONUS) return 0;
    this.bonusWin = round2(this.bonusWin + amount);
    return this.bonusWin;
  }

  /**
   * Grant free spins outside the scatter path. The bonus only runs in the base
   * game, so this is always a fresh set rather than a retrigger.
   */
  awardFreeSpins(count) {
    if (this.state !== MACHINE_STATE.BONUS) return 0;
    this._addFreeSpins(count, true);
    return count;
  }

  /** Land the bonus on a different board - the big win spins to a real one. */
  applyBonusStops(stops) {
    if (this.state !== MACHINE_STATE.BONUS) return null;
    this.outcome = applyStops(this.outcome, stops);
    this.lastStops = this.outcome.stops.slice();
    return this.outcome;
  }

  endBonus() {
    if (this.state !== MACHINE_STATE.BONUS) return null;
    return this.finishSpin();
  }

  _addFreeSpins(count, fresh) {
    if (fresh) {
      this.freeSpinWinnings = 0;
      this.freeSpinTotal = count;
    } else {
      this.freeSpinTotal += count;
    }
    this.freeSpinsLeft += count;
  }

  /** Award the win and set up whatever feature follows. */
  finishSpin() {
    const outcome = this.outcome;
    const score = outcome.score;
    this.state = MACHINE_STATE.PAYING;
    // A bonus prize rides along with whatever the board itself was worth, so the
    // round pays out as one figure and the meter is credited once.
    const bonusWin = this.bonusWin;
    this.bonusWin = 0;
    this.lastWin = round2(score.total + bonusWin);

    if (this.lastWin > 0) {
      this.credits = round2(this.credits + this.lastWin);
      this.totalWon = round2(this.totalWon + this.lastWin);
      if (outcome.freeSpin) this.freeSpinWinnings = round2(this.freeSpinWinnings + this.lastWin);
    }

    let freeSpinsAdded = 0;
    if (score.freeSpinsAwarded > 0) {
      freeSpinsAdded = score.freeSpinsAwarded;
      this._addFreeSpins(freeSpinsAdded, !this.inFreeSpins && !outcome.freeSpin);
    }

    // Holds are only offered on a dead base spin, and never twice in a row more
    // than twice, which stops the player from parking a good reel forever.
    if (outcome.holdOffer && this.lastWin === 0 && !outcome.freeSpin && this.consecutiveHolds < 2) {
      this.holdsAvailable = true;
    }

    const freeSpinsEnded = outcome.freeSpin && this.freeSpinsLeft === 0 && freeSpinsAdded === 0;

    return {
      kind: 'settled',
      win: this.lastWin,
      wins: score.wins,
      scatterCount: score.scatterCount,
      freeSpinsAdded,
      freeSpinsEnded,
      freeSpinWinnings: this.freeSpinWinnings,
      holdsAvailable: this.holdsAvailable,
    };
  }

  /** Presentation layer signals it has finished celebrating. */
  ready() {
    this.state = MACHINE_STATE.IDLE;
  }

  addCredits(amount) {
    this.credits = round2(this.credits + amount);
  }

  /**
   * Bank the meter and leave the machine empty. Collecting ends the session, so
   * any hold offer left over from the last spin goes with it - the same reset
   * `spin` does, so the state machine sees nothing unusual.
   */
  collect() {
    const amount = this.credits;
    this.credits = 0;
    this.heldReels.fill(false);
    this.holdsAvailable = false;
    this.consecutiveHolds = 0;
    return amount;
  }
}

export function round2(v) {
  return Math.round(v * 100) / 100;
}
