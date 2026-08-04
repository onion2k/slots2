/**
 * Tiny Slots - orchestration.
 *
 * Owns the round flow: take the bet, resolve the outcome from a game number,
 * drive the drums, run the nudge / hold / free-spin features and present wins.
 */

import './style.css';

import { PALETTE } from './render/palette.js';
import { SlotMachine, stopsForFiveOfAKind, round2 } from './game/engine.js';
import { newGameNumber, formatGameNumber } from './game/rng.js';
import {
  SYMBOLS, SYM, STAKE_OPTIONS, LINE_OPTIONS, REEL_COUNT, ROW_COUNT,
  GAMBLE_RED, GAMBLE_BLACK, GRID_RESPINS, GRID_TIERS,
} from './game/symbols.js';
import { Progressives } from './game/progressive.js';
import { Hud } from './ui/hud.js';
import { Audio } from './audio.js';

// The renderer arrives on its own chunk, after the page has painted - see the
// boot section at the foot of this file. Until it lands there is no stage, and
// nothing that touches one may run.
let stage = null;
const audio = new Audio();
// Empty, like a cabinet nobody has played yet: boot drops straight into attract
// and the player feeds it, rather than the machine handing out a free float.
const machine = new SlotMachine({ credits: 0, stakePerLine: 0.2, lines: 20 });
// The meters outlive the session, and are the one thing on the machine not
// derived from a game number - see the note at the top of progressive.js.
const progressives = new Progressives(machine.totalStake);

/** Presentation mode, distinct from the rules engine's own state. */
let mode = 'idle'; // idle | spinning | nudge | bonus | gamble | paying | attract
let displayWin = 0;
let forcedSeed = null;
let autoLeft = 0;
let skipRequested = false;
let nudgeEndsAt = 0;
let nudgeSkipped = false;
let attractPhase = 0;
let spinnerIndex = 0;
let spinnerStopped = false;
/** True only while the winner spinner is cycling and waiting to be stopped. */
let spinnerLive = false;
/** Hold-and-spin state, for the feature card and the top box mid-round. */
let gridPot = 0;
let gridLocked = 0;
let gridRespinsLeft = 0;
/** Locked cells as the top box wants them: `{ reel, row, label, color }`. */
const gridCells = [];
/** Colour the player called this step, or null while the offer is still open. */
let gambleChoice = null;
let gambleTaken = false;
/** True only while a gamble step is open and waiting to be called. */
let gambleLive = false;
let turbo = false;
/** Index into AUTO_COUNTS, or -1 for off. `autoLeft` counts down from it. */
let autoIndex = -1;

// ---------------------------------------------------------------------------
// win tiers
// ---------------------------------------------------------------------------

/**
 * How a win is celebrated, by what it is worth as a multiple of the total stake.
 * Highest first; `winTier` walks down and takes the first one that fits, so an
 * ordinary win falls through to the entry with no threshold at all.
 *
 * The machine used to treat 2x and 200x the same above a single 15x cut, which
 * spent the whole celebration budget on the first tier and left nothing to say
 * about the rest. Every field here escalates together - the count-up gets longer,
 * the burst bigger and the fanfare gains a run - because a tier that only changes
 * the word on the marquee is not a tier the player feels.
 */
const WIN_TIERS = [
  { at: 60, label: 'EPIC WIN', count: 3.4, pulse: 2.4, bump: 0.5, burst: 190, fanfare: 2, mode: 'rainbow' },
  { at: 25, label: 'MEGA WIN', count: 2.6, pulse: 2.0, bump: 0.4, burst: 140, fanfare: 1, mode: 'rainbow' },
  { at: 10, label: 'BIG WIN', count: 1.8, pulse: 1.6, bump: 0.3, burst: 90, fanfare: 0, mode: 'rainbow' },
  { at: 0, label: 'WIN', count: 0.9, pulse: 0, bump: 0, burst: 0, fanfare: -1, mode: 'static' },
];

/**
 * The smallest win that gets a celebration, which is also what autoplay stops
 * on. Derived from the table rather than written down twice, so moving a
 * threshold cannot leave autoplay stopping on a different cut to the one that
 * actually throws the party.
 */
const CELEBRATED_TIER = Math.min(...WIN_TIERS.filter((t) => t.fanfare >= 0).map((t) => t.at));

function winTier(multiple) {
  return WIN_TIERS.find((t) => multiple >= t.at) ?? WIN_TIERS[WIN_TIERS.length - 1];
}

// ---------------------------------------------------------------------------
// autoplay and turbo
// ---------------------------------------------------------------------------

/** Auto cycles through these and then back to off. */
const AUTO_COUNTS = [10, 25, 50];

/**
 * Turbo shortens the base spin and the win walk - the two things a player who
 * has seen them a few hundred times is sitting through. Features are left at
 * full speed deliberately: they are the parts worth watching, and the nudge,
 * spinner and gamble all run on input timeouts that a blanket scale would
 * quietly halve along with everything else.
 */
const TURBO_SPIN_SCALE = 0.45;
const TURBO_PRESENT_SCALE = 0.45;
/** Below this a count-up stops reading as a number climbing at all. */
const TURBO_COUNT_FLOOR = 0.5;

/** Seconds a reel animation should take, given the turbo setting. */
const spinTime = (s) => (turbo ? s * TURBO_SPIN_SCALE : s);
/** Seconds a presentation beat should be held for. */
const beat = (s) => (turbo ? s * TURBO_PRESENT_SCALE : s);

// ---------------------------------------------------------------------------
// gamble
// ---------------------------------------------------------------------------

/** A player who wanders off keeps what is standing rather than losing it. */
const GAMBLE_TIMEOUT = 9000;
/** Held while the card is face down, before it is turned over. */
const GAMBLE_SUSPENSE = 0.9;

/**
 * The gamble is played on the cabinet's own deck buttons, like nudging and
 * holding. Only the two ends do anything: they are the two calls, as far apart
 * as the deck can put them, and everything between them goes dark. Taking the
 * money stays on the Collect button, where taking money already lives - a third
 * lit cap in the middle only added a colour the player had to learn.
 *
 * Both tint the cap itself, not just the lamp, because here the colour is the
 * whole message - the deck's moulded blue showing through would leave red and
 * black as two slightly different shades of the same button.
 *
 * Black is a silver-white cap rather than anything approaching black. A cap is
 * lit from its own colour, so a dark one simply reads as a button that is off,
 * which is the opposite of what it has to say. Physical machines solve it the
 * same way, and the marquee points at each one by name.
 */
const GAMBLE_ROLES = {
  0: { call: GAMBLE_RED, color: 0xff2d2d },
  4: { call: GAMBLE_BLACK, color: 0xdce4ff },
};

// ---------------------------------------------------------------------------
// bonus round tuning
// ---------------------------------------------------------------------------

/** What the 5x7 face fits across the 96-dot panel; past this, stack it small. */
const MATRIX_LINE_CHARS = 16;

/**
 * How far the reels slow while the last of them decide the bonus, and how much
 * longer they run for. Tuned against the clock: the tease lands at about four
 * and a half seconds, which is a long beat without being a wait - it happens
 * roughly one spin in fifteen, so it cannot outstay its welcome.
 */
const TEASE_TIME_SCALE = 0.42;
const TEASE_EXTRA_SPIN = 0.9;
/** Long enough to cover the whole tease, so the idle loop cannot cut in. */
const TEASE_MESSAGE_HOLD = 6;
const BONUS_TITLES = {
  freeSpins: 'Free spins',
  spinner: 'Winner spinner  -  stop it where you want it',
  holdSpin: 'Hold and spin  -  fill the grid to win the grand',
  bigWin: 'Big win',
};

