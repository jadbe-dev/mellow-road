import * as THREE from 'three';
import { clamp, dampFactor, lerp, lerpAngle, smoothstep } from '../core/math';
import type { Ground, WheelRoll } from '../core/rollingLevels';
import type { ModeConfig, RoadParams } from '../modes/types';
import { resolveContact, staticBody, type Body } from '../traffic/impulse';
import { corners, type OBB } from '../traffic/sat';
import { deepestContact, type BarrierContact, type BarrierSet } from '../world/barriers';
import { KERB_DRAG, KERB_GRIP, KERB_WIDTH, kerbPitch, kerbRumble, WET_PAINT, type KerbFeel } from '../world/kerbs';
import { DS, type RoadPath, type RoadProjection } from '../world/road';
import { TILE } from '../world/scenery';
import { newPitWatch, type PitLaneLayout, type PitWatch } from '../world/pitLane';
import { baseSurface, surfaceAt, type TracksideData } from '../world/tracksideData';
import type { World } from '../world/world';
import { BODY_STOPS, CarPhysics, type Assists, type Controls } from './carPhysics';
import { CarVisual, type CarKind, type CarMaterials } from './carModel';
import { SURFACE_GRIP } from './surfaceGrip';
import { TyreSet, TYRE_COMPOUNDS, type TyreCompound } from './tyreWear';

const SUBSTEPS = 2;
/** Length of a tyre's contact patch (m), over which it feels the kerb ridges averaged: ~20 cm under a racing or road car. */
const PATCH = 0.2;
/** Gap between the floor and the ground at rest (m): the F1's plank rides low. */
const CLEARANCE: Record<CarKind, number> = { f1: 0.035, drift: 0.09, sedan: 0.1, hatch: 0.1, van: 0.12, truck: 0.15, crawler: 0.3 };
/** Grip and rolling drag of a dirt trail's packed surface (RoadParams.markings 'trail'). */
const DIRT = { grip: 0.82, drag: 0.012 };

interface Recover {
  t: number;
  dur: number;
  x0: number;
  z0: number;
  h0: number;
  y0: number;
  s1: number;
  u1: number;
  speed: number;
}

/**
 * The player's car: physics + visual + everything that ties it to the
 * world (surface grip per wheel, ground height and slope, guard rails, soft
 * respawn). Keeps the previous physics pose for render interpolation.
 */
export class Player {
  readonly phys: CarPhysics;
  readonly visual: CarVisual;
  readonly proj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
  readonly obb: OBB;
  private prev = { x: 0, z: 0, h: 0, y: 0 };
  y = 0;
  private hint = 0;
  /** Lateral ground slope (left side higher > 0). */
  private sideSlope = 0;
  /** Ground under each wheel, and the body's ground-following attitude (smoothed). */
  private ground = [0, 0, 0, 0];
  /** How far each wheel settles into loose ground (gravel, sand). */
  private sink = [0, 0, 0, 0];
  /** Height of the motorway slip road, overpass link or deck under each wheel, else null. */
  private paved: (number | null)[] = [null, null, null, null];
  /** Height of the pit lane's surface under each wheel (beyond the kerbs), as drawn, else null. */
  private onPit: (number | null)[] = [null, null, null, null];
  /** The car's centre on the pit lane's surface (beyond the kerbs). */
  inPitLane = false;
  /** What the pit lane's rules remember of this car (lines, speed limit). */
  readonly pit: PitWatch = newPitWatch();
  /** The pit limiter is on: the throttle is held back at the lane's speed limit. */
  limiter = false;
  /** What lines the circuit (surfaces), once loaded; null on the endless road. */
  private trackside: TracksideData | null = null;
  private groundPitch = 0;
  private groundRoll = 0;
  /** Vertical travel of each wheel relative to the body plane, for rendering. */
  readonly wheelDrop = [0, 0, 0, 0];
  /** What each wheel rolls on and how (for its sounds), updated each step. */
  readonly roll: WheelRoll[] = [0, 1, 2, 3].map(() => ({ ground: 'asphalt', ridgePitch: 0, ridgeLevel: 0, load: 0, slipRatio: 0, locked: false, usage: 0 }));
  /** How hard the floor rubs the ground, 0 … 1 (sunk into loose ground, or bottoming out). */
  plank = 0;
  private feel: KerbFeel = { patch: PATCH, speed: 0, rate: 240 };
  recover: Recover | null = null;
  distance = 0;
  readonly tailMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  private body: Body = { x: 0, z: 0, vx: 0, vz: 0, w: 0, invMass: 0, invInertia: 0 };
  private cs: number[] = [];
  private contact: BarrierContact = { x: 0, z: 0, nx: 0, nz: 0, depth: 0 };
  /** Barrier gaps on the right (motorway slip roads), set from the world. */
  railGapAt: ((s: number, side: 1 | -1) => boolean) | null = null;
  /** The circuit's pit lane, once its data is there. */
  private pitLane: PitLaneLayout | null = null;
  /** Road profile of the current world (a circuit overrides the mode's own). */
  private rp: RoadParams;
  private tyreSet: TyreSet;
  /** Furthest a wheel is drawn above or below the plane of the four contact points (m). */
  private wheelTravel: number;

