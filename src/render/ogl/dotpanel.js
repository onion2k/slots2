/**
 * A panel of LEDs, and everything that is true of one whichever display it is.
 *
 * It is a particle system: one point per dot, drawn with a circular point sprite
 * and additive blending so lit dots feed the bloom pass. Dots ease towards their
 * target colour, which gives the phosphor smear a real LED matrix has.
 *
 * What a panel *says* is left to whoever extends it. The marquee is a queue of
 * messages that interrupt each other; the top box is a fixed layout redrawn from
 * state every frame. Neither has anything to do with lighting a dot, so all of
 * that lives here and each subclass fills in `draw`.
 */

import { Transform, Mesh, Geometry, Program } from 'ogl';
import { PALETTE } from '../palette.js';
import * as BIG from '../font5x7.js';
import * as SMALL from '../font4x5.js';
import { box } from './geometry.js';
import { materialMesh } from './material.js';

export { PALETTE, BIG, SMALL };

// Point sprites have no mipmapping: as a dot's true projected size shrinks
// with distance, its circular cutout (drawn via `discard`, not primitive
// coverage) shrinks with it, and the dot lattice starts to alias against the
// screen's pixel grid - a Moire crosshatch right across the marquee. Flooring
// gl_PointSize stops it ever getting that small; vFade dims the oversized dot
// back down by its area ratio so the marquee doesn't flare bright as it recedes.
const VERT = /* glsl */ `
  attribute vec3 position;
  attribute vec3 aColor;
  uniform mat4 modelViewMatrix;
  uniform mat4 projectionMatrix;
  uniform float uSize;
  uniform float uScale;
  uniform float uMinPx;
  varying vec3 vColor;
  varying float vFade;
  void main() {
    vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float trueSize = uSize * (uScale / -mv.z);
    float size = max(trueSize, uMinPx);
    float shrink = clamp(trueSize / uMinPx, 0.0, 1.0);
    vFade = shrink * shrink;
    gl_PointSize = size;
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vColor;
  varying float vFade;
  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv);
    if (d > 0.5) discard;
    float edge = smoothstep(0.5, 0.16, d);
    float core = smoothstep(0.32, 0.0, d);
    vec3 c = vColor * (0.5 + core * 1.1);
    gl_FragColor = vec4(c * edge * vFade, edge * vFade);
  }
`;

export const OFF = [0.055, 0.012, 0.006];

/** Blank rows between stacked lines, so the two do not read as one block. */
const STACK_GAP = 2;

