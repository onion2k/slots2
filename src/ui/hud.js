/**
 * DOM overlay: meters, bet controls, feature panels, paytable and the game
 * number panel that makes the deterministic RNG visible and replayable.
 */

import { SYMBOLS, PAYTABLE, SYM, BONUS_TRIGGER } from '../game/symbols.js';
import { formatGameNumber, parseGameNumber } from '../game/rng.js';

const $ = (id) => document.getElementById(id);
const money = (v) => v.toFixed(2);

export class Hud {
  constructor(handlers) {
    this.h = handlers;
    this.el = {
      credits: $('m-credits'),
      bet: $('m-bet'),
      win: $('m-win'),
      winBox: document.querySelector('.meter-win'),
      spinLabel: $('btn-spin').querySelector('.btn-spin-label'),
      betButtons: [...document.querySelectorAll('[data-act]')],
      stake: $('m-stake'),
      lines: $('m-lines'),
      seed: $('m-seed'),
      seedInput: $('seed-input'),
      seedHistory: $('seed-history'),
      progressives: $('m-progressives'),
      spin: $('btn-spin'),
      spinSub: $('btn-spin-sub'),
      collect: $('btn-collect'),
      collectLabel: $('btn-collect').querySelector('.btn-collect-label'),
      collectSub: $('btn-collect-sub'),
      auto: $('btn-auto'),
      mute: $('btn-mute'),
      free: $('f-free'),
      freeValue: $('f-free-value'),
      nudge: $('f-nudge'),
      nudgeValue: $('f-nudge-value'),
      hold: $('f-hold'),
      gamble: $('f-gamble'),
      gambleValue: $('f-gamble-value'),
      gambleNote: $('f-gamble-note'),
      grid: $('f-grid'),
      gridValue: $('f-grid-value'),
      gridNote: $('f-grid-note'),
      turbo: $('btn-turbo'),
      paytable: $('paytable'),
      payGrid: $('pay-grid'),
      bottom: document.querySelector('.hud-bottom'),
      features: document.querySelector('.panel-left'),
      debugBtn: $('btn-debug'),
      debugClose: $('btn-debug-close'),
      debugDrawer: $('debug-drawer'),
      debugBackdrop: $('debug-backdrop'),
    };

    this._wire();
    // The paytable is a modal most players never open, and building it walks
    // every symbol to make a row each. Left until it is first asked for.
    this.paytableBuilt = false;
    this.history = [];
  }

