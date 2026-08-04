/**
 * Symbol set, reel strips and paytable.
 *
 * Reel strips are fixed data: a spin outcome is nothing more than five stop
 * positions into these strips, so an outcome is fully described by five small
 * integers and can be recreated from the game number alone.
 */

export const SYM = {
  CHERRY: 0,
  LEMON: 1,
  GRAPE: 2,
  BELL: 3,
  BAR: 4,
  SEVEN: 5,
  DIAMOND: 6,
  WILD: 7,
  SCATTER: 8,
  BONUS: 9,
};

export const SYMBOLS = [
  { id: SYM.CHERRY, key: 'CHERRY', name: 'Cherry', color: 0xff2d55, glow: 0x6b0018 },
  { id: SYM.LEMON, key: 'LEMON', name: 'Lemon', color: 0xffd60a, glow: 0x6b5200 },
  { id: SYM.GRAPE, key: 'GRAPE', name: 'Grape', color: 0xa855f7, glow: 0x3b0a63 },
  { id: SYM.BELL, key: 'BELL', name: 'Bell', color: 0xffb300, glow: 0x6b4000 },
  { id: SYM.BAR, key: 'BAR', name: 'Bar', color: 0xf5f0e6, glow: 0x555044 },
  { id: SYM.SEVEN, key: 'SEVEN', name: 'Seven', color: 0xff3b30, glow: 0x7a0d06 },
  { id: SYM.DIAMOND, key: 'DIAMOND', name: 'Diamond', color: 0x40e0ff, glow: 0x00566b },
  { id: SYM.WILD, key: 'WILD', name: 'Wild', color: 0xff00d4, glow: 0x6b0059 },
  { id: SYM.SCATTER, key: 'SCATTER', name: 'Scatter', color: 0xffe066, glow: 0x7a6000 },
  // Hot orange, deliberately away from the scatter's gold: the two are the only
  // symbols that pay nothing on a line, and confusing them mid-spin would gut
  // the anticipation.
  { id: SYM.BONUS, key: 'BONUS', name: 'Bonus', color: 0xff5a1f, glow: 0x7a1e00 },
];

export const REEL_COUNT = 5;
export const ROW_COUNT = 3;

/**
 * Per-reel strips. Wilds are absent from reel 1 and 5 and scatters are thinned
 * on the middle reels, which is what keeps the hit rate sane.
 *
 * Every strip is exactly 32 entries and must stay that way: a reel's drum radius
 * is derived from its own strip length, so a longer strip would give one drum a
 * different diameter inside a shroud sized for the others. The bonus symbol
 * therefore replaces a low-value symbol on each strip rather than being added to
 * it - one per reel, well clear of that strip's scatter so the two teases never
 * run into each other.
 */
const C = SYM.CHERRY, L = SYM.LEMON, G = SYM.GRAPE, B = SYM.BELL,
  R = SYM.BAR, S7 = SYM.SEVEN, D = SYM.DIAMOND, W = SYM.WILD, SC = SYM.SCATTER,
  BO = SYM.BONUS;

// Two of the five strips (reels 2 and 4) carry a second bonus symbol; the
// other three keep one, as before. See the note on BONUS_INDEX below for why
// a strip can carry more than one at all. Each pair sits at least six
// positions apart, circularly, and at least six clear of that strip's
// scatter: the window only ever spans three consecutive positions, so
// anything four or more apart can never show twice at once, and this leaves
// a wide margin either side of that floor.
export const REEL_STRIPS = [
  [C, L, B, G, S7, C, R, L, D, G, C, B, L, SC, G, R, C, S7, L, B, G, C, D, L, R, G, B, C, BO, S7, G, R],
  [L, G, BO, B, R, S7, L, W, G, C, D, B, L, G, SC, R, C, S7, G, L, B, D, C, R, BO, G, B, W, C, S7, L, G],
  [G, C, R, L, B, D, G, S7, C, W, L, B, G, R, SC, C, L, D, G, B, S7, L, C, R, G, W, B, BO, C, G, D, S7],
  [B, L, G, BO, S7, R, B, W, L, D, G, C, B, L, SC, S7, G, R, C, L, B, D, G, S7, BO, W, L, R, B, G, C, L],
  [R, C, L, B, G, D, S7, C, R, L, G, B, SC, C, S7, L, D, G, R, B, C, L, G, S7, C, B, BO, R, G, D, C, S7],
];

