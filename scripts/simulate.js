/**
 * Headless sanity check for the maths: determinism, return to player, hit rate
 * and feature frequency. Run with `npm run simulate -- 500000`.
 */

import { resolveSpin, evaluateWindow, buildWindow, round2 } from '../src/game/engine.js';
import { newGameNumber, Rng, formatGameNumber } from '../src/game/rng.js';
import { SCATTER_FREE_SPINS, FREE_SPIN_MULTIPLIER } from '../src/game/symbols.js';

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

  for (let i = 0; i < count; i++) {
    const gameNumber = newGameNumber();
    staked += totalStake;

    const outcome = resolveSpin({ gameNumber, stakePerLine, lines });
    let roundWin = outcome.score.total;
    if (outcome.score.total > 0) hits++;
    if (outcome.nudges > 0) nudgeOffers++;
    if (outcome.holdOffer) holdOffers++;

    // Free spins, assuming the player takes every one and never retriggers past
    // a sane cap.
    let free = outcome.score.freeSpinsAwarded;
    if (free > 0) featureTriggers++;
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

  return { staked, won, hits, nudgeOffers, holdOffers, featureTriggers, freeSpinsPlayed, biggest };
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

console.log(`\nsimulating ${spins.toLocaleString()} base spins at ${totalStake} per spin...`);
const r = simulate(spins);
const pct = (n) => `${(n * 100).toFixed(2)}%`;

console.log('RTP            :', pct(r.won / r.staked));
console.log('hit rate       :', pct(r.hits / spins), '(base game line/scatter wins)');
console.log('nudge offers   :', pct(r.nudgeOffers / spins));
console.log('hold offers    :', pct(r.holdOffers / spins));
console.log('free spins     :', `1 in ${Math.round(spins / Math.max(1, r.featureTriggers))} spins, ${r.freeSpinsPlayed.toLocaleString()} played`);
console.log('biggest round  :', `${round2(r.biggest)} (${(r.biggest / totalStake).toFixed(1)}x stake)`);
console.log('\nnote: RTP above excludes nudge and hold value, which the player controls.');
console.log(`free spin multiplier x${FREE_SPIN_MULTIPLIER}, awards ${JSON.stringify(SCATTER_FREE_SPINS)}`);