  /** @param tyres the set fitted at the start (default: a new set of the mode's first compound). */
  constructor(
    readonly mode: ModeConfig,
    mats: CarMaterials,
    tyres: TyreSet = new TyreSet(TYRE_COMPOUNDS[mode.compounds[0]]),
  ) {
    this.phys = new CarPhysics(mode.car);
    this.tyreSet = tyres;
    this.phys.tyres = tyres;
    const style = mode.car.style;
    const kind: CarKind = style === 'f1' || style === 'drift' || style === 'crawler' ? style : 'sedan';
    this.visual = new CarVisual(kind, mode.car.color, mats, true, this.tailMat);
    const b = mode.car.body;
    this.obb = { x: 0, z: 0, heading: 0, hl: b.length / 2, hw: b.width / 2 };
    this.body.invMass = 1 / mode.car.mass;
    this.body.invInertia = 1 / mode.car.inertia;
    this.rp = mode.road;
    this.wheelTravel = mode.car.suspension.wheelTravel ?? 0.15;
  }

  /** The tyres on the car: temperature, wear and compound of each wheel. */
  get tyres(): TyreSet {
    return this.tyreSet;
  }

  /**
   * Fits a new set of a compound, fresh out of the blankets, under the same
   * race wear level (the pit stop's tyre change). The physics is untouched.
   */
  fitTyres(compound: TyreCompound): TyreSet {
    this.tyreSet = new TyreSet(compound, this.tyreSet.wearScale);
    this.phys.tyres = this.tyreSet;
    return this.tyreSet;
  }

  /** Offset of the body centre from the CG (the CG sits between the axles). */
  get bodyOffset(): number {
    const k = this.visual.kind;
    return k === 'f1' ? 0.5 : k === 'drift' ? 0.21 : k === 'crawler' ? -0.15 : -0.32;
  }

  place(world: World, s: number, u: number, speed: number): void {
    this.rp = world.road.params;
    const layout = world.highway?.layout;
    this.railGapAt = layout ? (s, side) => side < 0 && layout.railGap(s) : null;
    const p = world.road.toWorld(s, u);
    this.phys.reset(p.x, p.z, p.h, speed);
    this.phys.gearbox.gear = 1;
    this.hint = Math.floor(s / 2);
    this.y = p.y;
    this.recover = null;
    this.savePrev();
    this.updateObb();
  }

  private savePrev(): void {
    this.prev.x = this.phys.x;
    this.prev.z = this.phys.z;
    this.prev.h = this.phys.heading;
    this.prev.y = this.y;
  }

  private updateObb(): void {
    const ph = this.phys;
    const o = this.bodyOffset;
    this.obb.x = ph.x + Math.sin(ph.heading) * o;
    this.obb.z = ph.z + Math.cos(ph.heading) * o;
    this.obb.heading = ph.heading;
  }