export class DotPanel {
  /** `dotSize` is a dot diameter in world units, not pixels. */
  constructor(gl, panelMaterial, { width = 96, height = 16, spacing = 0.075, dotSize = spacing * 0.82 } = {}) {
    this.gl = gl;
    this.width = width;
    this.height = height;
    this.spacing = spacing;
    this.count = width * height;

    const positions = new Float32Array(this.count * 3);
    this.colors = new Float32Array(this.count * 3);
    this.target = new Float32Array(this.count * 3);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        positions[i] = (x - (width - 1) / 2) * spacing;
        positions[i + 1] = ((height - 1) / 2 - y) * spacing;
        positions[i + 2] = 0;
      }
    }

    const geometry = new Geometry(gl, {
      position: { size: 3, data: positions },
      aColor: { size: 3, data: this.colors },
    });

    this.program = new Program(gl, {
      vertex: VERT,
      fragment: FRAG,
      // Floor in physical pixels, so it holds regardless of devicePixelRatio.
      uniforms: { uSize: { value: dotSize }, uScale: { value: 400 }, uMinPx: { value: 3.5 } },
      transparent: true,
      depthWrite: false,
      cullFace: false,
    });
    this.program.setBlendFunc(gl.SRC_ALPHA, gl.ONE);

    this.points = new Mesh(gl, { geometry, program: this.program, mode: gl.POINTS });
    this.points.frustumCulled = false;

    this.group = new Transform();
    const panelW = width * spacing + 0.34;
    const panelH = height * spacing + 0.3;
    const panel = materialMesh(gl, new Geometry(gl, box(panelW, panelH, 0.16)), panelMaterial);
    panel.position.z = -0.12;
    panel.setParent(this.group);
    this.points.setParent(this.group);

    this.time = 0;
    this.sparkles = [];
    this.borderMode = 'idle';
    this.borderSpeed = 6;
  }

  /**
   * Point sprites are sized as `uSize * uScale / -viewZ`. For that to equal the
   * true projected size, uScale has to account for the vertical FOV as well as
   * the drawing buffer height.
   */
  resize(renderer, camera) {
    const h = renderer.gl.drawingBufferHeight;
    const halfFov = (camera.fov * Math.PI) / 360;
    this.program.uniforms.uScale.value = (h * 0.5) / Math.tan(halfFov);
  }

  // ---- drawing primitives -------------------------------------------------

  fill(color) {
    for (let i = 0; i < this.count; i++) {
      this.target[i * 3] = color[0];
      this.target[i * 3 + 1] = color[1];
      this.target[i * 3 + 2] = color[2];
    }
  }

  setDot(x, y, color, intensity = 1) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 3;
    this.target[i] = color[0] * intensity;
    this.target[i + 1] = color[1] * intensity;
    this.target[i + 2] = color[2] * intensity;
  }

  /** Draw text with its top-left at (x, y) in dot coordinates. */
  drawText(text, x, y, color, intensity = 1, columnTint = null, font = BIG) {
    let cursor = x;
    for (const ch of text) {
      const cols = font.glyph(ch);
      for (let cx = 0; cx < font.GLYPH_WIDTH; cx++) {
        const bits = cols[cx];
        if (bits) {
          const px = cursor + cx;
          const tint = columnTint ? columnTint(px) : color;
          for (let cy = 0; cy < font.GLYPH_HEIGHT; cy++) {
            if (bits & (1 << cy)) this.setDot(px, y + cy, tint, intensity);
          }
        }
      }
      cursor += font.GLYPH_WIDTH + font.GLYPH_SPACING;
    }
    return cursor - font.GLYPH_SPACING;
  }

  drawCentered(text, y, color, intensity = 1, columnTint = null, font = BIG) {
    const w = font.textWidth(text);
    return this.drawText(text, Math.round((this.width - w) / 2), y, color, intensity, columnTint, font);
  }

  /**
   * Lines of small text, centred as a block. For anything past the 16 characters
   * the 5x7 face fits across the panel and too important to scroll past - a win
   * line wants reading at a glance, not waiting for.
   */
  drawStacked(lines, color, intensity = 1) {
    const step = SMALL.GLYPH_HEIGHT + STACK_GAP;
    const block = lines.length * step - STACK_GAP;
    let y = Math.round((this.height - block) / 2);
    for (const line of lines) {
      this.drawCentered(line, y, color, intensity, null, SMALL);
      y += step;
    }
  }

  /** Scatter bright dots that decay - used to punctuate a win. */
  burst(count = 60, color = PALETTE.gold) {
    for (let i = 0; i < count; i++) {
      this.sparkles.push({
        x: Math.floor(Math.random() * this.width),
        y: Math.floor(Math.random() * this.height),
        life: 0.25 + Math.random() * 0.7,
        age: 0,
        color,
      });
    }
  }

  // ---- per-frame ----------------------------------------------------------

  /**
   * Wipe, let the subclass have the panel, then run the furniture over the top
   * of whatever it drew. `draw` is the only thing a display has to implement.
   */
  update(dt) {
    this.time += dt;
    this.fill(OFF);
    this.draw(dt);
    this._renderBorder();
    this._renderSparkles(dt);
    this._commit(dt);
  }

  /** @abstract */
  draw() {}

  _renderBorder() {
    const rows = [0, this.height - 1];
    const mode = this.borderMode;
    if (mode === 'none') return;

    for (const y of rows) {
      for (let x = 0; x < this.width; x++) {
        let lit = false;
        let color = PALETTE.red;
        let intensity = 1;

        if (mode === 'idle') {
          lit = (x + Math.floor(this.time * 5)) % 8 < 2;
          color = PALETTE.red;
          intensity = 0.9;
        } else if (mode === 'chase') {
          lit = (x + Math.floor(this.time * this.borderSpeed * 2)) % 6 < 2;
          color = PALETTE.amber;
          intensity = 1.2;
        } else if (mode === 'alarm') {
          // The whole border beats as one. Running the halves on opposite phases
          // read as the panel tearing down the middle rather than as an alarm.
          lit = Math.floor(this.time * 7) % 2 === 0;
          color = PALETTE.red;
          intensity = 1.6;
        } else if (mode === 'party') {
          lit = true;
          const h = x * 0.35 + this.time * 6;
          color = [0.5 + 0.5 * Math.sin(h), 0.5 + 0.5 * Math.sin(h + 2.094), 0.5 + 0.5 * Math.sin(h + 4.188)];
          intensity = 1.5;
        }
        if (lit) this.setDot(x, y, color, intensity);
      }
    }
  }

  _renderSparkles(dt) {
    for (let i = this.sparkles.length - 1; i >= 0; i--) {
      const s = this.sparkles[i];
      s.age += dt;
      if (s.age >= s.life) {
        this.sparkles.splice(i, 1);
        continue;
      }
      const k = 1 - s.age / s.life;
      this.setDot(s.x, s.y, s.color, 0.6 + k * 2.2);
    }
  }

  _commit(dt) {
    // Exponential approach gives lit dots a fast attack and a slower decay.
    const k = 1 - Math.exp(-dt * 22);
    const colors = this.colors;
    const target = this.target;
    for (let i = 0; i < colors.length; i++) {
      colors[i] += (target[i] - colors[i]) * k;
    }
    this.points.geometry.attributes.aColor.needsUpdate = true;
  }
}
