/**
 * Headless sanity check for the maths: determinism, return to player, hit rate
 * and feature frequency. Run with `npm run simulate -- 500000`.
 */

import {
  resolveSpin, evaluateWindow, buildWindow, applyStops, stopsForFiveOfAKind, gambleCard, round2,
} from '../src/game/engine.js';
import { newGameNumber, Rng, formatGameNumber } from '../src/game/rng.js';
import {
  SCATTER_FREE_SPINS, FREE_SPIN_MULTIPLIER, BONUS_TRIGGER, GAMBLE_STEPS, GAMBLE_RED,
  GRID_TIERS, GRID_SEEDS, GRID_RATES,
} from '../src/game/symbols.js';

const spins = Number(process.argv[2] ?? 200000);
const stakePerLine = 1;
const lines = 20;
const totalStake = stakePerLine * lines;

// ---- determinism -----------------------------------------------------------

function checkDeterminism() {
  const failures = [];
  for (let i = 0; i < 2000; i++) {
    const n = newGameNumber();
    const a = resolveSpin({ gameNumber: n, stakePerLine, lines });
    const b = resolveSpin({ gameNumber: n, stakePerLine, lines });
    if (JSON.stringify(a) !== JSON.stringify(b)) failures.push(formatGameNumber(n));
  }
  return failures;
}

// A different game number should almost always give a different board.
function checkSpread() {
  const seen = new Map();
  let collisions = 0;
  for (let i = 0; i < 50000; i++) {
    const key = resolveSpin({ gameNumber: i, stakePerLine, lines }).stops.join(',');
    if (seen.has(key)) collisions++;
    seen.set(key, true);
  }
  return { unique: seen.size, collisions };
}

// ---- gamble ----------------------------------------------------------------

/**
 * The gamble is the one feature claimed to be RTP-neutral, and the claim rests
 * entirely on the card being an even chance - the payout being even money is
 * plain in `SlotMachine.gamble`, but the draw is not. So it is measured rather
 * than asserted, and the ladder is played out to confirm a player who takes
 * every step to the top returns exactly what they staked on it.
 */
function checkGamble(draws = 400000) {
  let red = 0;
  for (let i = 0; i < draws; i++) {
    if (gambleCard(newGameNumber()) === GAMBLE_RED) red++;
  }

  // Always calling red, all the way up the ladder, from a stake of 1.
  let staked = 0;
  let returned = 0;
  for (let i = 0; i < draws / 4; i++) {
    staked += 1;
    let held = 1;
    for (let step = 0; step < GAMBLE_STEPS && held > 0; step++) {
      held = gambleCard(newGameNumber()) === GAMBLE_RED ? held * 2 : 0;
    }
    returned += held;
  }

  return { red, draws, edge: returned / staked };
}

// ---- return to player ------------------------------------------------------