/**
 * Hold and spin. The respins are short and the same length every time: the round
 * runs to eight of them on average, and a spin that takes as long as a base game
 * one would turn that into half a minute of watching drums.
 */
const GRID_SPIN_TIME = 0.85;
const GRID_SPIN_STAGGER = 0.1;
/** A beat on each new lock, so two landing together still read as two. */
const GRID_LOCK_BEAT = 0.55;
/**
 * What a locked cell's plaque is tinted, by what it is worth as a multiple of
 * the total stake. Read highest first, so the top rung takes the top colour -
 * the point is that a player can see a good grid from across the room without
 * reading a single number off it.
 */
// Thresholds against GRID_VALUES, which now tops out at 2 rather than 5 - see
// the note on REEL_STRIPS. Rescaled with it, so the top band is still the top
// value on the ladder rather than a colour nothing can ever reach.
const GRID_BANDS = [
  { at: 2, color: 0xff2bd6, dots: PALETTE.magenta },
  { at: 1, color: 0xffd54f, dots: PALETTE.gold },
  { at: 0.3, color: 0x00e5ff, dots: PALETTE.cyan },
  { at: 0, color: 0xff5a1f, dots: PALETTE.amber },
];

/**
 * A cell's worth for the top box, as a multiple of the total bet with the
 * leading zero dropped - `.5` rather than `0.50`. Two characters is what the
 * grid has room for, and it is the same figure at every stake, which cash is
 * not: a top cell is 1.00 at the minimum bet and 1000.00 at the maximum.
 */
function gridLabel(multiple) {
  if (multiple >= 1) return String(Math.round(multiple));
  return String(Number(multiple.toFixed(1))).replace(/^0/, '');
}

/** Push the round and the meters at the top box; it draws from state. */
function syncTopBox() {
  if (!stage) return;
  stage.topBox.setMeters(progressives.pots.major, progressives.pots.grand);
  stage.topBox.setGrid(gridCells);
  stage.topBox.setRound(gridLocked > 0
    ? { pot: gridPot, respinsLeft: gridRespinsLeft, filled: gridLocked }
    : null);
}
/** Unrelated speeds again, so the spinner's drums do not turn as one block. */
const SPINNER_SPEEDS = [0.26, 0.34, 0.2, 0.3, 0.4];
/** Seconds a prize is shown for, tightening each step down to the floor. */
const SPINNER_STEP = 0.6;
const SPINNER_STEP_MIN = 0.18;
/** A player who never presses still gets paid, on whatever is showing. */
const SPINNER_TIMEOUT = 12000;
/**
 * Walking the drums onto the prize is the payoff, so it is unhurried: each one
 * takes about a second and they go one after another rather than together.
 */
const SPINNER_LAND_TIME = 1.1;
const SPINNER_LAND_STAGGER = 0.42;

// ---------------------------------------------------------------------------
// attract mode
// ---------------------------------------------------------------------------

/** What a coin buys, whether it arrives via +100 credits or via Spin. */
const CREDIT_TOP_UP = 100;
/** A neutral starting board, seeded so the first frame is always the same. */
const START_STOPS = [3, 11, 19, 7, 23];
/** Deliberately unrelated speeds, so the drums never fall into step. */
const ATTRACT_SPEEDS = [0.23, 0.31, 0.17, 0.27, 0.37];
/** Reel lamps step round at this rate while the machine is idle-attracting. */
const ATTRACT_CHASE_HZ = 4;

const IDLE_MESSAGES = [
  { text: 'Tiny Slots', mode: 'rainbow', hold: 2.4, border: 'party' },
  { text: 'Wild substitutes  -  3 scatters win free spins', mode: 'scroll', color: PALETTE.amber, speed: 34, border: 'chase' },
  { text: 'Press spin', mode: 'flash', color: PALETTE.green, hold: 1.8, border: 'chase' },
];

// The prompt is too wide for the 96-dot matrix to hold still, so it scrolls. It
// alternates with the title because this is now the boot state too, and the
// game should say its name before it asks for money.
const ATTRACT_MESSAGES = [
  { text: 'Tiny Slots', mode: 'rainbow', hold: 2.4, border: 'party' },
  { text: 'Add credits to start', mode: 'scroll', color: PALETTE.gold, speed: 30, border: 'party' },
];

/**
 * What the marquee says over a paid spin. Short enough to stand still - the big
 * face fits sixteen characters across the panel, and a spin is over long before
 * anything wider could scroll past.
 */
const SPIN_MESSAGES = [
  'Good luck',
  'Here we go',
  'Fingers crossed',
  'Hold tight',
  'Come on then',
  'Let it ride',
  'Best of luck',
];
let lastSpinMessage = '';

/** One of the above, never the same one twice running. */
function pickSpinMessage() {
  const options = SPIN_MESSAGES.filter((m) => m !== lastSpinMessage);
  lastSpinMessage = options[Math.floor(Math.random() * options.length)];
  return lastSpinMessage;
}

function enterAttract() {
  const banked = machine.collect();
  mode = 'attract';
  setAuto(-1);
  displayWin = 0;
  attractPhase = 0;
  setForcedSeed(null);

  stage.clearHighlights();
  stage.clearLockedCells();
  stage.matrix.clearQueue();
  stage.matrix.setIdleMessages(ATTRACT_MESSAGES);
  // Announced over the top of the attract loop, which takes back over once the
  // payout has been read out. Skipped when there was nothing to bank - this is
  // also the boot path, and "PAID 0.00" over an empty machine reads as a fault
  // rather than a payout.
  if (banked > 0) {
    stage.matrix.show(`PAID ${banked.toFixed(2)}`, {
      color: PALETTE.gold, mode: 'flash', hold: 2.0, border: 'party', priority: 2,
    });
    audio.bigWin();
  }

  stage.reels.forEach((reel, i) => reel.spinFree(ATTRACT_SPEEDS[i]));
  syncUi();
}

/** Feed the machine and wake it up. Both ways in add the same credit. */
function leaveAttract() {
  machine.addCredits(CREDIT_TOP_UP);
  mode = 'idle';

  stage.matrix.clearQueue();
  stage.matrix.setIdleMessages(IDLE_MESSAGES);
  stage.matrix.show('CREDIT ADDED', { color: PALETTE.green, hold: 1.4, priority: 1 });

  // Let the free-running drums decelerate onto the starting board rather than
  // snapping; extraTurns 0 keeps it to the shortest way round from wherever
  // each one happens to be.
  stage.reels.forEach((reel, i) => reel.spinTo(START_STOPS[i], { duration: 0.7 + i * 0.12, extraTurns: 0 }));
  machine.lastStops = START_STOPS.slice();

  audio.win(2);
  stage.pulse(0.8);
  syncUi();
}

// ---------------------------------------------------------------------------
// scheduling helpers, ticked from the render loop
// ---------------------------------------------------------------------------

const waiters = [];

function wait(seconds) {
  return new Promise((resolve) => waiters.push({ remaining: seconds, resolve }));
}

function waitUntil(predicate) {
  return new Promise((resolve) => waiters.push({ predicate, resolve }));
}

function tickWaiters(dt) {
  for (let i = waiters.length - 1; i >= 0; i--) {
    const w = waiters[i];
    if (w.predicate) {
      if (w.predicate()) {
        waiters.splice(i, 1);
        w.resolve();
      }
      continue;
    }
    w.remaining -= dt;
    if (w.remaining <= 0) {
      waiters.splice(i, 1);
      w.resolve();
    }
  }
}

// ---------------------------------------------------------------------------
// HUD wiring
// ---------------------------------------------------------------------------