  /** Lane centre closest to u (or a sensible racing line). */
  private laneCentre(u: number): number {
    const p = this.rp;
    if (p.markings === 'highway') {
      const lw = p.width / p.lanes;
      const k = Math.max(0, Math.min(p.lanes - 1, Math.floor((u + p.width / 2) / lw)));
      return -p.width / 2 + lw * (k + 0.5);
    }
    if (p.markings === 'country') return -p.width / 4;
    return 0;
  }

  /** Starts a soft glide back onto the road. */
  startRecover(world: World): void {
    if (this.recover) return;
    const ph = this.phys;
    world.road.project(ph.x, ph.z, this.hint, this.proj);
    const u1 = this.laneCentre(Math.max(-this.rp.width / 2, Math.min(this.rp.width / 2, this.proj.u)));
    this.recover = {
      t: 0,
      dur: 1.4,
      x0: ph.x,
      z0: ph.z,
      h0: ph.heading,
      y0: this.y,
      s1: this.proj.s + 12,
      u1,
      speed: Math.min(Math.max(ph.vx, 0), 22),
    };
  }

  /**
   * Surface grip, rolling drag and sink of wheel k at (s, u), and what it
   * rolls on. Beside the asphalt the road's kerbs (corners; a flat tarmac
   * strip along the straights), then the circuit's trackside data: its zone
   * there (gravel, run-off…), else the circuit's natural ground (grass,
   * desert sand). Without data (endless road, data still loading, street
   * pavements) the road profile does. `wet` < 1 is a wet track: its paint
   * (the kerbs) gets slippery on top.
   */
  private surface(road: RoadPath, k: number, s: number, u: number, wet: number, onRamp: boolean): void {
    if (this.onPit[k] !== null) {
      // The pit lane: plain asphalt, wherever it lies over the shoulder or beyond.
      this.phys.grip[k] = wet;
      this.phys.drag[k] = 0;
      this.sink[k] = 0;
      const roll = this.roll[k];
      roll.ground = 'asphalt';
      roll.ridgePitch = roll.ridgeLevel = 0;
      return;
    }
    const p = this.rp;
    const a = Math.abs(u);
    const w2 = p.width / 2;
    const kerb = w2 + (p.kerbs ? KERB_WIDTH : 0);
    const shoulder = u > 0 ? (p.shoulderLeft ?? p.shoulder) : p.shoulder;
    const ts = this.trackside;
    const zone = a > kerb && !onRamp && ts ? surfaceAt(ts, s, u) ?? baseSurface(ts) : null;
    const type = a > w2 && a <= kerb && !onRamp ? road.kerbAt(Math.floor(s / DS), u < 0 ? -1 : 1) : null;
    let g: number, d: number, sink = 0;
    let ground: Ground = 'asphalt';
    if (zone) {
      ({ grip: g, drag: d, sink } = SURFACE_GRIP[zone]);
      if (zone === 'grass' || zone === 'gravel' || zone === 'sand') ground = zone;
    } else if (a <= w2 || onRamp) {
      // Packed dirt sounds and shakes like the road: the trail's loose shoulder is the gravel.
      [g, d] = p.markings === 'trail' ? [DIRT.grip, DIRT.drag] : [1, 0];
    } else if (a <= kerb) {
      // A kerb, or along the straights a flat strip of tarmac run-off.
      if (type) [g, d, ground] = [KERB_GRIP * (wet < 1 ? WET_PAINT : 1), KERB_DRAG, 'kerb'];
      else ({ grip: g, drag: d } = SURFACE_GRIP.tarmacRunoff);
    } else if (a <= kerb + shoulder) {
      [g, d] = p.markings === 'highway' ? [0.95, 0.002] : [0.72, 0.03];
      if (p.markings !== 'highway') ground = 'gravel';
    } else [g, d, ground] = [0.6, 0.05, 'grass'];
    this.phys.grip[k] = g * wet;
    this.phys.drag[k] = d;
    this.sink[k] = sink;
    const roll = this.roll[k];
    roll.ground = ground;
    roll.ridgePitch = type ? kerbPitch(type) : 0;
    roll.ridgeLevel = type ? kerbRumble(type) : 0;
  }