function simulate(count) {
  let staked = 0;
  let won = 0;
  let hits = 0;
  let nudgeOffers = 0;
  let holdOffers = 0;
  let featureTriggers = 0;
  let freeSpinsPlayed = 0;
  let biggest = 0;
  let bonusRounds = 0;
  const bonusKinds = { freeSpins: 0, spinner: 0, holdSpin: 0, bigWin: 0 };
  let bonusValue = 0;
  let bonusValueTop = 0;
  let gridValue = 0;
  let gridCells = 0;
  let gridFilled = 0;
  let gridRespins = 0;
  let gridTop = 0;

  // The progressives, carried across the run exactly as the machine carries
  // them. They cannot be valued a spin at a time like everything else here -
  // what a meter pays depends on how long it has been since it last paid - so
  // the only way to measure them is to play them.
  const pots = { major: GRID_SEEDS.major * totalStake, grand: GRID_SEEDS.grand * totalStake };
  const jackpots = { major: { hits: 0, paid: 0 }, grand: { hits: 0, paid: 0 } };

  for (let i = 0; i < count; i++) {
    const gameNumber = newGameNumber();
    staked += totalStake;

    pots.major += GRID_RATES.major * totalStake;
    pots.grand += GRID_RATES.grand * totalStake;

    const outcome = resolveSpin({ gameNumber, stakePerLine, lines });
    let roundWin = outcome.score.total;
    if (outcome.score.total > 0) hits++;
    if (outcome.nudges > 0) nudgeOffers++;
    if (outcome.holdOffer) holdOffers++;

    // Free spins, assuming the player takes every one and never retriggers past
    // a sane cap.
    let free = outcome.score.freeSpinsAwarded;
    if (free > 0) featureTriggers++;

    // The bonus round. The spinner is valued at the average prize, since where
    // the player stops it is theirs and not the game number's - `bonusValueTop`
    // is the same run assuming they hit the top prize every single time, which
    // is the ceiling this feature exposes the machine to.
    if (outcome.bonus) {
      bonusRounds++;
      bonusKinds[outcome.bonus.kind]++;
      if (outcome.bonus.kind === 'freeSpins') {
        free += outcome.bonus.freeSpins;
      } else if (outcome.bonus.kind === 'spinner') {
        // Each rung already carries the board it lands on and what that board is
        // worth, so the ladder can be read straight off.
        const amounts = outcome.bonus.prizes.map((p) => p.amount);
        const mean = amounts.reduce((a, b) => a + b, 0) / amounts.length;
        bonusValue += mean;
        bonusValueTop += Math.max(...amounts);
        roundWin += mean;
      } else if (outcome.bonus.kind === 'holdSpin') {
        // The whole round is drawn up front and the player has no say in it, so
        // its value can be read straight off rather than played out - and it
        // adds nothing to the ceiling, which is the same number.
        const { total, filled, cells, spins } = outcome.bonus;
        // Twelve cells takes the major, fifteen the grand, and whichever is
        // taken drops back to its seed.
        const tier = filled >= GRID_TIERS.grand ? 'grand'
          : filled >= GRID_TIERS.major ? 'major' : null;
        let jackpot = 0;
        if (tier) {
          jackpot = pots[tier];
          jackpots[tier].hits++;
          jackpots[tier].paid += jackpot;
          pots[tier] = GRID_SEEDS[tier] * totalStake;
        }

        bonusValue += total + jackpot;
        bonusValueTop += total + jackpot;
        roundWin += total + jackpot;
        // Cells only. The meters are reported on their own below, and folding
        // them in here would hide the one figure the cell ladder is tuned
        // against behind a jackpot that lands once in a hundred thousand spins.
        gridValue += total;
        gridCells += cells.length;
        gridRespins += spins.length;
        if (filled === 15) gridFilled++;
        if (total + jackpot > gridTop) gridTop = total + jackpot;
      } else {
        const stops = stopsForFiveOfAKind(outcome.bonus.symbol);
        const win = applyStops(outcome, stops).score.total;
        bonusValue += win;
        bonusValueTop += win;
        roundWin += win;
      }
    }
    const fsRng = new Rng(gameNumber).derive('freespins');
    let guard = 0;
    while (free > 0 && guard < 500) {
      free--;
      guard++;
      freeSpinsPlayed++;
      const sub = resolveSpin({
        gameNumber: (fsRng.int(0xffffffff)) >>> 0,
        stakePerLine, lines, freeSpin: true,
      });
      roundWin += sub.score.total;
      free += sub.score.freeSpinsAwarded;
    }

    won += roundWin;
    if (roundWin > biggest) biggest = roundWin;
  }

  return {
    staked, won, hits, nudgeOffers, holdOffers, featureTriggers, freeSpinsPlayed, biggest,
    bonusRounds, bonusKinds, bonusValue, bonusValueTop,
    gridValue, gridCells, gridFilled, gridRespins, gridTop, jackpots,
  };
}

// ---- report ----------------------------------------------------------------

const detFailures = checkDeterminism();
console.log('determinism    :', detFailures.length === 0
  ? 'PASS (2000 game numbers replayed identically)'
  : `FAIL (${detFailures.length}): ${detFailures.slice(0, 5).join(', ')}`);

