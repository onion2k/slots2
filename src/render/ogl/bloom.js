/**
 * Mip-chain bloom plus the composite pass, standing in for EffectComposer +
 * UnrealBloomPass + OutputPass.
 *
 * Same shape as UnrealBloomPass: threshold into a half-resolution buffer, blur
 * down a chain of progressively smaller targets, then add back up the chain and
 * composite over the scene. The composite pass also does the ACES tone map and
 * sRGB transfer that OutputPass handles today, so the scene itself renders in
 * linear HDR.
 */

import { Program, Mesh, Geometry, RenderTarget } from 'ogl';

const LEVELS = 5;

const fullscreenVertex = /* glsl */ `
  attribute vec2 position;
  varying vec2 vUv;
  void main() {
    vUv = position * 0.5 + 0.5;
    gl_Position = vec4(position, 0.0, 1.0);
  }
`;

const thresholdFragment = /* glsl */ `
  precision highp float;
  uniform sampler2D tScene;
  uniform float uThreshold;
  uniform float uKnee;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tScene, vUv).rgb;
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    // Soft knee, as UnrealBloomPass uses, so the cut-off is not a hard edge.
    float contribution = smoothstep(uThreshold, uThreshold + uKnee, luma);
    gl_FragColor = vec4(c * contribution, 1.0);
  }
`;

/** Separable 9-tap Gaussian; run once horizontally, once vertically per level. */
const blurFragment = /* glsl */ `
  precision highp float;
  uniform sampler2D tMap;
  uniform vec2 uDirection;
  varying vec2 vUv;
  void main() {
    float weights[5];
    weights[0] = 0.227027; weights[1] = 0.194594; weights[2] = 0.121621;
    weights[3] = 0.054054; weights[4] = 0.016216;
    vec3 sum = texture2D(tMap, vUv).rgb * weights[0];
    for (int i = 1; i < 5; i++) {
      vec2 offset = uDirection * float(i);
      sum += texture2D(tMap, vUv + offset).rgb * weights[i];
      sum += texture2D(tMap, vUv - offset).rgb * weights[i];
    }
    gl_FragColor = vec4(sum, 1.0);
  }
`;

const upsampleFragment = /* glsl */ `
  precision highp float;
  uniform sampler2D tMap;
  uniform sampler2D tPrev;
  uniform float uRadius;
  varying vec2 vUv;
  void main() {
    vec3 base = texture2D(tMap, vUv).rgb;
    vec3 prev = texture2D(tPrev, vUv).rgb;
    gl_FragColor = vec4(mix(base, base + prev, uRadius), 1.0);
  }
`;

const compositeFragment = /* glsl */ `
  precision highp float;
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform float uStrength;
  uniform float uExposure;
  varying vec2 vUv;

  // three's ACESFilmicToneMapping, matrices and all.
  vec3 RRTAndODTFit(vec3 v) {
    vec3 a = v * (v + 0.0245786) - 0.000090537;
    vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
  }

  vec3 acesFilmic(vec3 color) {
    const mat3 ACESInputMat = mat3(
      0.59719, 0.07600, 0.02840,
      0.35458, 0.90834, 0.13383,
      0.04823, 0.01566, 0.83777
    );
    const mat3 ACESOutputMat = mat3(
       1.60475, -0.10208, -0.00327,
      -0.53108,  1.10813, -0.07276,
      -0.07367, -0.00605,  1.07602
    );
    color *= uExposure / 0.6;
    color = ACESInputMat * color;
    color = RRTAndODTFit(color);
    color = ACESOutputMat * color;
    return clamp(color, 0.0, 1.0);
  }

  vec3 linearToSRGB(vec3 c) {
    return mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, step(c, vec3(0.0031308)));
  }

  void main() {
    vec3 scene = texture2D(tScene, vUv).rgb;
    vec3 bloom = texture2D(tBloom, vUv).rgb;
    gl_FragColor = vec4(linearToSRGB(acesFilmic(scene + bloom * uStrength)), 1.0);
  }
`;

function fullscreenGeometry(gl) {
  return new Geometry(gl, {
    position: { size: 2, data: new Float32Array([-1, -1, 3, -1, -1, 3]) },
  });
}