const hud = new Hud(untilReady({
  onSpin: () => handleSpinPress(),
  onStakeStep: (dir) => stepOption(STAKE_OPTIONS, machine.stakePerLine, dir, (v) => machine.setStake(v)),
  onLinesStep: (dir) => stepOption(LINE_OPTIONS, machine.lines, dir, (v) => machine.setLines(v)),
  onMaxBet: () => {
    if (mode === 'attract') return;
    if (machine.setLines(LINE_OPTIONS[LINE_OPTIONS.length - 1])) {
      machine.setStake(STAKE_OPTIONS[STAKE_OPTIONS.length - 1]);
      audio.click();
      syncUi();
    }
  },
  onAuto: () => {
    // Arming autoplay against an empty machine would leave it primed to spend
    // the credit the moment one arrives.
    if (mode === 'attract') return;
    // Off -> 10 -> 25 -> 50 -> off. Pressing it part-way through a run steps to
    // the next size and starts that count again, rather than resuming a
    // remainder nobody is keeping track of.
    setAuto(autoIndex + 1 >= AUTO_COUNTS.length ? -1 : autoIndex + 1);
    audio.click();
    if (autoLeft > 0 && mode === 'idle') playRound();
    syncUi();
  },
  onTurbo: () => {
    turbo = !turbo;
    audio.click();
    hud.setTurbo(turbo);
  },
  onMute: () => {
    audio.setMuted(!audio.muted);
    hud.setMuted(audio.muted);
  },
  onAddCredit: () => {
    audio.resume();
    // In attract mode this is one of the two ways to feed the machine, and
    // leaveAttract does the crediting itself.
    if (mode === 'attract') {
      leaveAttract();
      return;
    }
    machine.addCredits(CREDIT_TOP_UP);
    audio.win(2);
    stage.matrix.show('CREDIT ADDED', { color: PALETTE.green, hold: 1.4, priority: 1 });
    syncUi();
  },
  onCollect: () => {
    audio.resume();
    // During the winner spinner this button is the stop, not the cash-out.
    if (mode === 'bonus') {
      stopSpinner();
      return;
    }
    // And during a gamble it takes the money off the ladder, which is the same
    // thing Collect means everywhere else - applied to the amount at risk
    // rather than the meter.
    if (mode === 'gamble') {
      if (gambleLive) gambleTaken = true;
      return;
    }
    if (mode !== 'idle' || machine.inFreeSpins || machine.credits <= 0) return;
    enterAttract();
  },
  onReplay: () => {
    const last = hud.history[0];
    if (last === undefined) return;
    setForcedSeed(last, true);
  },
  onForceSeed: (value, playNow = false) => setForcedSeed(value, playNow),
  onResetProgressives: () => {
    progressives.reset();
    syncTopBox();
    syncUi();
  },
  onReelKey: (index) => handleReelPress(index),
}));

/**
 * Wraps the HUD callbacks so none of them fire before the renderer has landed.
 * The buttons are disabled in that window anyway, but the keyboard reaches spin,
 * the paytable and the reel picks directly, and every one of those paths ends up
 * talking to the drums or the marquee.
 */
function untilReady(handlers) {
  return Object.fromEntries(
    Object.entries(handlers).map(([name, fn]) => [name, (...args) => (stage ? fn(...args) : undefined)]),
  );
}

/** Arm autoplay at AUTO_COUNTS[index], or disarm it entirely at -1. */
function setAuto(index) {
  autoIndex = index < 0 || index >= AUTO_COUNTS.length ? -1 : index;
  autoLeft = autoIndex < 0 ? 0 : AUTO_COUNTS[autoIndex];
}

/** Called by the two colour buttons, and by the R / B keys. */
function callGamble(colour) {
  if (!gambleLive || gambleChoice !== null) return;
  gambleChoice = colour;
  audio.click();
}

function stepOption(options, current, dir, apply) {
  const idx = options.indexOf(current);
  const next = options[Math.min(options.length - 1, Math.max(0, (idx < 0 ? 0 : idx) + dir))];
  if (next !== undefined && apply(next)) {
    audio.click();
    syncUi();
  }
}

function setForcedSeed(value, playNow = false) {
  forcedSeed = value;
  hud.setForcedSeed(value);
  if (value !== null) {
    stage.matrix.show(`NEXT ${formatGameNumber(value)}`, { color: PALETTE.cyan, hold: 1.6, priority: 1 });
  }
  if (playNow && mode === 'idle') playRound();
}

// ---------------------------------------------------------------------------
// input routing
// ---------------------------------------------------------------------------

function wireCabinetButtons() {
  stage.onButton((name) => {
    audio.resume();
    if (name.startsWith('reel-')) handleReelPress(Number(name.slice(5)));
  });
}

function handleSpinPress() {
  audio.resume();
  audio.click();
  // Spin is the other way to feed the machine: it wakes it up and credits it,
  // but does not spend anything - the player still chooses when to play.
  if (mode === 'attract') {
    leaveAttract();
    return;
  }
  if (mode === 'nudge') {
    nudgeSkipped = true;
    return;
  }
  if (mode === 'paying') {
    skipRequested = true;
    return;
  }
  if (mode === 'idle') playRound();
}

function handleReelPress(index) {
  if (index < 0 || index >= REEL_COUNT) return;

  if (mode === 'gamble') {
    const role = GAMBLE_ROLES[index];
    if (gambleLive && role) callGamble(role.call);
    return;
  }

  if (mode === 'nudge') {
    if (machine.nudgesLeft <= 0 || stage.reels[index].spinning) return;
    machine.nudge(index);
    stage.reels[index].nudge();
    audio.nudge();
    stage.bump(0.05);
    nudgeEndsAt = performance.now() + 12000;
    previewNudge();
    syncUi();
    return;
  }

  if (mode === 'idle' && machine.holdsAvailable) {
    if (machine.toggleHold(index)) {
      audio.click();
      paintHolds();
      syncUi();
    }
  }
}

// ---------------------------------------------------------------------------
// round flow
// ---------------------------------------------------------------------------

