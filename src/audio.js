/**
 * Synthesised sound. No assets - everything is generated with oscillators so
 * the whole game stays a single JS bundle.
 */

export class Audio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
  }

  /** Must be called from a user gesture before anything will play. */
  resume() {
    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.28;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master) this.master.gain.value = muted ? 0 : 0.28;
  }

  _tone({ freq = 440, type = 'sine', duration = 0.12, gain = 0.5, sweep = null, delay = 0 }) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (sweep) osc.frequency.exponentialRampToValueAtTime(Math.max(20, sweep), t0 + duration);
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(env).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  _noise({ duration = 0.08, gain = 0.3, delay = 0, bandpass = 1800 }) {
    if (!this.ctx || this.muted) return;
    const t0 = this.ctx.currentTime + delay;
    const frames = Math.floor(this.ctx.sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, frames, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / frames);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = bandpass;
    const env = this.ctx.createGain();
    env.gain.value = gain;
    src.connect(filter).connect(env).connect(this.master);
    src.start(t0);
  }

  click() {
    this._tone({ freq: 900, type: 'square', duration: 0.04, gain: 0.18 });
  }

  reelStart() {
    this._tone({ freq: 90, type: 'sawtooth', duration: 0.35, gain: 0.16, sweep: 320 });
  }

  reelStop(index) {
    this._noise({ duration: 0.07, gain: 0.35, bandpass: 1200 + index * 260 });
    this._tone({ freq: 160 + index * 22, type: 'triangle', duration: 0.1, gain: 0.3, sweep: 70 });
  }

  tick() {
    this._tone({ freq: 1400, type: 'square', duration: 0.025, gain: 0.1 });
  }

  nudge() {
    this._tone({ freq: 300, type: 'square', duration: 0.14, gain: 0.25, sweep: 620 });
  }

  win(step = 0) {
    const scale = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    this._tone({ freq: scale[Math.min(step, scale.length - 1)], type: 'triangle', duration: 0.22, gain: 0.32 });
  }

  bigWin() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98];
    notes.forEach((f, i) => this._tone({ freq: f, type: 'square', duration: 0.3, gain: 0.22, delay: i * 0.09 }));
  }

  feature() {
    [220, 277, 330, 440, 554, 659, 880].forEach((f, i) => {
      this._tone({ freq: f, type: 'sawtooth', duration: 0.28, gain: 0.18, delay: i * 0.07 });
    });
  }

  lose() {
    this._tone({ freq: 220, type: 'sine', duration: 0.2, gain: 0.12, sweep: 140 });
  }

  /**
   * The two-bonus tease: a long climbing tone under the slow-motion reels that
   * never resolves, so the reel landing is what answers it.
   */
  anticipate(duration = 2.6) {
    this._tone({ freq: 180, type: 'sawtooth', duration, gain: 0.12, sweep: 900 });
    this._tone({ freq: 184, type: 'sine', duration, gain: 0.1, sweep: 912 });
  }
}