export class Bloom {
  constructor(gl, { strength = 0.3, radius = 0.18, threshold = 1.4, exposure = 0.82 } = {}) {
    this.gl = gl;
    this.strength = strength;
    this.radius = radius;

    // Half-float targets so the scene keeps HDR values for the threshold to
    // work against, the same reason EffectComposer defaults to HalfFloatType.
    gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('OES_texture_float_linear');
    this.targetOptions = {
      type: gl.HALF_FLOAT,
      format: gl.RGBA,
      internalFormat: gl.RGBA16F,
      depth: false,
    };

    const geometry = fullscreenGeometry(gl);
    const quad = (fragment, uniforms) =>
      new Mesh(gl, { geometry, program: new Program(gl, { vertex: fullscreenVertex, fragment, uniforms, depthTest: false, depthWrite: false }) });

    this.thresholdQuad = quad(thresholdFragment, {
      tScene: { value: null }, uThreshold: { value: threshold }, uKnee: { value: 0.6 },
    });
    this.blurQuad = quad(blurFragment, { tMap: { value: null }, uDirection: { value: [0, 0] } });
    this.upsampleQuad = quad(upsampleFragment, {
      tMap: { value: null }, tPrev: { value: null }, uRadius: { value: radius },
    });
    this.compositeQuad = quad(compositeFragment, {
      tScene: { value: null }, tBloom: { value: null },
      uStrength: { value: strength }, uExposure: { value: exposure },
    });

    this.levels = [];
    this.scene = null;
  }

  /**
   * Allocates the target chain on the first call and resizes it in place after
   * that. Reallocating instead leaked the whole chain: OGL's Texture has no
   * dispose method, so the old `scene.texture.dispose?.()` was a silent no-op
   * and every resize stranded 11 targets - tens of megabytes each at dpr 2.
   */
  resize(width, height) {
    const gl = this.gl;
    if (this.width === width && this.height === height) return;
    this.width = width;
    this.height = height;

    if (!this.scene) {
      this.scene = new RenderTarget(gl, { width, height, ...this.targetOptions, depth: true });
      let w = Math.max(1, width >> 1);
      let h = Math.max(1, height >> 1);
      for (let i = 0; i < LEVELS; i++) {
        this.levels.push({
          width: w,
          height: h,
          a: new RenderTarget(gl, { width: w, height: h, ...this.targetOptions }),
          b: new RenderTarget(gl, { width: w, height: h, ...this.targetOptions }),
        });
        w = Math.max(1, w >> 1);
        h = Math.max(1, h >> 1);
      }
      return;
    }

    this.scene.setSize(width, height);
    let w = Math.max(1, width >> 1);
    let h = Math.max(1, height >> 1);
    for (const level of this.levels) {
      level.width = w;
      level.height = h;
      level.a.setSize(w, h);
      level.b.setSize(w, h);
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
    }
  }

  /** Renders the already-populated scene target through bloom to the screen. */
  render(renderer) {
    const draw = (mesh, target) => renderer.render({ scene: mesh, target, clear: true });

    // Threshold the scene into the first (half-res) level.
    this.thresholdQuad.program.uniforms.tScene.value = this.scene.texture;
    draw(this.thresholdQuad, this.levels[0].a);
    this.blurLevel(renderer, this.levels[0]);

    // Downsample: each level blurs the one above it.
    for (let i = 1; i < this.levels.length; i++) {
      this.blurQuad.program.uniforms.tMap.value = this.levels[i - 1].a.texture;
      this.blurQuad.program.uniforms.uDirection.value = [1 / this.levels[i - 1].width, 0];
      draw(this.blurQuad, this.levels[i].a);
      this.blurLevel(renderer, this.levels[i]);
    }

    // Upsample back up, accumulating.
    for (let i = this.levels.length - 2; i >= 0; i--) {
      this.upsampleQuad.program.uniforms.tMap.value = this.levels[i].a.texture;
      this.upsampleQuad.program.uniforms.tPrev.value = this.levels[i + 1].a.texture;
      draw(this.upsampleQuad, this.levels[i].b);
      const swap = this.levels[i].a;
      this.levels[i].a = this.levels[i].b;
      this.levels[i].b = swap;
    }

    this.compositeQuad.program.uniforms.tScene.value = this.scene.texture;
    this.compositeQuad.program.uniforms.tBloom.value = this.levels[0].a.texture;
    this.compositeQuad.program.uniforms.uStrength.value = this.strength;
    renderer.render({ scene: this.compositeQuad, clear: true });
  }

  blurLevel(renderer, level) {
    const draw = (mesh, target) => renderer.render({ scene: mesh, target, clear: true });
    this.blurQuad.program.uniforms.tMap.value = level.a.texture;
    this.blurQuad.program.uniforms.uDirection.value = [1 / level.width, 0];
    draw(this.blurQuad, level.b);
    this.blurQuad.program.uniforms.tMap.value = level.b.texture;
    this.blurQuad.program.uniforms.uDirection.value = [0, 1 / level.height];
    draw(this.blurQuad, level.a);
  }
}