async function playRound() {
  if (mode !== 'idle') return;

  if (!machine.canSpin()) {
    stage.matrix.show('INSERT CREDIT', { color: PALETTE.red, mode: 'flash', hold: 2, border: 'alarm', priority: 3 });
    audio.lose();
    setAuto(-1);
    syncUi();
    return;
  }

  const gameNumber = forcedSeed ?? newGameNumber();
  setForcedSeed(null);

  const wasFree = machine.inFreeSpins;
  // `spin` clears the hold flags as it consumes them, so they have to be read
  // first: a held reel is not respun at all below.
  const held = machine.heldReels.slice();
  const outcome = machine.spin(gameNumber);
  if (!outcome) return;

  // A free spin costs nothing, so it feeds nothing: the meters take their slice
  // of money actually staked, which is the only thing that keeps them honest.
  if (!wasFree) {
    progressives.contribute(machine.totalStake);
    syncTopBox();
  }

  hud.setSeed(gameNumber);
  mode = 'spinning';
  displayWin = 0;
  skipRequested = false;
  stage.clearHighlights();
  stage.matrix.clearQueue();
  // Free spins count themselves down; a paid spin just wishes you well. Either
  // way it is held past the end of the drums, so the panel stays lit until the
  // result - the anticipation tease and the win lines both outrank it and take
  // over the moment they have something to say.
  stage.matrix.show(
    wasFree ? `FREE SPIN ${machine.freeSpinTotal - machine.freeSpinsLeft} OF ${machine.freeSpinTotal}` : pickSpinMessage(),
    { color: wasFree ? PALETTE.magenta : PALETTE.amber, hold: 6, border: wasFree ? 'party' : 'chase' },
  );
  audio.reelStart();
  stage.pulse(0.5);
  syncUi();

  // Anticipation: if the stopped reels already carry two scatters, stretch the
  // reel that could complete the trigger.
  const scatterByReel = outcome.window.map((col) => col.filter((s) => s === SYM.SCATTER).length);
  const bonusByReel = outcome.window.map((col) => col.filter((s) => s === SYM.BONUS).length);
  let running = 0;
  let anticipated = false;

  // The bonus tease is the same idea taken further: the reel that brings the
  // count to two is the last one that lands normally, and everything after it
  // drops into slow motion under a camera push-in. If the second bonus lands on
  // reel 5 there is nothing left to watch, so there is nothing to tease.
  const teaseFrom = bonusTeaseFrom(bonusByReel);

  // A held reel keeps the symbols it already shows. It used to be respun onto
  // the same stop, which is correct but reads as a reel that ignored the hold.
  const spun = [];
  for (let i = 0; i < REEL_COUNT; i++) {
    // Scatters already showing to the left of this reel, counted before it is
    // skipped so a held reel still feeds the anticipation it is part of.
    const ahead = running;
    running += scatterByReel[i];
    if (held[i]) continue;

    // Turbo shortens the ordinary part of the spin only. The anticipation and
    // bonus tease are added at full length afterwards, so the beat that says
    // something is coming stands out further in turbo rather than less.
    let duration = spinTime(1.5 + i * 0.3);
    if (i >= 2 && ahead >= 2) {
      duration += 1.5;
      anticipated = true;
    }
    if (teaseFrom >= 0 && i >= teaseFrom) duration += TEASE_EXTRA_SPIN;
    stage.reels[i].spinTo(outcome.stops[i], { delay: spinTime(i * 0.13), duration });
    spun.push(i);
  }

  if (anticipated) {
    await wait(spinTime(2.4));
    stage.matrix.show('HERE IT COMES', { color: PALETTE.red, mode: 'flash', hold: 2.2, border: 'alarm', priority: 2 });
  }

  // Click each drum as it lands, and start the tease off the reels themselves
  // rather than a timer - slow motion changes when they land, so anything on a
  // clock would drift out of step with what the player is watching. Held reels
  // are idle from the outset, so both are asked about the reels by name rather
  // than counted: a held reel neither clicks nor delays the tease behind it.
  const clicked = new Set();
  let teasing = false;
  await waitUntil(() => {
    for (const i of spun) {
      if (clicked.has(i) || !stage.reels[i].isIdle) continue;
      clicked.add(i);
      audio.reelStop(clicked.size - 1);
      stage.bump(0.06);
    }
    if (teaseFrom >= 0 && !teasing && stage.reels.slice(0, teaseFrom).every((r) => r.isIdle)) {
      teasing = true;
      startBonusTease(teaseFrom);
    }
    return stage.reels.every((r) => r.isIdle);
  });

  if (teasing) await endBonusTease(outcome);

  let settled = machine.settle();
  if (settled.kind === 'nudges') settled = await runNudgePhase(settled.count);
  else if (settled.kind === 'bonus') settled = await runBonusPhase(settled.bonus);
  await presentResult(settled);

  // Autoplay stops on anything the player would have wanted to be there for.
  // Checked before the gamble, because the gamble is one of those things: a
  // ladder nobody is watching either stalls the run on its timeout or risks a
  // win unattended, and neither is a thing to do with someone's credit.
  const featured = settled.freeSpinsAdded > 0 || !!machine.outcome.bonus
    || settled.win >= machine.totalStake * CELEBRATED_TIER;
  if (featured && autoLeft > 0) {
    setAuto(-1);
    stage.matrix.show('AUTOPLAY STOPPED', { color: PALETTE.cyan, hold: 1.4, priority: 1 });
  }

  if (autoLeft === 0 && machine.canGamble()) await runGamblePhase();

  machine.ready();
  mode = 'idle';
  paintHolds();
  syncUi();

  // Free spins run themselves; autoplay only advances in the base game.
  if (machine.inFreeSpins) {
    await wait(beat(0.9));
    playRound();
  } else if (autoLeft > 0) {
    // Counted down here so the meter reads as spins still to come, including
    // the one that armed it - "Auto x10" plays ten, not eleven. Running out of
    // either spins or credit disarms, rather than leaving the button lit over a
    // run that has quietly stopped.
    autoLeft--;
    const more = autoLeft > 0 && machine.canSpin();
    if (!more) setAuto(-1);
    syncUi();
    if (more) {
      await wait(beat(0.7));
      playRound();
    }
  }
}

// ---------------------------------------------------------------------------
// bonus round
// ---------------------------------------------------------------------------

/**
 * First reel still to land when the second bonus symbol arrives, or -1 if there
 * is nothing left to tease by then.
 */
function bonusTeaseFrom(bonusByReel) {
  let running = 0;
  for (let i = 0; i < REEL_COUNT; i++) {
    running += bonusByReel[i];
    if (running >= 2) return i < REEL_COUNT - 1 ? i + 1 : -1;
  }
  return -1;
}

function startBonusTease(fromReel) {
  stage.setReelTimeScale(TEASE_TIME_SCALE);
  stage.focusReels(fromReel);
  audio.anticipate();
  stage.pulse(0.8);
  stage.matrix.show('BONUS COMING', {
    color: PALETTE.gold, mode: 'flash', hold: TEASE_MESSAGE_HOLD, border: 'party', priority: 2,
  });
}

/** Let the reels and camera go, and say so when the third bonus never came. */
async function endBonusTease(outcome) {
  stage.setReelTimeScale(1);
  stage.releaseFocus();
  // The tease message is held long enough to cover the whole slow-motion run, so
  // whatever is left of it goes now - at equal priority the matrix pushes the
  // outgoing message back onto the queue, and "BONUS COMING" would otherwise
  // keep resurfacing between the lines announcing the round it was teasing.
  stage.matrix.clearQueue();
  if (outcome.bonus) return;

  audio.lose();
  stage.matrix.show('BAD LUCK', { color: PALETTE.red, mode: 'flash', hold: 1.6, border: 'alarm', priority: 2 });
  await wait(1.3);
}

/** Runs the bonus round and returns the settled result once it is over. */
async function runBonusPhase(bonus) {
  mode = 'bonus';
  audio.feature();
  stage.pulse(2);
  stage.matrix.burst(120, PALETTE.gold);
  stage.highlightCells(machine.outcome.score.bonusCells, 0xff5a1f);
  stage.matrix.showSequence([
    { text: 'BONUS', mode: 'flash', color: PALETTE.gold, hold: 1.6, border: 'party', priority: 2 },
    { text: BONUS_TITLES[bonus.kind], mode: 'scroll', color: PALETTE.gold, border: 'party', speed: 34, priority: 2 },
  ]);
  syncUi();
  await wait(3.2);
  stage.clearHighlights();
  // The announcement has had its time; drop what is left of it so the round's
  // own messages do not alternate with the title that introduced them.
  stage.matrix.clearQueue();

  if (bonus.kind === 'freeSpins') await runBonusFreeSpins(bonus);
  else if (bonus.kind === 'spinner') await runWinnerSpinner(bonus);
  else if (bonus.kind === 'holdSpin') await runHoldAndSpin(bonus);
  else await runBigWin(bonus);

  mode = 'paying';
  // Each runner has had its say and been waited on; anything still queued would
  // now alternate with the win presentation that pays the round out.
  stage.matrix.clearQueue();
  syncUi();
  return machine.endBonus();
}

/**
 * Hand the player a set of free spins. The existing tail of `playRound` plays
 * them out on its own, at the usual triple multiplier, so the bonus round builds
 * its total through the machinery that was already there.
 */
