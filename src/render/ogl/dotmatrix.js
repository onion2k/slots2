/**
 * The marquee dot matrix display: the machine's voice.
 *
 * A queue of messages that interrupt each other by priority, over the LED panel
 * in `dotpanel.js`. Everything about lighting a dot lives there; everything here
 * is about what to say and when to stop saying it.
 */

import { DotPanel, PALETTE, BIG } from './dotpanel.js';

// Re-exported so existing importers of the matrix keep working.
export { PALETTE };

export class DotMatrix extends DotPanel {
  constructor(gl, panelMaterial, options) {
    super(gl, panelMaterial, options);

    this.queue = [];
    this.current = null;
    this.idleMessages = [];
    this.idleIndex = 0;
    this.idleEnabled = true;
  }

  // ---- message scheduling -------------------------------------------------

  /**
   * @param {string} text
   * @param {object} opts mode: static|scroll|flash|rainbow, color, hold (s),
   *   priority (higher interrupts), border: idle|chase|alarm|party
   */
  show(text, opts = {}) {
    const msg = {
      text: text.toUpperCase(),
      mode: opts.mode ?? 'static',
      color: opts.color ?? PALETTE.amber,
      hold: opts.hold ?? 2.2,
      priority: opts.priority ?? 0,
      border: opts.border ?? 'chase',
      speed: opts.speed ?? 30,
      t: 0,
    };
    if (this.current && msg.priority < this.current.priority) {
      this.queue.push(msg);
    } else {
      if (this.current && this.current.priority >= 2) this.queue.unshift(this.current);
      this.current = msg;
    }
    return msg;
  }

  showSequence(list) {
    list.forEach((item, i) => {
      if (i === 0) this.show(item.text, item);
      else this.queue.push({
        text: item.text.toUpperCase(),
        mode: item.mode ?? 'static',
        color: item.color ?? PALETTE.amber,
        hold: item.hold ?? 2.2,
        priority: item.priority ?? 0,
        border: item.border ?? 'chase',
        speed: item.speed ?? 30,
        t: 0,
      });
    });
  }

  setIdleMessages(list) {
    this.idleMessages = list;
    this.idleIndex = 0;
  }

  /**
   * Whether the panel may fall back to the idle loop when it runs out of things
   * to say. Off mid-round: those messages talk about starting a spin, and one of
   * them surfacing over turning drums reads as a machine that has lost its place.
   */
  setIdleEnabled(on) {
    this.idleEnabled = on;
  }

  clearQueue() {
    this.queue.length = 0;
    this.current = null;
  }

  // ---- per-frame ----------------------------------------------------------

  draw(dt) {
    if (!this.current) {
      if (this.queue.length) {
        this.current = this.queue.shift();
      } else if (this.idleEnabled && this.idleMessages.length) {
        const next = this.idleMessages[this.idleIndex % this.idleMessages.length];
        this.idleIndex++;
        this.current = { ...next, text: next.text.toUpperCase(), t: 0, priority: -1 };
      }
    }

    const msg = this.current;
    if (msg) {
      msg.t += dt;
      const done = this._renderMessage(msg);
      if (done) this.current = null;
      this.borderMode = msg.border ?? 'chase';
    } else {
      this.borderMode = 'idle';
    }
  }

  _renderMessage(msg) {
    const textY = Math.floor((this.height - BIG.GLYPH_HEIGHT) / 2);

    // Split on newlines and set it small enough to fit across the panel.
    if (msg.mode === 'stack') {
      this.drawStacked(msg.text.split('\n'), msg.color, 1.3);
      return msg.t >= msg.hold;
    }

    if (msg.mode === 'scroll') {
      const w = BIG.textWidth(msg.text);
      const travel = this.width + w;
      const x = Math.round(this.width - msg.t * msg.speed);
      this.drawText(msg.text, x, textY, msg.color);
      return msg.t * msg.speed >= travel;
    }

    if (msg.mode === 'flash') {
      const on = Math.floor(msg.t * 5) % 2 === 0;
      if (on) this.drawCentered(msg.text, textY, msg.color, 1.6);
      return msg.t >= msg.hold;
    }

    if (msg.mode === 'rainbow') {
      const tint = (x) => {
        const h = (x / this.width) * 2 + this.time * 0.9;
        return [
          0.55 + 0.45 * Math.sin(h),
          0.55 + 0.45 * Math.sin(h + 2.094),
          0.55 + 0.45 * Math.sin(h + 4.188),
        ];
      };
      this.drawCentered(msg.text, textY, msg.color, 1.5, tint);
      return msg.t >= msg.hold;
    }

    this.drawCentered(msg.text, textY, msg.color, 1.2);
    return msg.t >= msg.hold;
  }
}