/** Line pays as a multiple of the per-line stake: [x3, x4, x5]. */
export const PAYTABLE = {
  [SYM.CHERRY]: [5, 15, 50],
  [SYM.LEMON]: [6, 18, 60],
  // Grape x4 and bell x4 are a step and a half under where the rest of the table
  // sits, and deliberately: the two of them fund the progressive meters, which
  // have to come from the base game because the bonus round has nothing like
  // enough to spare. See the note in the README - the trim is worth about 0.6
  // points of RTP, the meters hand exactly that back, and it went here rather
  // than onto a headline prize because the headline prizes are too rare to
  // fund anything. A step off diamond x5 saves 0.0014 points; funding this from
  // there would have meant cutting 1000 to about 570.
  [SYM.GRAPE]: [10, 28, 90],
  [SYM.BELL]: [12, 48, 150],
  [SYM.BAR]: [18, 75, 240],
  [SYM.SEVEN]: [30, 125, 500],
  [SYM.DIAMOND]: [50, 250, 1000],
  [SYM.WILD]: [75, 375, 1250],
};

/** Scatters pay on total stake, anywhere on the reels. */
export const SCATTER_PAYS = { 3: 2, 4: 10, 5: 50 };
export const SCATTER_FREE_SPINS = { 3: 8, 4: 12, 5: 20 };
export const FREE_SPIN_MULTIPLIER = 3;

// ---------------------------------------------------------------------------
// bonus round
// ---------------------------------------------------------------------------

/** Bonus symbols anywhere on the window; this many opens the bonus round. */
export const BONUS_TRIGGER = 3;

/**
 * Which bonus game the round plays. Drawn from the game number, so replaying a
 * number replays the same round - repeat an entry to weight it.
 *
 * The weights are a budget, not a preference. Putting a symbol that pays nothing
 * on every strip costs the base game around six points of RTP, and the bonus is
 * what hands them back - so the round has to average roughly eight times the
 * total stake, and no more. The spinner is cheapest per round and the one the
 * player actually plays, so it leads; the big win is the most expensive prize on
 * the machine and is correspondingly the rarest way in. Hold and spin sits in
 * the middle at around six times the stake, which is what let it be added by
 * taking a slot from the spinner and one from the free spins rather than by
 * re-tuning anything.
 *
 * The other three kinds have a value dial - the cell ladder, the spinner
 * prizes, the free-spin count - that came down when the round started opening
 * more often (see REEL_STRIPS). The big win does not: it is always a real five
 * of a kind at the paytable's own price, and shrinking that would mean either
 * a smaller combo than "five of a kind" is supposed to be or a cut to the base
 * paytable's top end, neither of which this prize should cost. So its slot
 * count is what moved instead, roughly halved against the other three, which
 * leaves its absolute frequency close to where it always was even though the
 * round around it now opens noticeably more often.
 */
export const BONUS_KINDS = [
  'spinner', 'spinner', 'spinner', 'spinner', 'spinner', 'spinner', 'spinner', 'spinner',
  'freeSpins', 'freeSpins', 'freeSpins', 'freeSpins', 'freeSpins', 'freeSpins',
  'holdSpin', 'holdSpin', 'holdSpin', 'holdSpin',
  'bigWin',
];