async function runBonusFreeSpins(bonus) {
  machine.awardFreeSpins(bonus.freeSpins);
  audio.bigWin();
  stage.pulse(2);
  stage.matrix.burst(120, PALETTE.magenta);
  stage.matrix.showSequence([
    { text: `${bonus.freeSpins} FREE SPINS`, mode: 'flash', color: PALETTE.magenta, hold: 2.0, border: 'party', priority: 2 },
    { text: 'ALL LINE WINS PAY TRIPLE', mode: 'scroll', color: PALETTE.magenta, border: 'party', speed: 36, priority: 2 },
  ]);
  syncUi();
  await wait(2.8);
}

/**
 * Hold and spin: the grid round, played back from the schedule the game number
 * drew. Nothing here decides anything - it reveals.
 *
 * Only the reels with a free cell turn. A reel whose three cells are all locked
 * has nothing left to land and stands still, which is the clearest possible way
 * of showing how close the grid is to full without saying a word about it.
 */
async function runHoldAndSpin(bonus) {
  gridPot = 0;
  gridLocked = 0;
  gridRespinsLeft = GRID_RESPINS;
  gridCells.length = 0;
  const free = Array.from({ length: REEL_COUNT }, () => ROW_COUNT);
  syncTopBox();

  // The symbols that opened the round are already sitting on the drums, so they
  // are plaqued where they landed before anything moves.
  for (const cell of bonus.cells.slice(0, bonus.start)) {
    free[cell.reel]--;
    await lockGridCell(cell);
  }
  stage.matrix.show(`${GRID_RESPINS} RESPINS`, { color: PALETTE.cyan, mode: 'flash', hold: 1.2, border: 'party', priority: 2 });
  await wait(1.0);

  for (const spin of bonus.spins) {
    const turning = [];
    for (let i = 0; i < REEL_COUNT; i++) {
      if (free[i] <= 0) continue;
      stage.reels[i].spinTo(spin.stops[i], { delay: i * GRID_SPIN_STAGGER, duration: GRID_SPIN_TIME, extraTurns: 1 });
      turning.push(i);
    }

    const clicked = new Set();
    await waitUntil(() => {
      for (const i of turning) {
        if (clicked.has(i) || !stage.reels[i].isIdle) continue;
        clicked.add(i);
        audio.reelStop(clicked.size - 1);
        stage.bump(0.05);
      }
      return turning.every((i) => stage.reels[i].isIdle);
    });

    for (const index of spin.locks) {
      const cell = bonus.cells[index];
      free[cell.reel]--;
      await lockGridCell(cell);
    }

    // A lock buys the counter back; anything else spends one of it.
    gridRespinsLeft = spin.locks.length ? GRID_RESPINS : gridRespinsLeft - 1;
    syncUi();
    if (spin.locks.length) {
      stage.matrix.show(`${GRID_RESPINS} RESPINS`, { color: PALETTE.cyan, mode: 'flash', hold: 0.9, border: 'party', priority: 1 });
    } else {
      audio.tick();
      stage.matrix.show(`${gridRespinsLeft} LEFT`, { color: gridRespinsLeft > 1 ? PALETTE.amber : PALETTE.red, hold: 0.7, border: gridRespinsLeft > 1 ? 'chase' : 'alarm', priority: 1 });
    }
    await wait(0.5);
  }

  stage.matrix.clearQueue();
  // The meters are read off the same cell count the round has been showing all
  // along, so nothing new has to be explained at the end of it: twelve cells
  // takes the major, all fifteen takes the grand.
  const tier = bonus.filled >= GRID_TIERS.grand ? 'grand'
    : bonus.filled >= GRID_TIERS.major ? 'major' : null;
  const jackpot = tier ? progressives.take(tier) : 0;

  if (tier) {
    audio.fanfare(2);
    stage.pulse(2.4);
    stage.bump(0.5);
    stage.matrix.burst(190, tier === 'grand' ? PALETTE.magenta : PALETTE.gold);
    stage.topBox.burst(90, tier === 'grand' ? PALETTE.magenta : PALETTE.gold);
    stage.matrix.showSequence([
      {
        text: tier === 'grand' ? 'GRID COMPLETE' : `${bonus.filled} CELLS`,
        mode: 'flash', color: PALETTE.magenta, hold: 1.8, border: 'party', priority: 3,
      },
      {
        text: `${tier.toUpperCase()} ${jackpot.toFixed(2)}`,
        mode: 'rainbow', hold: 2.4, border: 'party', priority: 3,
      },
    ]);
    await wait(4.4);
  } else {
    audio.bigWin();
    stage.matrix.burst(120, PALETTE.gold);
    showTotal('GRID', bonus.total, { color: PALETTE.gold, mode: 'flash', hold: 2.2, border: 'party', priority: 3 });
    await wait(1.8);
  }

  machine.awardBonusCash(bonus.total + jackpot);
  // The pot is the machine's now, and the card goes with it - the win meter is
  // about to count the same money up.
  gridPot = 0;
  gridLocked = 0;
  gridRespinsLeft = 0;
  gridCells.length = 0;
  stage.clearLockedCells();
  syncTopBox();

  // Put the board back. The drums have wandered a long way from the spin that
  // opened the round, and its line wins are still waiting to be paid - walking
  // them home means the symbols really are under the frames when they are.
  const home = machine.outcome.stops;
  stage.reels.forEach((reel, i) => reel.settleTo(home[i], { delay: i * 0.06, duration: 0.5 }));
  await waitUntil(() => stage.reels.every((r) => r.isIdle));
  syncUi();
}

/** One cell locking: the plaque goes up, the pot climbs, the machine says so. */
async function lockGridCell(cell) {
  const multiple = cell.value / Math.max(machine.totalStake, 0.01);
  const band = GRID_BANDS.find((b) => multiple >= b.at) ?? GRID_BANDS[GRID_BANDS.length - 1];

  gridPot = round2(gridPot + cell.value);
  gridLocked++;
  stage.lockCell(cell.reel, cell.row, band.color);
  // The same cell, twice: a lit plaque on the drum where it landed, and its
  // value on the top box, tinted to match so the two are obviously one thing.
  gridCells.push({ reel: cell.reel, row: cell.row, label: gridLabel(multiple), color: band.dots });
  syncTopBox();
  audio.win(Math.min(4, gridLocked));
  stage.pulse(0.6);
  stage.matrix.show(`${cell.value.toFixed(2)}\nPOT ${gridPot.toFixed(2)}`, {
    mode: 'stack', color: PALETTE.gold, hold: GRID_LOCK_BEAT, border: 'party', priority: 2,
  });
  syncUi();
  await wait(GRID_LOCK_BEAT);
}

/**
 * Cycle the prizes and let the player take the one they stop on. The stop is
 * genuinely theirs - the wheel is fixed by the game number, the moment is not -
 * so the cycle tightens as it goes and the top prizes pass quickly.
 */