  /** Returns the strongest wall impulse this step (for sound / shake). */
  step(dt: number, ctl: Controls, assists: Assists, world: World, wet: number): number {
    this.savePrev();
    const ph = this.phys;
    const road = world.road;

    if (this.recover) {
      const r = this.recover;
      r.t += dt;
      const k = smoothstep(0, 1, r.t / r.dur);
      const target = road.toWorld(r.s1, r.u1);
      ph.x = lerp(r.x0, target.x, k);
      ph.z = lerp(r.z0, target.z, k);
      ph.heading = lerpAngle(r.h0, target.h, k);
      this.y = lerp(r.y0, target.y, k) + Math.sin(k * Math.PI) * 0.6;
      ph.vx = ph.vy = ph.r = 0;
      if (r.t >= r.dur) {
        ph.reset(target.x, target.z, target.h, r.speed);
        this.hint = Math.floor(r.s1 / 2);
        this.recover = null;
      }
      this.updateObb();
      return 0;
    }

    road.project(ph.x, ph.z, this.hint, this.proj);
    this.hint = this.proj.i;
    const pr = this.proj;
    const ch = Math.cos(pr.h);
    const sh = Math.sin(pr.h);
    this.trackside = world.trackside;
    const hw = world.road.halfWidth;
    const pit = world.pitLane;
    this.pitLane = pit;
    this.inPitLane = !!pit?.contains(ph.x, ph.z);
    for (let k = 0; k < 4; k++) {
      const w = ph.wheels[k];
      const dx = w.wx - ph.x;
      const dz = w.wz - ph.z;
      const u = pr.u + dx * ch - dz * sh;
      const s = pr.s + dx * sh + dz * ch;
      // Under each wheel: the lane's surface exactly as drawn there.
      this.onPit[k] = pit?.locate(w.wx, w.wz)?.y ?? null;
      // Off the carriageway, a slip road (or the overpass, coming from up there) exactly as drawn under this wheel.
      this.paved[k] = Math.abs(u) > hw ? world.highway?.layout.pavedHeight(s, u, this.y) ?? null : null;
      this.surface(road, k, s, u, wet, this.paved[k] !== null);
    }

    // Ground under each wheel: the road surface (slope + banking) where the
    // wheel is on the paved band, otherwise the exact facets of the terrain
    // mesh. The body sits on the plane through the four contact points.
    // The kerbs' relief is not part of that plane: it pushes each wheel up
    // through its tyre and suspension (CarPhysics.relief), ridges included
    // as far as this step rate can follow them.
    const t = world.terrain;
    t.gridStep = TILE / world.quality.tileRes;
    const bank = road.bank(pr.s);
    const roadSlope = road.slope(pr.s);
    const feel = this.feel;
    feel.speed = ph.vx;
    feel.rate = 1 / dt;
    for (let k = 0; k < 4; k++) {
      const w = ph.wheels[k];
      const dx = w.wx - ph.x;
      const dz = w.wz - ph.z;
      const u = pr.u + dx * ch - dz * sh;
      const paved = this.paved[k];
      ph.relief[k] = 0;
      ph.climb[k] = 0;
      if (paved !== null) this.ground[k] = paved;
      else if (this.onPit[k] !== null) this.ground[k] = this.onPit[k]!;
      else if (Math.abs(u) <= hw) {
        const along = dx * sh + dz * ch;
        // Shoulders sit a little lower, as the road mesh draws them; kerbs stand proud.
        this.ground[k] = pr.y + roadSlope * along + bank * u + road.shoulderDy(u);
        ph.relief[k] = road.kerbDy(pr.s + along, u, feel) + road.rockDy(pr.s + along, u);
        // The car's heading in the road's frame: how fast it climbs the rocks' faces.
        ph.climb[k] = road.rockSlope(pr.s + along, u, Math.cos(ph.heading - pr.h), Math.sin(ph.heading - pr.h));
      } else this.ground[k] = t.surfaceAt(w.wx, w.wz);
      this.ground[k] -= this.sink[k];
    }
    const g = this.ground;
    const L = ph.p.wheelbase;
    const T = ph.p.track;
    const front = (g[0] + g[1]) / 2;
    const rear = (g[2] + g[3]) / 2;
    const slope = (front - rear) / L;
    const side = (g[0] + g[2] - g[1] - g[3]) / 2 / T;
    // Height at the centre of gravity (between the axles, by weight distribution).
    this.y = rear + (front - rear) * ((L - ph.p.cgToFront) / L);
    // Smooth the attitude a little so facet edges do not make the car twitch.
    const k = dampFactor(12, dt);
    this.groundPitch += (Math.atan(slope) - this.groundPitch) * k;
    this.groundRoll += (Math.atan(side) - this.groundRoll) * k;
    ph.slope = Math.tan(this.groundPitch);
    this.sideSlope = Math.tan(this.groundRoll);
    // Each wheel drops or rises to its own contact point (twisted ground).
    const xs = [ph.p.cgToFront, ph.p.cgToFront, ph.p.cgToFront - L, ph.p.cgToFront - L];
    const ys = [T / 2, -T / 2, T / 2, -T / 2];
    for (let i = 0; i < 4; i++) {
      const plane = this.y + slope * xs[i] + side * ys[i];
      this.wheelDrop[i] = clamp(g[i] + ph.wheelRise[i] - plane, -this.wheelTravel, this.wheelTravel);
    }
    // Vertical curvature (crests and dips) from the smooth ground, not the facets.
    if (Math.abs(pr.u) <= hw || this.inPitLane) {
      const along = Math.cos(ph.heading - pr.h);
      ph.vertCurv = road.vertCurv(pr.s) * along * along;
    } else {
      const fx = Math.sin(ph.heading);
      const fz = Math.cos(ph.heading);
      const mid = t.heightAt(ph.x, ph.z);
      ph.vertCurv = (t.heightAt(ph.x + fx * 3, ph.z + fz * 3) - 2 * mid + t.heightAt(ph.x - fx * 3, ph.z - fz * 3)) / 9;
    }

    ph.bank = this.sideSlope;

    const sub = dt / SUBSTEPS;
    for (let i = 0; i < SUBSTEPS; i++) ph.step(sub, ctl, assists);
    this.distance += Math.max(0, ph.vx) * dt;
    this.updateRoll();
    this.updateObb();
    const rails = this.rp.rails ? this.rails() : 0;
    return world.barriers ? Math.max(rails, this.barriers(world.barriers)) : rails;
  }