/**
 * Free spins the bonus can grant. Short next to the scatter's 8/12/20, because
 * these are guaranteed rather than won: at the triple multiplier each one is
 * worth a bit over twice the total stake.
 *
 * Trimmed from [3, 4] alongside every other value below when the round started
 * triggering about two and a half times as often - see the note on
 * REEL_STRIPS. Each entry still buys a real free spin rather than a token one.
 */
export const BONUS_FREE_SPINS = [2, 3];

/**
 * Winner-spinner prizes as multiples of the total stake, cheapest first. The
 * player stops the cycle themselves, so this list is the only thing bounding the
 * round: the top prize sets what perfect play is worth, not the average.
 *
 * Scaled down from [1, 2, 3, 4, 5, 6, 8] for the same reason as the free-spin
 * count above - the round now opens more often, so what it pays per visit had
 * to come down to keep RTP where it was budgeted.
 */
export const SPINNER_PRIZES = [0.5, 0.75, 1, 1.25, 1.75, 2, 2.5];

/**
 * Big-win targets. Both are on all five strips, so five of a kind is actually
 * reachable - wild is not, being absent from reels 1 and 5. Repeats weight the
 * draw towards the seven; the diamond pays double and should stay a surprise.
 */
export const BIG_WIN_SYMBOLS = [SYM.SEVEN, SYM.SEVEN, SYM.SEVEN, SYM.DIAMOND];

// ---------------------------------------------------------------------------
// hold and spin
// ---------------------------------------------------------------------------

/**
 * Respins the grid starts with, and gets back every time a cell locks. Three is
 * the number every machine that has ever run this feature uses, and it is the
 * right one: two is over before it has started, four stops the counter meaning
 * anything.
 */
export const GRID_RESPINS = 3;

/**
 * Chance per respin that a reel lands its bonus symbol and locks a cell.
 *
 * Per *reel*, not per spin: one bonus symbol per strip means a reel can only
 * show it at one row at a time, so this is the whole of the lock rate. Tuned
 * against `npm run simulate` - it sets what the round pays, how long it runs and
 * how often the grid fills, all three at once, and the last two climb steeply
 * either side of this value. At 0.085 the grid fills once in fifteen hundred
 * rounds and the jackpot may as well not exist; at 0.13 it fills once in
 * thirty-five and the round runs ten seconds longer to get there.
 */
export const GRID_LOCK_CHANCE = 0.1;

/**
 * What a locked cell carries, as a multiple of the total stake. Repeats weight
 * the draw, so most cells are small change and the round is built out of the
 * few that are not - a grid of nothing but top values would pay more than the
 * strips ever took.
 *
 * Roughly halved from its first cut - [0.2 x6, 0.3 x4, 0.5 x4, 1 x3, 2 x2, 5]
 * - once two of the five strips gained a second bonus symbol and the round
 * started opening about two and a half times as often. See the note on
 * REEL_STRIPS: the shape of the ladder is unchanged, only its scale.
 */
export const GRID_VALUES = [
  0.1, 0.1, 0.1, 0.1, 0.1, 0.1,
  0.2, 0.2, 0.2, 0.2,
  0.3, 0.3, 0.3, 0.3,
  0.5, 0.5, 0.5,
  1, 1,
  2,
];

/**
 * Cells that take each progressive meter. Both are read off the count the round
 * already produces, so the feature needed no new rule to hang them on: the major
 * lands on one round in twelve and the grand on one in a hundred and fifty-six,
 * which is one spin in 8,400 and one in 109,000.
 */
export const GRID_TIERS = { major: 12, grand: 15 };