async function runWinnerSpinner(bonus) {
  const prizes = bonus.prizes;
  spinnerIndex = 0;
  spinnerStopped = false;
  stage.reels.forEach((reel, i) => reel.spinFree(SPINNER_SPEEDS[i]));
  stage.matrix.show('PRESS COLLECT TO STOP', { mode: 'scroll', color: PALETTE.gold, border: 'party', speed: 38, priority: 2 });
  syncUi();
  await wait(2.2);

  const endsAt = performance.now() + SPINNER_TIMEOUT;
  let step = SPINNER_STEP;
  spinnerLive = true;
  syncUi();
  while (!spinnerStopped && performance.now() < endsAt) {
    showSpinnerPrize(prizes[spinnerIndex], step);
    audio.tick();
    await wait(step);
    if (spinnerStopped) break;
    spinnerIndex = (spinnerIndex + 1) % prizes.length;
    step = Math.max(SPINNER_STEP_MIN, step * 0.93);
  }
  spinnerLive = false;

  // Walk the drums onto the combination that was showing when they pressed, each
  // taking whichever way round reaches its symbol first. The board then scores
  // itself: the prize is on the reels, not just on the display.
  const prize = prizes[spinnerIndex];
  const stops = prize.stops;
  audio.feature();
  stage.matrix.clearQueue();
  stage.matrix.show(`YOU TOOK\n${comboText(prize)}`, {
    mode: 'stack', color: PALETTE.gold, hold: 3.4, border: 'party', priority: 3,
  });
  stage.reels.forEach((reel, i) => reel.settleTo(stops[i], {
    delay: i * SPINNER_LAND_STAGGER,
    duration: SPINNER_LAND_TIME,
  }));

  let landed = 0;
  await waitUntil(() => {
    const stopped = stage.reels.filter((r) => r.isIdle).length;
    while (landed < stopped) {
      audio.reelStop(landed);
      stage.bump(0.07);
      landed++;
    }
    return stopped === REEL_COUNT;
  });

  machine.applyBonusStops(stops);
  audio.bigWin();
  stage.pulse(1.6);
  stage.matrix.burst(120, PALETTE.gold);
  syncUi();
  await wait(1.0);
}

/** "3 BELL", the combination itself rather than a bare sum of money. */
function comboText(prize) {
  return `${prize.count} ${SYMBOLS[prize.symbol].name.toUpperCase()}  ${prize.amount.toFixed(2)}`;
}

/** One prize on the matrix, held exactly as long as this step of the cycle. */
function showSpinnerPrize(prize, hold) {
  // The queue is cleared each step: at equal priority a new message pushes the
  // old one back into the queue, and a cycle this long would otherwise leave a
  // pile of stale prizes to play out after the player has stopped.
  stage.matrix.clearQueue();
  stage.matrix.show(`${prize.count} ${SYMBOLS[prize.symbol].name.toUpperCase()}\n${prize.amount.toFixed(2)}`, {
    mode: 'stack', color: PALETTE.gold, hold, border: 'party', priority: 3,
  });
}

/** Called by the Collect button while the spinner is cycling. */
function stopSpinner() {
  if (!spinnerLive || spinnerStopped) return;
  spinnerStopped = true;
  audio.click();
}

/**
 * Spin straight to five of a kind. The reels land on a real board and it is
 * scored the usual way, so the win the player is paid is the win they can count
 * along the centre line.
 */
async function runBigWin(bonus) {
  const stops = stopsForFiveOfAKind(bonus.symbol);
  const def = SYMBOLS[bonus.symbol];
  stage.matrix.show(`FIVE ${def.name.toUpperCase()}S COMING`, {
    mode: 'scroll', color: PALETTE.gold, border: 'party', speed: 36, priority: 2,
  });
  audio.reelStart();
  stage.reels.forEach((reel, i) => reel.spinTo(stops[i], { delay: i * 0.12, duration: 1.6 + i * 0.3 }));

  let landed = 0;
  await waitUntil(() => {
    const stopped = stage.reels.filter((r) => r.isIdle).length;
    while (landed < stopped) {
      audio.reelStop(landed);
      stage.bump(0.08);
      landed++;
    }
    return stopped === REEL_COUNT;
  });

  machine.applyBonusStops(stops);
  await wait(0.4);
}

// ---------------------------------------------------------------------------
// gamble
// ---------------------------------------------------------------------------

/**
 * Double or nothing on the colour of a card, up to GAMBLE_STEPS times.
 *
 * The meter is live throughout - the win was already paid in, and each call
 * moves it - so the player watches the number they are risking rather than a
 * separate tally that gets reconciled at the end. Walking away, running out of
 * steps and losing all end the same way: whatever is standing is already in the
 * meter, and `endGamble` just says how much that was.
 */
async function runGamblePhase() {
  if (!machine.startGamble()) return;

  mode = 'gamble';
  audio.feature();
  stage.clearHighlights();
  stage.matrix.clearQueue();
  stage.matrix.show('GAMBLE  -  CALL THE CARD ON THE END DECK BUTTONS, OR COLLECT TO TAKE IT', {
    mode: 'scroll', color: PALETTE.magenta, border: 'party', speed: 36, priority: 2,
  });
  syncUi();
  await wait(1.4);

  while (machine.gambleStepsLeft > 0) {
    gambleChoice = null;
    gambleTaken = false;
    gambleLive = true;
    syncUi();

    stage.matrix.clearQueue();
    // The arrows point out at the two lit caps below - the marquee spans the
    // cabinet, so a line centred on it puts "<- RED" over the left of the deck
    // and "BLACK ->" over the right, which is where those buttons are.
    stage.matrix.show(`RISK ${machine.gambleStake.toFixed(2)}\n<- RED  BLACK ->`, {
      mode: 'stack', color: PALETTE.magenta, hold: GAMBLE_TIMEOUT / 1000, border: 'party', priority: 2,
    });

    const endsAt = performance.now() + GAMBLE_TIMEOUT;
    await waitUntil(() => gambleChoice !== null || gambleTaken || performance.now() >= endsAt);
    gambleLive = false;
    syncUi();
    // Taking, or letting it time out, both leave the ladder with the meter as it
    // stands. Only a call turns a card.
    if (gambleChoice === null) break;

    const result = machine.gamble(gambleChoice, newGameNumber());
    stage.matrix.clearQueue();
    stage.matrix.show('CARD DOWN', { color: PALETTE.cyan, mode: 'flash', hold: GAMBLE_SUSPENSE, border: 'alarm', priority: 2 });
    audio.card();
    await wait(GAMBLE_SUSPENSE);

    const colour = result.card === GAMBLE_RED ? PALETTE.red : PALETTE.cyan;
    stage.matrix.clearQueue();

    if (result.won) {
      audio.win(3);
      stage.pulse(1.2);
      stage.matrix.burst(70, colour);
      stage.matrix.show(`${result.card.toUpperCase()}\n${result.amount.toFixed(2)}`, {
        mode: 'stack', color: PALETTE.green, hold: 1.6, border: 'party', priority: 2,
      });
      hud.flashWin();
      syncUi();
      await wait(1.5);
      continue;
    }

    audio.lose();
    stage.matrix.show(`${result.card.toUpperCase()}\nGAMBLE LOST`, {
      mode: 'stack', color: PALETTE.red, hold: 2.0, border: 'alarm', priority: 3,
    });
    syncUi();
    await wait(1.8);
    break;
  }

  gambleLive = false;
  const taken = machine.endGamble();

  // The meter has been live the whole way up the ladder, so it already reads the
  // right figure; this just stops `paying` from putting the pre-gamble count-up
  // back on screen underneath the announcement.
  displayWin = taken;
  mode = 'paying';
  stage.matrix.clearQueue();
  syncUi();

  if (taken > 0) {
    showTotal('TAKEN', taken, { color: PALETTE.gold, hold: 1.6, border: 'party', priority: 1 });
    audio.win(4);
    await wait(1.2);
  }
}

/** Runs the nudge feature and returns the settled result once it is over. */
async function runNudgePhase(count) {
  mode = 'nudge';
  nudgeEndsAt = performance.now() + 12000;
  nudgeSkipped = false;
  audio.feature();
  stage.pulse(1);
  stage.matrix.show(`${count} NUDGE${count > 1 ? 'S' : ''}`, { color: PALETTE.gold, mode: 'flash', hold: 1.8, border: 'party', priority: 2 });
  stage.matrix.show('PICK A REEL TO NUDGE DOWN', { mode: 'scroll', color: PALETTE.gold, border: 'party', speed: 34 });
  syncUi();

  await waitUntil(() => nudgeSkipped || machine.nudgesLeft <= 0 || performance.now() >= nudgeEndsAt);
  await waitUntil(() => stage.reels.every((r) => r.isIdle));

  mode = 'paying';
  syncUi();
  return machine.endNudges();
}

