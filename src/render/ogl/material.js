/**
 * Materials that share one shader program.
 *
 * Every lit surface in the game uses the same `standardVertex` /
 * `standardFragment` pair and differs only in six uniform values. Giving each
 * one its own `Program` meant 42 compile-and-link round trips at boot: OGL's
 * `Program.setShaders` calls `getShaderInfoLog` and `getProgramParameter`
 * synchronously, so each one blocks until the driver has finished, then walks
 * every active uniform with a `getUniformLocation` round trip. That measured
 * ~2 ms each - about half of the whole scene build.
 *
 * Instead a program is created per *GL state* combination (blending, face
 * culling, depth writes), which is four or five for the whole scene, and the
 * per-material uniforms are bound onto it just before each draw. OGL calls
 * `beforeRenderCallbacks` immediately before `program.use()`, and `use()`
 * re-reads `program.uniforms` on every draw, so swapping the six uniform
 * objects there is all that is needed.
 *
 * Sorting is unaffected: `sortTransparent` ignores program id entirely, and
 * `sortOpaque` falls through to depth, which for opaque geometry is a better
 * order anyway.
 */

import { Mesh, Program, Geometry } from 'ogl';
import { standardVertex, standardFragment, materialUniforms } from './lighting.js';

/**
 * A material is the six per-surface uniforms plus the shared program that knows
 * how to draw them. `uniforms` is mutable - the stage animates emissive values
 * on neon parts, button caps and win frames through it every frame.
 */
class Material {
  constructor(program, uniforms) {
    this.program = program;
    this.uniforms = uniforms;
    // Scratch space for callers that need to remember a starting value, e.g.
    // the stage's neon breathing.
    this.userData = undefined;
  }
}

/** Bind a mesh's material onto the shared program. Runs once per draw. */
function bindMaterial({ mesh }) {
  Object.assign(mesh.program.uniforms, mesh.material.uniforms);
}

/**
 * A mesh drawn with `material`. Use this instead of `new Mesh` for anything lit
 * by the standard shader - a plain Mesh would render with whichever material
 * happened to be bound last.
 */
export function materialMesh(gl, geometry, material, options = {}) {
  const mesh = new Mesh(gl, { geometry, program: material.program, ...options });
  mesh.material = material;
  mesh.onBeforeRender(bindMaterial);
  return mesh;
}

/**
 * Memoises geometries by key, so a part repeated at the same size is tessellated
 * once and shared rather than rebuilt per instance. The cabinet is assembled from
 * a lot of small repeated pieces - five deck buttons, four reel dividers, two
 * side wings - and each was building its own copy of an identical mesh.
 *
 * Keys are explicit rather than derived from the builder: minifiers rename
 * functions, so anything keyed off `make.name` would quietly collapse different
 * shapes into one. Any dimension that varies has to appear in the key.
 */
export function createGeometryCache(gl) {
  const cache = new Map();
  return (key, make) => {
    if (!cache.has(key)) cache.set(key, new Geometry(gl, make()));
    return cache.get(key);
  };
}

/** Swap a mesh's material, following the program across if the state differs. */
export function setMaterial(mesh, material) {
  mesh.material = material;
  mesh.program = material.program;
}

export function createMaterialCache(gl, lightUniforms) {
  // One program per GL state combination. The scene uses four: opaque culled,
  // opaque double-sided (the shroud's inward-facing planes), transparent culled
  // (button caps) and transparent depth-write-off (win frames).
  const programs = new Map();
  const materials = new Map();

  function programFor(transparent, cullFace, depthWrite) {
    const key = `${transparent}|${cullFace}|${depthWrite}`;
    if (!programs.has(key)) {
      programs.set(key, new Program(gl, {
        vertex: standardVertex,
        fragment: standardFragment,
        // The light block is shared by reference so one update per frame reaches
        // every material; the per-material half is overwritten before each draw.
        uniforms: { ...lightUniforms, ...materialUniforms({}) },
        transparent,
        cullFace,
        depthWrite,
      }));
    }
    return programs.get(key);
  }

  /**
   * @param {object} spec - colour, emissive, emissiveIntensity, metalness,
   *   roughness, opacity.
   * @param {object} [state] - GL state overrides. `cullFace: false` makes a
   *   surface double-sided; `depthWrite: false` stops it occluding what is
   *   behind it.
   * @param {boolean} [shared=true] - false gives a material that is never
   *   returned to another caller, for surfaces the stage animates individually.
   */
  function material(spec, state = {}, shared = true) {
    const transparent = state.transparent ?? spec.opacity < 1;
    // Transparent surfaces default to double-sided, matching how the original
    // per-material programs were configured.
    const cullFace = state.cullFace ?? (transparent ? false : gl.BACK);
    const depthWrite = state.depthWrite ?? true;
    const program = programFor(transparent, cullFace, depthWrite);

    if (!shared) return new Material(program, materialUniforms(spec));

    const key = `${JSON.stringify(spec)}|${transparent}|${cullFace}|${depthWrite}`;
    if (!materials.has(key)) materials.set(key, new Material(program, materialUniforms(spec)));
    return materials.get(key);
  }

  /** A material guaranteed not to be shared, so animating it affects one surface. */
  material.unique = (spec, state) => material(spec, state, false);
  material.programCount = () => programs.size;

  return material;
}
