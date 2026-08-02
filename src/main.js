/**
 * Tiny Slots - orchestration.
 *
 * Owns the round flow: take the bet, resolve the outcome from a game number,
 * drive the drums, run the nudge / hold / free-spin features and present wins.
 */

import './style.css';

import { PALETTE } from './render/palette.js';
import { SlotMachine, stopsForFiveOfAKind } from './game/engine.js';
import { newGameNumber, formatGameNumber } from './game/rng.js';
import { SYMBOLS, SYM, STAKE_OPTIONS, LINE_OPTIONS, REEL_COUNT, ROW_COUNT } from './game/symbols.js';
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

/** Presentation mode, distinct from the rules engine's own state. */
let mode = 'idle'; // idle | spinning | nudge | bonus | paying | attract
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
  bigWin: 'Big win',
};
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
  { text: 'Every spin is decided by one game number  -  replay it to see the same result', mode: 'scroll', color: PALETTE.cyan, speed: 36, border: 'idle' },
];

// The prompt is too wide for the 96-dot matrix to hold still, so it scrolls. It
// alternates with the title because this is now the boot state too, and the
// game should say its name before it asks for money.
const ATTRACT_MESSAGES = [
  { text: 'Tiny Slots', mode: 'rainbow', hold: 2.4, border: 'party' },
  { text: 'Add credits to start', mode: 'scroll', color: PALETTE.gold, speed: 30, border: 'party' },
];

function enterAttract() {
  const banked = machine.collect();
  mode = 'attract';
  autoLeft = 0;
  displayWin = 0;
  attractPhase = 0;
  setForcedSeed(null);

  stage.clearHighlights();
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
    autoLeft = autoLeft > 0 ? 0 : 10;
    audio.click();
    if (autoLeft > 0 && mode === 'idle') playRound();
    syncUi();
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
    if (mode !== 'idle' || machine.inFreeSpins || machine.credits <= 0) return;
    enterAttract();
  },
  onReplay: () => {
    const last = hud.history[0];
    if (last === undefined) return;
    setForcedSeed(last, true);
  },
  onForceSeed: (value, playNow = false) => setForcedSeed(value, playNow),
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
    autoLeft = 0;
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

  hud.setSeed(gameNumber);
  mode = 'spinning';
  displayWin = 0;
  skipRequested = false;
  stage.clearHighlights();
  stage.matrix.clearQueue();
  stage.matrix.show(
    wasFree ? `FREE SPIN ${machine.freeSpinTotal - machine.freeSpinsLeft} OF ${machine.freeSpinTotal}` : `GAME ${formatGameNumber(gameNumber)}`,
    { color: wasFree ? PALETTE.magenta : PALETTE.amber, hold: 1.6, border: wasFree ? 'party' : 'chase' },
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

    let duration = 1.5 + i * 0.3;
    if (i >= 2 && ahead >= 2) {
      duration += 1.5;
      anticipated = true;
    }
    if (teaseFrom >= 0 && i >= teaseFrom) duration += TEASE_EXTRA_SPIN;
    stage.reels[i].spinTo(outcome.stops[i], { delay: i * 0.13, duration });
    spun.push(i);
  }

  if (anticipated) {
    await wait(2.4);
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

  machine.ready();
  mode = 'idle';
  paintHolds();
  syncUi();

  // Free spins run themselves; autoplay only advances in the base game.
  if (machine.inFreeSpins) {
    await wait(0.9);
    playRound();
  } else if (autoLeft > 0) {
    autoLeft--;
    syncUi();
    await wait(0.7);
    if (autoLeft >= 0 && machine.canSpin()) playRound();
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
    await wait(machine.holdsAvailable ? 1.2 : 0.5);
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
      mode: 'stack', color: PALETTE.gold, hold: 1.0, border: 'chase', priority: 1,
    });
    audio.win(i);
    stage.pulse(0.4);
    await wait(0.85);
  }

  if (result.scatterCount >= 3 && !skipRequested) {
    stage.highlightCells(machine.outcome.score.scatterCells, 0xffe066);
    stage.matrix.show(`${result.scatterCount} SCATTERS`, { color: PALETTE.gold, mode: 'flash', hold: 1.2, border: 'party', priority: 1 });
    audio.win(4);
    await wait(1.0);
  }

  // Everything lit at once for the total.
  const allCells = wins.flatMap((w) => w.cells)
    .concat(result.scatterCount >= 3 ? machine.outcome.score.scatterCells : []);
  if (allCells.length) stage.highlightCells(allCells, 0xffd54f);

  if (result.win > 0) {
    const label = multiple >= 40 ? 'MEGA WIN' : multiple >= 15 ? 'BIG WIN' : 'WIN';
    if (multiple >= 15) {
      audio.bigWin();
      stage.pulse(1.6);
      stage.bump(0.3);
      stage.matrix.burst(90);
      stage.matrix.show(label, { mode: 'rainbow', hold: 1.4, border: 'party', priority: 2 });
    }
    await countUp(result.win, multiple >= 15 ? 1.6 : 0.9);
    showTotal(label, result.win, { color: PALETTE.gold, mode: multiple >= 15 ? 'rainbow' : 'static', hold: 1.6, border: 'party', priority: 1 });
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

  await wait(skipRequested ? 0 : 0.5);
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
    collectEnabled: !!stage && (spinnerLive || (mode === 'idle' && !machine.inFreeSpins && machine.credits > 0)),
    collectLabel: spinnerLive ? 'Stop' : 'Collect',
    collectArmed: spinnerLive,
    autoplay: autoLeft > 0,
    autoLeft,
  };
  hud.sync(machine, ui);
  if (!stage) return;

  // Attract mode runs a lamp round the deck; otherwise the reel buttons only
  // light for the feature that is actually asking for a pick.
  const chase = attract ? Math.floor(attractPhase * ATTRACT_CHASE_HZ) % REEL_COUNT : -1;
  const canPickReel = mode === 'nudge' || (mode === 'idle' && machine.holdsAvailable);
  for (let i = 0; i < REEL_COUNT; i++) {
    // The cap colour is eased towards its target every frame, so only the lamp
    // actually on the chase gets the amber - handing every button amber at once
    // washes the whole deck and the sequence stops reading.
    const onChase = attract && i === chase;
    stage.setButton(`reel-${i}`, {
      // Lamps only glow on an enabled button, so attract keeps them live even
      // though pressing one does nothing until the machine has credit.
      enabled: attract || canPickReel,
      lit: attract ? onChase : mode === 'nudge' ? true : machine.heldReels[i],
      color: onChase || mode === 'nudge' ? 0xffc400 : machine.heldReels[i] ? 0xff2bd6 : 0x1f6feb,
    });
  }
}

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------

function initialBoard() {
  stage.reels.forEach((reel, i) => reel.setStop(START_STOPS[i]));
  machine.lastStops = START_STOPS.slice();
}

hud.setMuted(false);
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

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  tickWaiters(dt);
  updateCameraTour();
  stage.update(dt);
  if (mode === 'attract') attractPhase += dt;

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
    for (let t = 0; t < seconds; t += step) {
      tickWaiters(step);
      updateCameraTour();
      stage.update(step);
      if (mode === 'attract') attractPhase += step;
    }
    syncUi();
  },
  collect: () => enterAttract(),
  insertCredit: () => leaveAttract(),
};