/** While nudging, tell the player what the board is currently worth. */
function previewNudge() {
  const score = machine.outcome.score;
  if (score.total > 0) {
    const cells = score.wins.flatMap((w) => w.cells).concat(score.scatterCount >= 3 ? score.scatterCells : []);
    stage.highlightCells(cells, 0x00e676);
    stage.matrix.show(`HOLDING ${score.total.toFixed(2)}`, { color: PALETTE.green, hold: 1.2, border: 'party', priority: 2 });
  } else {
    stage.clearHighlights();
  }
}

async function presentResult(result) {
  mode = 'paying';
  syncUi();

  if (result.win <= 0 && result.freeSpinsAdded === 0) {
    stage.clearHighlights();
    audio.lose();
    if (machine.holdsAvailable) {
      stage.matrix.show('HOLD ANY REEL', { color: PALETTE.magenta, mode: 'flash', hold: 1.8, border: 'party', priority: 2 });
    } else {
      stage.matrix.show('NO WIN', { color: PALETTE.red, hold: 1.0 });
    }
    await wait(beat(machine.holdsAvailable ? 1.2 : 0.5));
    if (result.freeSpinsEnded) await announceFreeSpinTotal(result);
    return;
  }

  const multiple = result.win / Math.max(machine.totalStake, 0.01);
  const wins = result.wins.slice().sort((a, b) => b.amount - a.amount);

  // Walk the paying lines one at a time.
  for (let i = 0; i < wins.length && !skipRequested; i++) {
    const w = wins[i];
    const def = SYMBOLS[w.symbol];
    stage.highlightCells(w.cells, def.color);
    // Stacked: "LINE 20  5 DIAMOND  1000.00" is well past the sixteen characters
    // the big face fits across the panel, and a win line wants reading at a
    // glance rather than scrolling past.
    stage.matrix.show(`LINE ${w.line + 1}  ${w.count} ${def.name.toUpperCase()}\n${w.amount.toFixed(2)}`, {
      mode: 'stack', color: PALETTE.gold, hold: beat(1.0), border: 'chase', priority: 1,
    });
    audio.win(i);
    stage.pulse(0.4);
    await wait(beat(0.85));
  }

  if (result.scatterCount >= 3 && !skipRequested) {
    stage.highlightCells(machine.outcome.score.scatterCells, 0xffe066);
    stage.matrix.show(`${result.scatterCount} SCATTERS`, { color: PALETTE.gold, mode: 'flash', hold: beat(1.2), border: 'party', priority: 1 });
    audio.win(4);
    await wait(beat(1.0));
  }

  // Everything lit at once for the total.
  const allCells = wins.flatMap((w) => w.cells)
    .concat(result.scatterCount >= 3 ? machine.outcome.score.scatterCells : []);
  if (allCells.length) stage.highlightCells(allCells, 0xffd54f);

  if (result.win > 0) {
    const tier = winTier(multiple);
    // The bottom tier has no fanfare at all, which is what leaves the celebration
    // meaning something on the three above it. The label still goes up with the
    // total, so an ordinary win is announced, just not thrown a party.
    if (tier.fanfare >= 0) {
      audio.fanfare(tier.fanfare);
      stage.pulse(tier.pulse);
      stage.bump(tier.bump);
      stage.matrix.burst(tier.burst);
      stage.matrix.show(tier.label, { mode: 'rainbow', hold: beat(1.4), border: 'party', priority: 2 });
    }
    // Turbo shortens the count-up but never to nothing: a win that snaps to its
    // total is not one the player watched arrive, and the tiers are built on
    // that climb taking noticeably longer the more there is to count.
    await countUp(result.win, Math.max(turbo ? TURBO_COUNT_FLOOR : 0, beat(tier.count)));
    showTotal(tier.label, result.win, { color: PALETTE.gold, mode: tier.mode, hold: 1.6, border: 'party', priority: 1 });
    hud.flashWin();
  }

  if (result.freeSpinsAdded > 0) {
    audio.feature();
    stage.pulse(2);
    stage.matrix.burst(120, PALETTE.magenta);
    stage.matrix.showSequence([
      { text: `${result.freeSpinsAdded} FREE SPINS`, mode: 'flash', color: PALETTE.magenta, hold: 2.0, border: 'party', priority: 2 },
      { text: 'ALL LINE WINS PAY TRIPLE', mode: 'scroll', color: PALETTE.magenta, border: 'party', speed: 36, priority: 2 },
    ]);
    await wait(2.6);
  }

  if (result.freeSpinsEnded) await announceFreeSpinTotal(result);

  await wait(skipRequested ? 0 : beat(0.5));
}

/**
 * A label and an amount, kept on one line while it fits so a big win still gets
 * the full-size rainbow treatment, and stacked small once it would run off the
 * ends - which a five-figure win on a high stake does.
 */
function showTotal(label, amount, opts) {
  const money = amount.toFixed(2);
  const oneLine = `${label} ${money}`;
  if (oneLine.length <= MATRIX_LINE_CHARS) {
    stage.matrix.show(oneLine, opts);
    return;
  }
  stage.matrix.show(`${label}\n${money}`, { ...opts, mode: 'stack' });
}

async function announceFreeSpinTotal(result) {
  stage.matrix.show(`FREE SPINS PAID ${result.freeSpinWinnings.toFixed(2)}`, {
    mode: 'scroll', color: PALETTE.gold, border: 'party', speed: 34, priority: 2,
  });
  audio.bigWin();
  await wait(2.4);
}

async function countUp(target, duration) {
  const start = performance.now();
  let lastTick = 0;
  await waitUntil(() => {
    const t = Math.min(1, (performance.now() - start) / (duration * 1000));
    displayWin = target * (1 - Math.pow(1 - t, 3));
    if (t - lastTick > 0.08) {
      lastTick = t;
      audio.tick();
    }
    if (skipRequested) {
      displayWin = target;
      return true;
    }
    return t >= 1;
  });
  displayWin = target;
}

/** Held reels get a magenta frame down the whole column. */
function paintHolds() {
  if (!machine.holdsAvailable) return;
  const cells = [];
  for (let reel = 0; reel < REEL_COUNT; reel++) {
    if (!machine.heldReels[reel]) continue;
    for (let row = 0; row < ROW_COUNT; row++) cells.push({ reel, row });
  }
  if (cells.length) stage.highlightCells(cells, 0xff2bd6);
  else stage.clearHighlights();
}

// ---------------------------------------------------------------------------
// UI sync
// ---------------------------------------------------------------------------

function syncUi() {
  const attract = mode === 'attract';
  // The spinner is the one moment Collect is not a cash-out, and the round is
  // waiting on that press - so the button stays live and asks for it. The other
  // two bonus kinds run themselves, and leave it dark.
  const ui = {
    mode,
    // Collecting banks the lot, so the win meter starts clean rather than
    // holding the last round's figure through the whole attract loop.
    displayWin: attract ? 0 : mode === 'paying' ? displayWin : machine.lastWin,
    // Nothing is pressable until the machine exists to press: every control ends
    // up driving the drums, and the wait is a fraction of a second.
    spinEnabled: !!stage && (attract || mode === 'idle' || mode === 'nudge' || mode === 'paying'),
    spinLabel: attract ? 'Start'
      : mode === 'nudge' ? 'Done'
        : mode === 'paying' ? 'Skip'
          : machine.inFreeSpins ? 'Free' : 'Spin',
    // The two features that wait on a press keep Collect lit and rename it to
    // whatever the press means there; Spin goes dark for both, so there is one
    // obvious button and it is the one the feature is asking about.
    collectEnabled: !!stage && (spinnerLive || gambleLive
      || (mode === 'idle' && !machine.inFreeSpins && machine.credits > 0)),
    collectLabel: spinnerLive ? 'Stop' : gambleLive ? 'Take' : 'Collect',
    collectArmed: spinnerLive || gambleLive,
    autoplay: autoLeft > 0,
    autoLeft,
    turbo,
    gambleLive,
    gambleStake: machine.gambleStake,
    gambleStepsLeft: machine.gambleStepsLeft,
    // The grid card is the only place the pot is a number rather than a colour,
    // and the only running total the plaques cannot show for themselves.
    gridLive: gridLocked > 0,
    gridPot,
    gridLocked,
    gridRespinsLeft,
    progressives: progressives.pots,
  };
  hud.sync(machine, ui);
  if (!stage) return;

  const chase = attract ? Math.floor(attractPhase * ATTRACT_CHASE_HZ) % REEL_COUNT : -1;
  for (let i = 0; i < REEL_COUNT; i++) stage.setButton(`reel-${i}`, deckButton(i, attract, chase));
}

