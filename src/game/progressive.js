/**
 * The two progressive meters.
 *
 * Deliberately not part of `engine.js`. Everything in there is a pure function
 * of the game number, and a pot is the opposite: it is the one thing on this
 * machine that depends on how much has been played rather than on which number
 * came up. Keeping it out here means the engine's promise stays exactly as
 * strong as it was, and the exception has somewhere to be written down.
 *
 * A hold-and-spin round takes the major at twelve cells and the grand at
 * fifteen, and whichever is taken drops back to its seed. Both are held in
 * credits and survive a reload - a meter that starts again from the seed every
 * time the page loads is not a progressive, it is a decoration.
 */

import { GRID_SEEDS, GRID_RATES } from './symbols.js';
import { round2 } from './engine.js';

const STORE_KEY = 'tinySlots.progressives';

export class Progressives {
  /**
   * @param {number} totalStake - the bet the seeds are sized against, taken once
   *   at construction and never revisited.
   *
   * Deliberately not re-seeded when the player changes their bet. A pot is
   * money, not a multiplier, and re-sizing it upwards on a stake change would
   * hand out the difference: bet max once to inflate the meters, drop back to
   * the minimum, and collect a jackpot the small bets never paid for. The
   * consequence - that a pot is worth relatively more to a small bet than a
   * large one - is exactly the consequence a real machine has, and is noted in
   * the README rather than engineered around.
   */
  constructor(totalStake) {
    this.seeds = {
      major: round2(GRID_SEEDS.major * totalStake),
      grand: round2(GRID_SEEDS.grand * totalStake),
    };
    this.pots = { ...this.seeds };
    this.load();
  }

  /** Back to the seeds, for the debug drawer. */
  reset() {
    this.pots = { ...this.seeds };
    this.save();
  }

  /**
   * A slice of one bet into each meter. The rates are a share of the stake, so
   * both climb faster for a player betting more - which is the point of them.
   */
  contribute(totalStake) {
    this.pots.major = round2(this.pots.major + GRID_RATES.major * totalStake);
    this.pots.grand = round2(this.pots.grand + GRID_RATES.grand * totalStake);
    this.save();
  }

  /** Hand over a pot and drop it back to the seed. */
  take(tier) {
    const won = this.pots[tier];
    this.pots[tier] = this.seeds[tier];
    this.save();
    return won;
  }

  // ---- persistence --------------------------------------------------------
  //
  // Wrapped because storage is not always there to be written to: private
  // browsing and a full quota both throw, and a machine that will not boot
  // because it could not save a jackpot meter is worse than one that forgets it.

  load() {
    try {
      const saved = JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) ?? 'null');
      if (!saved) return;
      for (const tier of ['major', 'grand']) {
        const v = Number(saved[tier]);
        if (Number.isFinite(v) && v >= this.seeds[tier]) this.pots[tier] = round2(v);
      }
    } catch {
      // Left at the seeds.
    }
  }

  save() {
    try {
      globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify(this.pots));
    } catch {
      // The meters still work for this session; they just will not outlive it.
    }
  }
}
