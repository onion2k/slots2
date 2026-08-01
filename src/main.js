/**
 * Tiny Slots - orchestration.
 *
 * Owns the round flow: take the bet, resolve the outcome from a game number,
 * drive the drums, run the nudge / hold / free-spin features and present wins.
 */

import './style.css';

import { Stage } from './render/stage.js';
import { PALETTE } from './render/ogl/dotmatrix.js';
import { SlotMachine } from './game/engine.js';
import { newGameNumber, formatGameNumber } from './game/rng.js';
import { SYMBOLS, SYM, STAKE_OPTIONS, LINE_OPTIONS, REEL_COUNT, ROW_COUNT } from './game/symbols.js';
import { Hud } from './ui/hud.js';
import { Audio } from './audio.js';

const stage = new Stage(document.getElementById('scene'));
const audio = new Audio();
// Empty, like a cabinet nobody has played yet: boot drops straight into attract
// and the player feeds it, rather than the machine handing out a free float.
const machine = new SlotMachine({ credits: 0, stakePerLine: 0.2, lines: 20 });

/** Presentation mode, distinct from the rules engine's own state. */
let mode = 'idle'; // idle | spinning | nudge | paying | attract
let displayWin = 0;
let forcedSeed = null;
let autoLeft = 0;
let skipRequested = false;
let nudgeEndsAt = 0;
let nudgeSkipped = false;
let attractPhase = 0;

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

const hud = new Hud({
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
});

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

stage.onButton((name) => {
  audio.resume();
  if (name.startsWith('reel-')) handleReelPress(Number(name.slice(5)));
});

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
  let running = 0;
  let anticipated = false;

  for (let i = 0; i < REEL_COUNT; i++) {
    let duration = 1.5 + i * 0.3;
    if (i >= 2 && running >= 2) {
      duration += 1.5;
      anticipated = true;
    }
    stage.reels[i].spinTo(outcome.stops[i], { delay: i * 0.13, duration });
    running += scatterByReel[i];
  }

  if (anticipated) {
    await wait(2.4);
    stage.matrix.show('HERE IT COMES', { color: PALETTE.red, mode: 'flash', hold: 2.2, border: 'alarm', priority: 2 });
  }

  // Click each drum as it lands.
  let landed = 0;
  await waitUntil(() => {
    const stopped = stage.reels.filter((r) => r.isIdle).length;
    while (landed < stopped) {
      audio.reelStop(landed);
      stage.bump(0.06);
      landed++;
    }
    return stopped === REEL_COUNT;
  });

  const settled = machine.settle();
  await presentResult(settled.kind === 'nudges' ? await runNudgePhase(settled.count) : settled);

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
    stage.matrix.show(`LINE ${w.line + 1}  ${w.count} ${def.name.toUpperCase()}  ${w.amount.toFixed(2)}`, {
      color: PALETTE.gold, hold: 1.0, border: 'chase', priority: 1,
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
    stage.matrix.show(`${label} ${result.win.toFixed(2)}`, {
      color: PALETTE.gold, mode: multiple >= 15 ? 'rainbow' : 'static', hold: 1.6, border: 'party', priority: 1,
    });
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
  const ui = {
    mode,
    // Collecting banks the lot, so the win meter starts clean rather than
    // holding the last round's figure through the whole attract loop.
    displayWin: attract ? 0 : mode === 'paying' ? displayWin : machine.lastWin,
    spinEnabled: attract || mode === 'idle' || mode === 'nudge' || mode === 'paying',
    spinLabel: attract ? 'Start'
      : mode === 'nudge' ? 'Done'
        : mode === 'paying' ? 'Skip'
          : machine.inFreeSpins ? 'Free' : 'Spin',
    collectEnabled: mode === 'idle' && !machine.inFreeSpins && machine.credits > 0,
    autoplay: autoLeft > 0,
    autoLeft,
  };
  hud.sync(machine, ui);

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

initialBoard();
hud.setMuted(false);
// An empty machine has only one sensible resting state, and it is the one the
// Collect path already builds: drums free-running under "Add credits to start".
enterAttract();

// The control bar's height changes as it wraps, so feed it back to the stage and
// let it frame the cabinet in whatever space is left.
const trackInsets = () => {
  const { top, bottom } = hud.insets();
  stage.setInsets(top, bottom);
};
const insetObserver = new ResizeObserver(trackInsets);
insetObserver.observe(document.querySelector('.hud-bottom'));
insetObserver.observe(document.querySelector('.panel-left'));
window.addEventListener('resize', trackInsets);
trackInsets();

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
requestAnimationFrame(frame);

// Handy for poking at outcomes from the console. `tick` advances the game by
// hand, which is useful when requestAnimationFrame is throttled.
window.tinySlots = {
  machine,
  stage,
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
