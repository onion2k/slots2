/**
 * One reel: a large 3D drum with every symbol of its strip modelled around the
 * circumference. Rotation about X is the single source of truth - the strip
 * index showing in the centre row is always `rotation.x / STEP`.
 */

import * as THREE from 'three';
import { REEL_STRIPS } from '../game/symbols.js';
import { createSymbolMesh } from './symbols3d.js';

export const CELL_HEIGHT = 0.84;
export const REEL_WIDTH = 1.12;

const TWO_PI = Math.PI * 2;

// Every reel shares these: 160 tiles once cost 160 materials and 160 geometries
// for what is the same dark quad repeated.
let sharedMaterials = null;
function drumMaterials() {
  if (!sharedMaterials) {
    sharedMaterials = {
      body: new THREE.MeshStandardMaterial({ color: 0x14141c, metalness: 0.55, roughness: 0.55 }),
      rim: new THREE.MeshStandardMaterial({
        color: 0xb9c4d6, emissive: 0x0a2740, emissiveIntensity: 0.5, metalness: 0.9, roughness: 0.42,
      }),
      spoke: new THREE.MeshStandardMaterial({ color: 0x2a3040, metalness: 0.8, roughness: 0.4 }),
      tile: new THREE.MeshStandardMaterial({ color: 0x0b0b13, metalness: 0.3, roughness: 0.75 }),
    };
  }
  return sharedMaterials;
}

let sharedSpoke = null;
function sharedSpokeGeometry() {
  if (!sharedSpoke) sharedSpoke = new THREE.BoxGeometry(REEL_WIDTH * 0.9, 0.05, 0.05);
  return sharedSpoke;
}

let sharedTile = null;
function sharedTileGeometry() {
  if (!sharedTile) sharedTile = new THREE.PlaneGeometry(REEL_WIDTH * 0.9, CELL_HEIGHT * 0.94);
  return sharedTile;
}

/** Ease with a small backswing so the drum settles like a real one. */
function easeSettle(t) {
  const c = 1.70158 * 0.6;
  return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
}