  /**
   * The wheels' loads and slips for their sounds, and the floor: it rubs
   * when the wheels sink deeper into loose ground than the car's clearance,
   * or when the suspension bottoms out (landing off a sausage kerb).
   */
  private updateRoll(): void {
    const ph = this.phys;
    for (let k = 0; k < 4; k++) {
      const w = ph.wheels[k];
      const r = this.roll[k];
      r.load = w.fz;
      r.slipRatio = w.slipRatio;
      r.locked = w.locked;
      r.usage = w.usage;
    }
    const clearance = CLEARANCE[this.visual.kind];
    const sunk = smoothstep(clearance * 0.7, clearance, Math.max(...this.sink));
    // The floor starts to touch 3 cm before the body's heave stop, and rubs hard 5 mm before it.
    const stop = (this.mode.car.suspension.stops ?? BODY_STOPS).heave;
    const bottomed = smoothstep(stop - 0.03, stop - 0.005, -ph.heave);
    this.plank = Math.max(sunk, bottomed);
  }

  /**
   * Barriers and grandstands of the circuit's trackside data: the deepest
   * contact of the body is resolved like a wall contact, then the next, a
   * few times (a car can touch two walls at once, in a corner of them).
   */
  private barriers(set: BarrierSet): number {
    const ph = this.phys;
    const c = this.contact;
    let maxJ = 0;
    for (let k = 0; k < 4; k++) {
      corners(this.obb, this.cs);
      if (!deepestContact(set, this.obb, this.cs, this.prev.x, this.prev.z, this.proj.y, c)) break;
      const b = this.body;
      b.x = ph.x; b.z = ph.z; b.vx = ph.velX; b.vz = ph.velZ; b.w = ph.r;
      const j = resolveContact(b, staticBody(c.x + c.nx, c.z + c.nz), c.x, c.z, c.nx, c.nz, 0.15, 0.3);
      ph.setWorldVelocity(b.vx, b.vz);
      ph.r = b.w;
      ph.x -= c.nx * c.depth;
      ph.z -= c.nz * c.depth;
      maxJ = Math.max(maxJ, j);
      this.updateObb();
    }
    return maxJ;
  }