const spread = checkSpread();
console.log('stop spread    :', `${spread.unique} unique boards from 50000 game numbers (${spread.collisions} repeats)`);

// Nudging must never change the outcome of an unnudged board.
const probe = resolveSpin({ gameNumber: 0xdeadbeef, stakePerLine, lines });
const reScored = evaluateWindow(buildWindow(probe.stops), stakePerLine, lines, false);
console.log('re-score       :', reScored.total === probe.score.total ? 'PASS' : 'FAIL');

const g = checkGamble();
console.log('gamble card    :', `${((g.red / g.draws) * 100).toFixed(2)}% red over ${g.draws.toLocaleString()} draws`);
console.log('gamble return  :', `${(g.edge * 100).toFixed(2)}% (all ${GAMBLE_STEPS} steps taken every time - even money, so RTP is unchanged)`);

console.log(`\nsimulating ${spins.toLocaleString()} base spins at ${totalStake} per spin...`);
const r = simulate(spins);
const pct = (n) => `${(n * 100).toFixed(2)}%`;

console.log('RTP            :', pct(r.won / r.staked));
// The spinner is stopped by the player, so the machine has to survive one who
// never misses the top prize - that ceiling is the number that must stay < 100%.
console.log('RTP ceiling    :', pct((r.won - r.bonusValue + r.bonusValueTop) / r.staked), '(perfect winner-spinner play)');
console.log('hit rate       :', pct(r.hits / spins), '(base game line/scatter wins)');
console.log('nudge offers   :', pct(r.nudgeOffers / spins));
console.log('hold offers    :', pct(r.holdOffers / spins));
console.log('free spins     :', `1 in ${Math.round(spins / Math.max(1, r.featureTriggers))} spins, ${r.freeSpinsPlayed.toLocaleString()} played`);
console.log('bonus round    :', `1 in ${Math.round(spins / Math.max(1, r.bonusRounds))} spins, ${JSON.stringify(r.bonusKinds)}`);
console.log('bonus RTP      :', pct(r.bonusValue / r.staked), `(spinner at the top prize every time: ${pct(r.bonusValueTop / r.staked)})`);

const grids = r.bonusKinds.holdSpin;
if (grids > 0) {
  // The round pays out of the same budget as the kinds it took weight from, so
  // the figure to tune against is what one round is worth - the others sit at
  // roughly six times the total stake.
  console.log('hold and spin  :', [
    `${(r.gridValue / grids / totalStake).toFixed(2)}x stake per round in cells`,
    `${(r.gridCells / grids).toFixed(1)} cells over ${(r.gridRespins / grids).toFixed(1)} respins`,
    `grid filled 1 in ${Math.round(grids / Math.max(1, r.gridFilled))} rounds`,
    `biggest round ${(r.gridTop / totalStake).toFixed(0)}x stake`,
  ].join(', '));

  // The meters are the reason the paytable was trimmed, so what they actually
  // hand back is the number that says whether the trade was fair.
  for (const tier of ['major', 'grand']) {
    const j = r.jackpots[tier];
    console.log(`${tier} meter`.padEnd(15) + ':', j.hits === 0 ? 'never landed in this run' : [
      `1 in ${Math.round(spins / j.hits)} spins`,
      `averaging ${(j.paid / j.hits / totalStake).toFixed(0)}x stake`,
      `${pct(j.paid / r.staked)} of RTP`,
    ].join(', '));
  }
}
console.log('biggest round  :', `${round2(r.biggest)} (${(r.biggest / totalStake).toFixed(1)}x stake)`);
console.log('\nnote: RTP above excludes nudge and hold value, which the player controls.');
console.log(`free spin multiplier x${FREE_SPIN_MULTIPLIER}, awards ${JSON.stringify(SCATTER_FREE_SPINS)}`);
console.log(`bonus triggers on ${BONUS_TRIGGER}+ bonus symbols; the free-spin kind is counted in the free spins played above.`);