/** Deck lamp colours, by what the button is being asked to do. */
const LAMP_ACTIVE = 0xffc400;
const LAMP_HELD = 0xff2bd6;
const LAMP_IDLE = 0x1f6feb;

/**
 * What one deck button is doing right now.
 *
 * Three features and the attract chase all share these five buttons, so each
 * one's state is worked out here rather than as a stack of ternaries inside the
 * sync loop. Lamps only glow on an enabled button, which is why attract keeps
 * them live even though pressing one does nothing until the machine has credit.
 */
function deckButton(i, attract, chase) {
  if (attract) {
    // Only the lamp actually on the chase gets the amber: handing every button
    // amber at once washes the whole deck and the sequence stops reading.
    const onChase = i === chase;
    return { enabled: true, lit: onChase, color: onChase ? LAMP_ACTIVE : LAMP_IDLE };
  }

  // A gamble lights the two ends and nothing else, so the middle three are dead
  // caps with money up - there is nothing there to press by mistake.
  if (gambleLive) {
    const role = GAMBLE_ROLES[i];
    return role
      ? { enabled: true, lit: true, color: role.color, tint: true }
      : { enabled: false, lit: false, color: LAMP_IDLE };
  }

  if (mode === 'nudge') return { enabled: true, lit: true, color: LAMP_ACTIVE };

  const held = machine.heldReels[i];
  return {
    enabled: mode === 'idle' && machine.holdsAvailable,
    lit: held,
    color: held ? LAMP_HELD : LAMP_IDLE,
  };
}

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------

function initialBoard() {
  stage.reels.forEach((reel, i) => reel.setStop(START_STOPS[i]));
  machine.lastStops = START_STOPS.slice();
}

hud.setMuted(false);
hud.setTurbo(turbo);
syncUi();

// The control bar's height changes as it wraps, so feed it back to the stage and
// let it frame the cabinet in whatever space is left.
const trackInsets = () => {
  if (!stage) return;
  const { top, bottom } = hud.insets();
  stage.setInsets(top, bottom);
};
const insetObserver = new ResizeObserver(trackInsets);
insetObserver.observe(document.querySelector('.hud-bottom'));
insetObserver.observe(document.querySelector('.panel-left'));
window.addEventListener('resize', trackInsets);

// Browsers block WebAudio until a user gesture; with no boot screen to click
// through, unlock it on whatever gesture happens first.
window.addEventListener('pointerdown', () => audio.resume(), { once: true });
window.addEventListener('keydown', () => audio.resume(), { once: true });

// An unattended machine tours itself. Touching anything at all - not just spin -
// counts as the player arriving, so the camera is already coming home by the
// time they reach for a control. Capture phase so a handler that stops
// propagation cannot leave the tour running.
const TOUR_AFTER_IDLE = 12000;
let lastInputAt = performance.now();
const noteInput = () => { lastInputAt = performance.now(); };
window.addEventListener('pointerdown', noteInput, true);
window.addEventListener('pointermove', noteInput, true);
window.addEventListener('keydown', noteInput, true);
window.addEventListener('wheel', noteInput, true);

let lastTourMode = mode;

function updateCameraTour() {
  // The machine changing mode is the game being played, whether or not we saw
  // the input behind it: credit waking it out of attract counts, and so does a
  // round finishing, which restarts the idle countdown rather than dropping
  // straight back into the tour the moment the reels stop.
  if (mode !== lastTourMode) {
    lastTourMode = mode;
    lastInputAt = performance.now();
  }
  // A collected machine is unattended by definition, so it tours straight away
  // and keeps touring past a passing cursor - only feeding it credit, which is
  // what leaves attract, brings the camera home. A machine still holding credit
  // has to sit untouched for the idle timeout first.
  if (mode === 'attract') {
    stage.setTouring(true);
    return;
  }
  const unattended = mode === 'idle' && autoLeft === 0 && !machine.inFreeSpins;
  stage.setTouring(unattended && performance.now() - lastInputAt > TOUR_AFTER_IDLE);
}

let last = performance.now();
let syncAccum = 0;

/** One step of everything that moves between renders. */
function advance(dt) {
  tickWaiters(dt);
  updateCameraTour();
  // The idle loop only belongs to a machine waiting to be played - a round has
  // its own things to say, and says nothing when it has nothing.
  stage.matrix.setIdleEnabled(mode === 'idle' || mode === 'attract');
  stage.update(dt);
  if (mode === 'attract') attractPhase += dt;
}

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  advance(dt);

  syncAccum += dt;
  if (syncAccum > 0.08) {
    syncAccum = 0;
    syncUi();
  }

  requestAnimationFrame(frame);
}

/**
 * Bring up the 3D machine.
 *
 * The renderer is four fifths of the bundle - OGL, the stage, the cabinet, the
 * drums, the dot matrix - and none of it is needed to put the control panel on
 * screen. So it comes down on its own chunk while the browser paints the HUD.
 *
 * The fetch starts immediately; only the ~60 ms of building is held back to the
 * first frame. Waiting for a frame to *ask* for the chunk would strand a
 * backgrounded tab, where requestAnimationFrame may not fire for many seconds.
 */
const stageModule = import('./render/stage.js');

async function bootStage() {
  const { Stage } = await stageModule;
  stage = new Stage(document.getElementById('scene'));

  wireCabinetButtons();
  initialBoard();
  trackInsets();
  // The meters carried over from the last session, so the top box has something
  // to say before a single spin.
  syncTopBox();
  // An empty machine has only one sensible resting state, and it is the one the
  // Collect path already builds: drums free-running under "Add credits to start".
  enterAttract();

  last = performance.now();
  requestAnimationFrame(frame);
  // Marks the point the machine is on screen and playable, as distinct from the
  // HUD being interactive - which happens a good deal earlier.
  performance.mark('machine-ready');
}

// Build on the first frame, so the paint the HUD is waiting for happens first -
// with a timer as backstop, because a tab in the background gets no frames and
// should still be ready by the time it is looked at.
let booted = false;
const bootOnce = () => { if (!booted) { booted = true; bootStage(); } };
requestAnimationFrame(bootOnce);
setTimeout(bootOnce, 300);

// Handy for poking at outcomes from the console. `tick` advances the game by
// hand, which is useful when requestAnimationFrame is throttled.
window.tinySlots = {
  machine,
  // A getter: the renderer arrives after this object is built.
  get stage() { return stage; },
  playRound,
  setForcedSeed,
  get mode() { return mode; },
  tick(seconds = 1, step = 1 / 60) {
    for (let t = 0; t < seconds; t += step) advance(step);
    syncUi();
  },
  collect: () => enterAttract(),
  insertCredit: () => leaveAttract(),
};
