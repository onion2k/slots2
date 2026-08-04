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
  SPINNER_PRIZES, BIG_WIN_SYMBOLS, GAMBLE_STEPS, GAMBLE_LIMIT, GAMBLE_RED,
  GAMBLE_BLACK, GRID_RESPINS, GRID_LOCK_CHANCE, GRID_VALUES,
  BONUS_INDEX, SYM, symbolAt, stripLength,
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
    ? drawBonus(rng.derive('bonus'), stakePerLine, lines, stops, score.bonusCells)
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
function drawBonus(rng, stakePerLine, lines, stops, bonusCells) {
  const kind = BONUS_KINDS[rng.int(BONUS_KINDS.length)];

  if (kind === 'freeSpins') {
    return { kind, freeSpins: BONUS_FREE_SPINS[rng.int(BONUS_FREE_SPINS.length)] };
  }
  if (kind === 'spinner') {
    return { kind, prizes: spinnerLadder(stakePerLine, lines, stops) };
  }
  if (kind === 'holdSpin') {
    return drawHoldSpin(rng, stakePerLine, lines, bonusCells, stops);
  }
  return { kind, symbol: BIG_WIN_SYMBOLS[rng.int(BIG_WIN_SYMBOLS.length)] };
}

/**
 * Hold and spin: the whole round, decided here and played back later.
 *
 * The symbols that opened the round lock where they landed, and every respin is
 * a fresh chance for each reel to land its bonus symbol and lock another cell.
 * Any lock buys the counter back to `GRID_RESPINS`; running it to zero ends the
 * round, and filling all fifteen cells pays the grand on top.
 *
 * A strip carries two bonus symbols now rather than one, spaced far enough
 * apart that the window can never show both together - so a reel can still
 * only show its bonus symbol at one row at a time, locks at most one cell per
 * respin, and a reel with nothing left to lock has no reason to turn at all.
 * All three still fall out of the drums rather than being rules imposed on
 * them; only how often the drums offer the chance has changed.
 *
 * Every respin carries the stops it lands on, so the reels show the round rather
 * than illustrating it: a reel that locks lands its bonus symbol in the cell
 * about to be plaqued, and a reel that does not land it somewhere the symbol is
 * nowhere in the window. A bonus symbol arriving with no lock behind it would be
 * a lie told to the one player watching closely enough to notice.
 */
function drawHoldSpin(rng, stakePerLine, lines, bonusCells, fromStops) {
  const totalStake = stakePerLine * lines;
  const value = () => round2(GRID_VALUES[rng.int(GRID_VALUES.length)] * totalStake);

  // Free rows per reel, so "can this reel still lock?" is one lookup rather than
  // a scan of everything locked so far.
  const free = Array.from({ length: REEL_COUNT }, () => [...Array(ROW_COUNT).keys()]);

  const cells = [];
  const lock = (reel, row) => {
    free[reel].splice(free[reel].indexOf(row), 1);
    cells.push({ reel, row, value: value() });
  };
  for (const { reel, row } of bonusCells) lock(reel, row);

  // The grid is what bounds the round: every respin either costs one of the
  // three or fills a cell, and there are only ever twelve cells to fill, so the
  // longest possible round is thirty-nine respins and no cap is needed. The
  // longest seen in four thousand rounds was twenty-seven.
  const spins = [];
  let respins = GRID_RESPINS;
  let landed = fromStops;
  while (respins > 0 && cells.length < REEL_COUNT * ROW_COUNT) {
    const locks = [];
    const stops = landed.slice();
    for (let reel = 0; reel < REEL_COUNT; reel++) {
      // A reel with every row locked is finished, and stands still while the
      // rest of the machine plays on.
      if (!free[reel].length) continue;
      if (rng.chance(GRID_LOCK_CHANCE)) {
        const row = free[reel][rng.int(free[reel].length)];
        // Either of the strip's two bonus symbols does the job - a full spin
        // covers about a revolution regardless of which one it lands on, so
        // there is nothing to gain from favouring one over the other.
        const bonusIndex = BONUS_INDEX[reel][rng.int(BONUS_INDEX[reel].length)];
        stops[reel] = bonusIndex - (1 - row);
        locks.push(cells.length);
        lock(reel, row);
      } else {
        stops[reel] = missStop(rng, reel);
      }
    }
    spins.push({ stops, locks });
    landed = stops;
    respins = locks.length ? GRID_RESPINS : respins - 1;
  }

  // `total` is the cells and nothing else. What the grid is worth beyond them -
  // the major at twelve cells, the grand at fifteen - comes off the progressive
  // meters, which depend on how much has been played rather than on this game
  // number, and so are no business of a function that must replay identically.
  // `start` marks where the trigger ends and the round begins: the first cells
  // are the symbols already on the drums, and they go up before a reel turns.
  return {
    kind: 'holdSpin',
    cells,
    spins,
    start: bonusCells.length,
    filled: cells.length,
    total: round2(cells.reduce((sum, c) => sum + c.value, 0)),
  };
}