  /** Guard rails: resolve each body corner that crosses a rail like a wall contact. */
  private rails(): number {
    const p = this.rp;
    const railFor = (side: number) => p.width / 2 + (side > 0 ? (p.shoulderLeft ?? p.shoulder) : p.shoulder) - 0.45;
    const ph = this.phys;
    const pr = this.proj;
    const ch = Math.cos(pr.h);
    const sh = Math.sin(pr.h);
    corners(this.obb, this.cs);
    let maxJ = 0;
    for (const side of [1, -1] as const) {
      // No barrier where a slip road or the pit lane leaves or joins: you may take it (per 2 m segment, as drawn).
      if (this.railGapAt?.(pr.s, side) || this.pitLane?.wallGap(Math.floor(pr.s / DS), side)) continue;
      const railU = railFor(side);
      let worst = 0;
      let wx = 0, wz = 0;
      for (let k = 0; k < 4; k++) {
        const cx = this.cs[k * 2], cz = this.cs[k * 2 + 1];
        const u = pr.u + (cx - ph.x) * ch - (cz - ph.z) * sh;
        const pen = side * u - railU;
        if (pen > worst) {
          worst = pen;
          wx = cx;
          wz = cz;
        }
      }
      // Far beyond the line means the car is elsewhere (slip road, overpass), not in the barrier.
      if (worst <= 0 || worst > 2.5) continue;
      const nx = ch * side, nz = -sh * side;
      const b = this.body;
      b.x = ph.x; b.z = ph.z; b.vx = ph.velX; b.vz = ph.velZ; b.w = ph.r;
      const j = resolveContact(b, staticBody(wx + nx, wz + nz), wx, wz, nx, nz, 0.15, 0.3);
      ph.setWorldVelocity(b.vx, b.vz);
      ph.r = b.w;
      ph.x -= nx * worst;
      ph.z -= nz * worst;
      maxJ = Math.max(maxJ, j);
    }
    if (maxJ > 0) this.updateObb();
    return maxJ;
  }

  /** Writes the interpolated pose into the visual. */
  render(alpha: number): void {
    const ph = this.phys;
    const x = lerp(this.prev.x, ph.x, alpha);
    const z = lerp(this.prev.z, ph.z, alpha);
    const h = lerpAngle(this.prev.h, ph.heading, alpha);
    const y = lerp(this.prev.y, this.y, alpha);
    // The chassis (and wheels) lie on the ground plane; the body adds its suspension motion.
    this.visual.setPose(x, y, z, h, ph.roll, ph.pitch, this.groundRoll, -this.groundPitch);
    this.visual.body.position.y = ph.heave;
    this.visual.setWheels(ph.steer, ph.wheels.map((w) => w.spin), this.wheelDrop);
  }

  setBrakeLight(on: boolean): void {
    this.tailMat.color.setScalar(on ? 1 : 0.55);
  }

  dispose(): void {
    this.visual.dispose();
    this.tailMat.dispose();
  }
}