function easeInOut(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

export class Reel {
  constructor(index) {
    this.index = index;
    this.strip = REEL_STRIPS[index];
    this.length = this.strip.length;
    this.step = TWO_PI / this.length;
    this.radius = (this.length * CELL_HEIGHT) / TWO_PI;
    // Three rows span +/-1.5 cells; the margin covers the bevelled window edge.
    this.visibleArc = this.step * 3.5;

    this.group = new THREE.Group();
    this.drum = new THREE.Group();
    this.group.add(this.drum);
    this.angle = 0;
    this.drum.rotation.x = 0;

    this._buildDrumBody();
    this._buildSymbols();

    this.spinning = false;
    this.stop = 0;
    this._anim = null;
  }

  _buildDrumBody() {
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(this.radius - 0.02, this.radius - 0.02, REEL_WIDTH * 0.86, 48, 1, false),
      drumMaterials().body,
    );
    body.rotation.z = Math.PI / 2;
    this.drum.add(body);

    for (const sign of [-1, 1]) {
      const rim = new THREE.Mesh(new THREE.TorusGeometry(this.radius + 0.01, 0.035, 8, 56), drumMaterials().rim);
      rim.position.x = sign * REEL_WIDTH * 0.44;
      rim.rotation.y = Math.PI / 2;
      this.drum.add(rim);
    }

    // Spokes make the drum read as a wheel when it is spinning fast.
    const spokeGeo = sharedSpokeGeometry();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TWO_PI;
      const spoke = new THREE.Mesh(spokeGeo, drumMaterials().spoke);
      spoke.position.set(0, Math.sin(a) * (this.radius - 0.05), Math.cos(a) * (this.radius - 0.05));
      spoke.rotation.x = -a;
      this.drum.add(spoke);
    }
  }

  /**
   * One group per strip position holding the symbol and its backing tile, so a
   * single `.visible` flag culls the whole cell. Only a handful of the 32 cells
   * face the camera at any moment; the rest sit behind the opaque drum body and
   * would otherwise still be submitted every frame.
   */
  _buildSymbols() {
    this.symbolMeshes = [];
    this.cells = [];
    const mountRadius = this.radius + 0.16;
    const tileGeo = sharedTileGeometry();

    for (let i = 0; i < this.length; i++) {
      const a = i * this.step;
      const cell = new THREE.Group();

      const mesh = createSymbolMesh(this.strip[i]);
      mesh.position.set(0, Math.sin(a) * mountRadius, Math.cos(a) * mountRadius);
      mesh.rotation.x = -a;
      mesh.userData.stripIndex = i;
      cell.add(mesh);
      this.symbolMeshes.push(mesh);

      // A dark backing tile behind each symbol so the drum reads as segmented.
      const tile = new THREE.Mesh(tileGeo, drumMaterials().tile);
      tile.position.set(0, Math.sin(a) * (this.radius + 0.005), Math.cos(a) * (this.radius + 0.005));
      tile.rotation.x = -a;
      cell.add(tile);

      this.drum.add(cell);
      this.cells.push(cell);
    }
    this._cullCells();
  }

  /** Show only the cells within the front arc; hide the rest of the drum. */
  _cullCells() {
    for (let i = 0; i < this.length; i++) {
      let offset = (i * this.step - this.angle) % TWO_PI;
      if (offset > Math.PI) offset -= TWO_PI;
      else if (offset < -Math.PI) offset += TWO_PI;
      this.cells[i].visible = Math.abs(offset) <= this.visibleArc;
    }
  }

  /** Strip index visible at a row (0 = top, 1 = centre, 2 = bottom). */
  indexAtRow(row) {
    return this.stop + (1 - row);
  }

  /** The mesh currently occupying a row, for win highlighting. */
  meshAtRow(row) {
    const i = ((this.indexAtRow(row) % this.length) + this.length) % this.length;
    return this.symbolMeshes[i];
  }

  /**
   * Spin up and land on `targetStop`. All times are in seconds. `delay`
   * staggers the reels; `duration` covers first movement to standstill.
   */
  spinTo(targetStop, { delay = 0, duration = 2.0, extraTurns = 4 } = {}) {
    const from = this.angle;
    const normTarget = ((targetStop % this.length) + this.length) % this.length;
    let to = normTarget * this.step;
    // Always travel forwards, and always at least `extraTurns` whole turns.
    while (to <= from + extraTurns * TWO_PI) to += TWO_PI;

    this.spinning = true;
    this.stop = targetStop;
    this._anim = {
      kind: 'spin', from, to, delay, duration, elapsed: 0,
      rampIn: Math.min(0.42, duration * 0.25),
      settle: Math.min(0.9, duration * 0.42),
    };
  }

  /** Move one symbol down - the nudge. */
  nudge(duration = 0.34) {
    const from = this.angle;
    const to = from + this.step;
    this.stop += 1;
    this.spinning = true;
    this._anim = { kind: 'nudge', from, to, delay: 0, duration, elapsed: 0 };
  }

  /** Snap instantly, used when setting up the initial board. */
  setStop(stop) {
    this.stop = stop;
    this.angle = ((stop % this.length) + this.length) % this.length * this.step;
    this.drum.rotation.x = this.angle;
    this._cullCells();
    this.spinning = false;
    this._anim = null;
  }

  get isIdle() {
    return !this.spinning;
  }

  update(dt) {
    const anim = this._anim;
    if (!anim) return;

    anim.elapsed += dt;
    const t = anim.elapsed - anim.delay;
    if (t < 0) return;

    if (anim.kind === 'nudge') {
      const p = Math.min(1, t / anim.duration);
      this.angle = anim.from + (anim.to - anim.from) * easeSettle(p);
      this.drum.rotation.x = this.angle;
      this._cullCells();
      if (p >= 1) this._finish(anim.to);
      return;
    }

    const { from, to, duration, rampIn, settle } = anim;
    const cruise = Math.max(0.05, duration - rampIn - settle);
    const total = to - from;

    // Split the travel: a short ramp, a long constant-speed cruise, then the
    // settle. Distances are proportioned so speed is continuous at the joins.
    const rampDist = total * 0.12;
    const settleDist = total * 0.18;
    const cruiseDist = total - rampDist - settleDist;

    let angle;
    if (t < rampIn) {
      angle = from + rampDist * easeInOut(t / rampIn);
    } else if (t < rampIn + cruise) {
      angle = from + rampDist + cruiseDist * ((t - rampIn) / cruise);
    } else {
      const p = Math.min(1, (t - rampIn - cruise) / settle);
      angle = from + rampDist + cruiseDist + settleDist * easeSettle(p);
      if (p >= 1) {
        this._finish(to);
        return;
      }
    }

    this.angle = angle;
    this.drum.rotation.x = angle;
    this._cullCells();
  }

  _finish(finalAngle) {
    this.angle = finalAngle % TWO_PI;
    this.drum.rotation.x = this.angle;
    this._cullCells();
    this.spinning = false;
    this._anim = null;
  }
}