/**
 * A stop for a reel that is not locking this respin: anywhere on the strip that
 * leaves its bonus symbol out of the window. Only three of the thirty-two stops
 * show it, so drawing until one misses lands on the first or second go.
 */
function missStop(rng, reel) {
  const len = stripLength(reel);
  let stop = rng.int(len);
  while (windowShowsBonus(reel, stop)) stop = (stop + 1) % len;
  return stop;
}

function windowShowsBonus(reel, stop) {
  const len = stripLength(reel);
  const norm = (i) => (((i % len) + len) % len);
  return visibleIndices(stop).some((i) => BONUS_INDEX[reel].includes(norm(i)));
}

/**
 * The winner spinner's prize ladder, as real winning combinations.
 *
 * The reels land on whatever the player stops, so a prize cannot be an arbitrary
 * sum - it has to be something the paytable can actually produce. `SPINNER_PRIZES`
 * gives the shape wanted, in multiples of the total stake, and each rung snaps to
 * the nearest combination the machine can pay. That also keeps the ladder honest
 * across line counts: a line win is a multiple of the *line* stake, so the same
 * combination is worth far more of a one-line spin than of a twenty-line one.
 *
 * Each rung then carries the board it will land on and what that board is really
 * worth, rather than what the run alone pays: five bells down the centre often
 * makes a second line as well, and the machine has to advertise the figure it is
 * going to hand over. Fixing the stops here also keeps the round replayable - the
 * drums still take the short way round to them from wherever they are.
 */
function spinnerLadder(stakePerLine, lines, boardStops) {
  const combos = [];
  for (const [id, pays] of Object.entries(PAYTABLE)) {
    const symbol = Number(id);
    // Wild only appears on reels 2, 3 and 4, so a run of them from reel 1 is not
    // a board that exists - it could never be landed.
    if (symbol === SYM.WILD) continue;
    pays.forEach((pay, i) => combos.push({ symbol, count: i + 3, pay: pay * stakePerLine }));
  }

  const totalStake = stakePerLine * lines;
  const used = new Set();
  const ladder = [];
  for (const target of SPINNER_PRIZES) {
    const want = target * totalStake;
    let best = null;
    for (const combo of combos) {
      if (used.has(`${combo.symbol}:${combo.count}`)) continue;
      if (!best || Math.abs(combo.pay - want) < Math.abs(best.pay - want)) best = combo;
    }
    if (!best) break;
    used.add(`${best.symbol}:${best.count}`);

    const stops = stopsForCombo(best.symbol, best.count, boardStops, {
      stakePerLine, lines, target: best.pay,
    });
    if (!stops) continue;
    const score = evaluateWindow(buildWindow(stops), stakePerLine, lines, false);
    ladder.push({ symbol: best.symbol, count: best.count, stops, amount: round2(score.total) });
  }
  return ladder.sort((a, b) => a.amount - b.amount);
}