/**
 * Where each meter starts, as a multiple of the total bet, and what share of
 * every bet it takes.
 *
 * The seeds are not free - a seeded pot pays `seed + rate x interval` every time
 * it lands, so the seed alone costs `seed / interval` on top of the rate. The
 * two meters measure at 0.25 and 0.32 points against the 0.598 the paytable trim
 * took out, which is what makes the whole exercise a transfer rather than a
 * giveaway. Both halves are measured, not asserted: `npm run simulate` plays the
 * meters rather than valuing them, because what a meter pays depends on how long
 * it has been since it last paid.
 *
 * In practice the major lands about every 8,400 spins carrying 21x the bet, and
 * the grand about every 120,000 carrying somewhere near 370x - so the grand is
 * rarer and far larger than a fixed prize of the same cost could be, which is
 * the whole point of letting it climb. The grand's figures are the loosest here:
 * even five million spins only lands it forty-odd times, so treat them as the
 * right order rather than the right number.
 *
 * The rates are also what makes the meters worth looking at: together they move
 * about 1.6p a spin at the default bet, and proportionally more as it climbs.
 * Anything much smaller is a number that never appears to change.
 */
export const GRID_SEEDS = { major: 8, grand: 80 };
export const GRID_RATES = { major: 0.0015, grand: 0.0025 };

/**
 * The strip indices of each reel's bonus symbols, found once at load rather
 * than written down: the strips are the source of truth, and a hand-copied
 * table would quietly rot the first time one was edited.
 *
 * Two per strip rather than one, and it still caps the round at one new lock
 * per reel per respin: they are spaced far enough apart (see the note on
 * REEL_STRIPS) that the three-row window can never show both at once, so a
 * reel showing its bonus symbol at all is still showing exactly one of them.
 */
export const BONUS_INDEX = REEL_STRIPS.map((strip) => (
  strip.map((s, i) => (s === SYM.BONUS ? i : -1)).filter((i) => i >= 0)
));

// ---------------------------------------------------------------------------
// gamble
// ---------------------------------------------------------------------------

/**
 * Double-or-nothing on the colour of a card, offered after a base-game win.
 *
 * Even money on an exactly even chance, so the gamble carries no house edge:
 * the machine returns the same whether the player never touches it or takes
 * every ladder to the top. That is what lets it sit on top of a tuned paytable
 * without moving RTP, and why `simulate.js` checks the draw is actually even
 * rather than taking the claim on trust.
 */
export const GAMBLE_STEPS = 4;

/**
 * Most a win may be worth and still be gambled, as a multiple of the total
 * stake. Fairness is not the constraint here - variance is. Four doublings of
 * an already-large win swings the meter further than a machine this size wants,
 * so the cap keeps the ladder a side bet rather than the main event.
 */
export const GAMBLE_LIMIT = 25;

export const GAMBLE_RED = 'red';
export const GAMBLE_BLACK = 'black';

/** 20 paylines over the 5x3 window. Each entry is the row index per reel. */
export const PAYLINES = [
  [1, 1, 1, 1, 1],
  [0, 0, 0, 0, 0],
  [2, 2, 2, 2, 2],
  [0, 1, 2, 1, 0],
  [2, 1, 0, 1, 2],
  [0, 0, 1, 0, 0],
  [2, 2, 1, 2, 2],
  [1, 0, 0, 0, 1],
  [1, 2, 2, 2, 1],
  [1, 0, 1, 0, 1],
  [1, 2, 1, 2, 1],
  [0, 1, 1, 1, 0],
  [2, 1, 1, 1, 2],
  [0, 1, 0, 1, 0],
  [2, 1, 2, 1, 2],
  [1, 1, 0, 1, 1],
  [1, 1, 2, 1, 1],
  [0, 2, 0, 2, 0],
  [2, 0, 2, 0, 2],
  [0, 0, 2, 0, 0],
];

/** Selectable line counts - the player always plays lines 1..n in order. */
export const LINE_OPTIONS = [1, 3, 5, 9, 15, 20];

/** Selectable stake per line, in credits. */
export const STAKE_OPTIONS = [0.1, 0.2, 0.5, 1, 2, 5, 10];

export function symbolAt(reel, index) {
  const strip = REEL_STRIPS[reel];
  return strip[((index % strip.length) + strip.length) % strip.length];
}

export function stripLength(reel) {
  return REEL_STRIPS[reel].length;
}