  _wire() {
    this.el.spin.addEventListener('click', () => this.h.onSpin());
    this.el.collect.addEventListener('click', () => this.h.onCollect());
    $('btn-max').addEventListener('click', () => this.h.onMaxBet());
    this.el.auto.addEventListener('click', () => this.h.onAuto());
    this.el.turbo.addEventListener('click', () => this.h.onTurbo());
    this.el.mute.addEventListener('click', () => this.h.onMute());
    $('btn-credit').addEventListener('click', () => this.h.onAddCredit());
    $('btn-replay').addEventListener('click', () => this.h.onReplay());
    $('btn-progressive-reset').addEventListener('click', () => this.h.onResetProgressives());

    $('btn-paytable').addEventListener('click', () => this.openPaytable());
    $('btn-close-paytable').addEventListener('click', () => { this.el.paytable.hidden = true; });
    this.el.paytable.addEventListener('click', (e) => {
      if (e.target === this.el.paytable) this.el.paytable.hidden = true;
    });

    this.el.debugBtn.addEventListener('click', () => this.setDebugOpen(true));
    this.el.debugClose.addEventListener('click', () => this.setDebugOpen(false));
    this.el.debugBackdrop.addEventListener('click', () => this.setDebugOpen(false));

    this.el.betButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        if (act === 'stake-up') this.h.onStakeStep(1);
        if (act === 'stake-down') this.h.onStakeStep(-1);
        if (act === 'lines-up') this.h.onLinesStep(1);
        if (act === 'lines-down') this.h.onLinesStep(-1);
      });
    });

    this.el.seedInput.addEventListener('change', () => {
      const parsed = parseGameNumber(this.el.seedInput.value);
      this.h.onForceSeed(parsed);
      this.el.seedInput.value = parsed === null ? '' : formatGameNumber(parsed);
    });

    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT') return;
      if (e.code === 'Space' || e.code === 'Enter') {
        e.preventDefault();
        this.h.onSpin();
      }
      if (e.code === 'KeyP') {
        if (this.el.paytable.hidden) this.openPaytable();
        else this.el.paytable.hidden = true;
      }
      if (e.code === 'Escape') {
        this.el.paytable.hidden = true;
        this.setDebugOpen(false);
      }
      // Digits reach the deck buttons, which is where nudging, holding and the
      // gamble all live - so the gamble needs no keys of its own.
      if (e.code >= 'Digit1' && e.code <= 'Digit5') this.h.onReelKey(Number(e.code.slice(-1)) - 1);
    });
  }

  openPaytable() {
    if (!this.paytableBuilt) {
      this._buildPaytable();
      this.paytableBuilt = true;
    }
    this.el.paytable.hidden = false;
  }

  _buildPaytable() {
    const frag = document.createDocumentFragment();
    for (const def of SYMBOLS) {
      const pays = PAYTABLE[def.id];
      const row = document.createElement('div');
      row.className = 'pay-row';

      const swatch = document.createElement('div');
      swatch.className = 'pay-swatch';
      const hex = `#${def.color.toString(16).padStart(6, '0')}`;
      swatch.style.background = hex;
      swatch.style.color = hex;

      const name = document.createElement('div');
      name.className = 'pay-name';
      name.textContent = def.name;

      const values = document.createElement('div');
      values.className = 'pay-values';
      if (pays) values.textContent = pays.map((p) => `×${p}`).join(' / ');
      else if (def.id === SYM.SCATTER) values.textContent = '×2 / ×10 / ×50';
      else if (def.id === SYM.BONUS) values.textContent = `${BONUS_TRIGGER}+ = FEATURE`;
      else values.textContent = '—';

      row.append(swatch, name, values);
      frag.append(row);
    }
    this.el.payGrid.append(frag);
  }

  /** Reflect machine + presentation state onto the DOM. */
  sync(machine, ui) {
    this.el.credits.textContent = money(machine.credits);
    this.el.bet.textContent = money(machine.totalStake);
    this.el.win.textContent = money(ui.displayWin ?? machine.lastWin);
    this.el.stake.textContent = money(machine.stakePerLine);
    this.el.lines.textContent = String(machine.lines);
    this.el.spinSub.textContent = machine.inFreeSpins ? 'FREE' : money(machine.totalStake);

    this.el.spin.disabled = !ui.spinEnabled;
    this.el.spin.classList.toggle('nudging', ui.mode === 'nudge');
    this.el.spin.classList.toggle('stopping', ui.mode === 'spinning');
    this.el.spinLabel.textContent = ui.spinLabel ?? 'Spin';

    // In the winner spinner this button stops the cycle rather than banking the
    // meter, so it says so and shows the prize on offer instead of the credits.
    this.el.collectLabel.textContent = ui.collectLabel ?? 'Collect';
    this.el.collectSub.textContent = ui.collectArmed ? 'NOW' : money(machine.credits);
    this.el.collect.disabled = !ui.collectEnabled;
    this.el.collect.classList.toggle('armed', !!ui.collectArmed);

    const betLocked = ui.mode !== 'idle' || machine.inFreeSpins;
    // Cached at construction: sync runs on a timer, and re-querying the DOM
    // for the same four buttons every time is pure waste.
    for (const b of this.el.betButtons) b.disabled = betLocked;

    this.el.free.hidden = machine.freeSpinsLeft <= 0;
    this.el.freeValue.textContent = String(machine.freeSpinsLeft);
    this.el.nudge.hidden = machine.nudgesLeft <= 0;
    this.el.nudgeValue.textContent = String(machine.nudgesLeft);
    this.el.hold.hidden = !machine.holdsAvailable;

    // Status only - the gamble is played on the deck buttons. The card stays up
    // either side of a call, through the turn and the beat after it, so the
    // amount on it is the one the player just watched change.
    this.el.gamble.hidden = ui.mode !== 'gamble';
    if (ui.mode === 'gamble') {
      this.el.gambleValue.textContent = money(ui.gambleStake ?? 0);
      const left = ui.gambleStepsLeft ?? 0;
      this.el.gambleNote.textContent = ui.gambleLive
        ? `Call the card on the end deck buttons — ${left} double${left === 1 ? '' : 's'} left`
        : 'Turning the card…';
    }

    // The pot and the respins left, which are the two things the plaques on the
    // reels cannot say for themselves.
    this.el.grid.hidden = !ui.gridLive;
    if (ui.gridLive) {
      this.el.gridValue.textContent = money(ui.gridPot ?? 0);
      const left = ui.gridRespinsLeft ?? 0;
      this.el.gridNote.textContent = ui.gridLocked >= 15
        ? 'Grid complete'
        : `${ui.gridLocked} of 15 — ${left} respin${left === 1 ? '' : 's'} left`;
    }

    if (ui.progressives) {
      this.el.progressives.textContent = `${money(ui.progressives.major)} / ${money(ui.progressives.grand)}`;
    }

    this.el.auto.classList.toggle('on', !!ui.autoplay);
    this.el.auto.textContent = ui.autoplay ? `Auto ${ui.autoLeft}` : 'Auto ×10';
  }

  setTurbo(on) {
    this.el.turbo.classList.toggle('on', on);
    this.el.turbo.textContent = on ? 'Turbo on' : 'Turbo';
  }

  /** Viewport space the HUD occupies at each edge, for framing the 3D view. */
  insets() {
    const bar = this.el.bottom.getBoundingClientRect();
    const features = this.el.features.getBoundingClientRect();
    const top = (features.height > 0 ? features.bottom : 0) + 12;
    return { top, bottom: bar.height + 20 };
  }

  /** Open or close the off-canvas debug drawer (game number, replay, force-seed). */
  setDebugOpen(open) {
    this.el.debugDrawer.classList.toggle('open', open);
    this.el.debugBackdrop.classList.toggle('open', open);
  }

  setSeed(gameNumber) {
    const text = formatGameNumber(gameNumber);
    this.el.seed.textContent = text;
    this.history.unshift(gameNumber);
    this.history = this.history.slice(0, 8);
    this.el.seedHistory.replaceChildren(...this.history.map((n) => {
      const b = document.createElement('button');
      b.textContent = formatGameNumber(n);
      b.title = 'Replay this game number';
      b.addEventListener('click', () => this.h.onForceSeed(n, true));
      return b;
    }));
  }

  setForcedSeed(value) {
    this.el.seedInput.value = value === null ? '' : formatGameNumber(value);
  }

  setMuted(muted) {
    this.el.mute.textContent = muted ? 'Sound off' : 'Sound on';
    this.el.mute.classList.toggle('on', !muted);
  }

  flashWin() {
    this.el.winBox.classList.remove('hot');
    void this.el.winBox.offsetWidth;
    this.el.winBox.classList.add('hot');
  }
}