/**
 * Stops that show `count` of `symbol` along the centre row from reel 1, and
 * break the run straight after so the line pays what was advertised rather than
 * running on into a bigger win.
 *
 * Each reel takes the nearest index to where it already is, which is what lets
 * the drums travel the short way round to get there.
 */
export function stopsForCombo(symbol, count, fromStops = null, exact = null) {
  const candidates = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    const wanted = reel < count;
    const ok = (s) => (wanted ? s === symbol : s !== symbol && s !== SYM.WILD);
    const found = nearestStops(reel, fromStops ? fromStops[reel] : 0, ok);
    if (!found.length) return null;
    candidates.push(found);
  }

  const nearest = candidates.map((c) => c[0]);
  if (!exact) return nearest;

  // The rows above and below the run are whatever the strips put there, and they
  // can quietly form a second winning line - which would pay the player more than
  // the combination they chose. Try the next nearest positions until the board is
  // worth exactly the run, counting in base-N so reel 1 moves first and the board
  // stays as close as it can to where the drums already are.
  const { stakePerLine, lines, target } = exact;
  const span = candidates.reduce((n, c) => Math.max(n, c.length), 1);
  for (let trial = 0; trial < EXACT_COMBO_TRIES; trial++) {
    const stops = [];
    let n = trial;
    for (let reel = 0; reel < REEL_COUNT; reel++) {
      const list = candidates[reel];
      stops.push(list[(n % span) % list.length]);
      n = Math.floor(n / span);
    }
    const score = evaluateWindow(buildWindow(stops), stakePerLine, lines, false);
    if (Math.abs(score.total - target) < 0.005) return stops;
  }
  // Nothing clean within budget: land the nearest and let it be worth what it is
  // worth. The ladder advertises the board, so the player is still told the truth.
  return nearest;
}

/** How hard to look for a board that pays the combination and nothing else. */
const EXACT_COMBO_TRIES = 240;
/** Positions per reel the search may choose between, nearest first. */
const COMBO_CANDIDATES = 4;

/** Indices nearest `from`, either way round, whose centre symbol passes `ok`. */
function nearestStops(reel, from, ok, limit = COMBO_CANDIDATES) {
  const len = stripLength(reel);
  const found = [];
  for (let step = 0; step <= len / 2 && found.length < limit; step++) {
    for (const dir of step === 0 ? [0] : [step, -step]) {
      const i = (((from + dir) % len) + len) % len;
      if (ok(symbolAt(reel, i)) && !found.includes(i)) found.push(i);
      if (found.length >= limit) break;
    }
  }
  return found;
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

/**
 * The card for one gamble step.
 *
 * Takes its own game number rather than drawing from the spin's, and the caller
 * supplies it exactly as it supplies a spin's. A gamble is a separate game, and
 * every game number here is replayable on demand: derive the cards from the
 * spin and a player could play a number once to read the sequence off, then
 * play it again and call all four correctly.
 */
export function gambleCard(gameNumber) {
  return new Rng(gameNumber).derive('gamble').chance(0.5) ? GAMBLE_RED : GAMBLE_BLACK;
}

export const MACHINE_STATE = {
  IDLE: 'idle',
  SPINNING: 'spinning',
  NUDGING: 'nudging',
  HOLDING: 'holding',
  BONUS: 'bonus',
  GAMBLE: 'gamble',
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
    this.heldReels = new Array(REEL_COUNT).fill(false);
    this.holdsAvailable = false;
    this.consecutiveHolds = 0;
    this.lastStops = null;

    this.gambleStake = 0;
    this.gambleStepsLeft = 0;
    this.bonusAward = 0;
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
    this.gambleStake = 0;
    this.gambleStepsLeft = 0;
    this.bonusAward = 0;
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
   * Grant free spins outside the scatter path. The bonus only runs in the base
   * game, so this is always a fresh set rather than a retrigger.
   */
  awardFreeSpins(count) {
    if (this.state !== MACHINE_STATE.BONUS) return 0;
    this._addFreeSpins(count, true);
    return count;
  }

  /**
   * A bonus prize that is not a board and never could be. The spinner and the
   * big win both land real combinations and let them score themselves, which is
   * the better way round and the one to reach for first - but a grid of fifteen
   * plaques is worth what the plaques say, and no arrangement of five drums
   * pays that. `finishSpin` folds it into the win, so the meter, the win tiers
   * and the gamble all see one number and need to know nothing about where the
   * second half of it came from.
   */
  awardBonusCash(amount) {
    if (this.state !== MACHINE_STATE.BONUS) return 0;
    this.bonusAward = round2(this.bonusAward + amount);
    return this.bonusAward;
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

  // ---- gamble -------------------------------------------------------------

  /**
   * Whether the win just paid can be gambled. Base game only: a free spin's win
   * belongs to a set that is still running and would have to be unpicked from
   * `freeSpinWinnings` to risk it, and the set plays itself, so there is nobody
   * at the controls to make the call.
   */
  canGamble() {
    if (this.state !== MACHINE_STATE.PAYING) return false;
    if (this.lastWin <= 0) return false;
    // Both halves of "base game only" are needed: `inFreeSpins` catches a set
    // still to be played, and the outcome's own flag catches the last spin of
    // one, whose win is already counted into `freeSpinWinnings` and is about to
    // be announced as the total the set paid.
    if (this.inFreeSpins || this.outcome?.freeSpin) return false;
    return this.lastWin <= this.totalStake * GAMBLE_LIMIT + 1e-9;
  }

  startGamble() {
    if (!this.canGamble()) return false;
    this.state = MACHINE_STATE.GAMBLE;
    this.gambleStake = this.lastWin;
    this.gambleStepsLeft = GAMBLE_STEPS;
    return true;
  }

  /**
   * Call the card. `gameNumber` comes from the caller, like a spin's.
   *
   * `finishSpin` has already paid the win into the meter, so a step moves the
   * meter by the difference rather than paying out again: double it on a correct
   * call, take back what was staked on a wrong one. `totalWon` moves with it, so
   * it keeps meaning what the machine has actually handed over.
   */
  gamble(choice, gameNumber) {
    if (this.state !== MACHINE_STATE.GAMBLE || this.gambleStepsLeft <= 0) return null;

    const card = gambleCard(gameNumber);
    const won = card === choice;
    this.gambleStepsLeft--;

    if (won) {
      this.credits = round2(this.credits + this.gambleStake);
      this.totalWon = round2(this.totalWon + this.gambleStake);
      this.gambleStake = round2(this.gambleStake * 2);
    } else {
      this.credits = round2(this.credits - this.gambleStake);
      this.totalWon = round2(this.totalWon - this.gambleStake);
      this.gambleStake = 0;
      this.gambleStepsLeft = 0;
    }

    this.lastWin = this.gambleStake;
    return { card, choice, won, amount: this.gambleStake, stepsLeft: this.gambleStepsLeft };
  }

  /** Stop and keep whatever is standing. Returns the amount taken. */
  endGamble() {
    if (this.state !== MACHINE_STATE.GAMBLE) return null;
    const taken = this.gambleStake;
    this.gambleStake = 0;
    this.gambleStepsLeft = 0;
    this.state = MACHINE_STATE.PAYING;
    return taken;
  }

  /** Award the win and set up whatever feature follows. */
  finishSpin() {
    const outcome = this.outcome;
    const score = outcome.score;
    this.state = MACHINE_STATE.PAYING;
    // The board plus anything a bonus round handed over that the board cannot
    // express. One number from here on: everything downstream pays, celebrates
    // and gambles the win without caring how it was made up.
    this.lastWin = round2(score.total + this.bonusAward);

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
    this.gambleStake = 0;
    this.gambleStepsLeft = 0;
    return amount;
  }
}

export function round2(v) {
  return Math.round(v * 100) / 100;
}
