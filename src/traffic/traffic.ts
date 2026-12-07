import * as THREE from 'three';
import { mulberry32 } from '../core/rng';
import { approach, clamp, lerp, lerpAngle, smoothstep, wrapAngle } from '../core/math';
import type { TrafficParams } from '../modes/types';
import { CarVisual, KIND_DIMS, type CarKind, type CarMaterials } from '../vehicle/carModel';
import type { Player } from '../vehicle/player';
import { ENTRY_TO, EXIT_FROM, EXIT_TO, type HighwayLayout, type Junction } from '../world/highway';
import type { RoadPath, RoadPoint, RoadProjection } from '../world/road';
import { IDM_CAR, IDM_TRUCK, idmAccel, type IdmParams } from './idm';
import { resolveContact, separate, staticBody, type Body } from './impulse';
import { corners, obbOverlap, type OBB } from './sat';

/** parked: broken down on the hard shoulder; ramp: on a slip road (leaving or joining). */
type State = 'lane' | 'free' | 'recover' | 'ramp' | 'parked';

interface TCar {
  kind: CarKind;
  visual: CarVisual;
  idm: IdmParams;
  len: number;
  wid: number;
  bodyOffset: number;
  mass: number;
  inertia: number;
  state: State;
  s: number;
  u: number;
  v: number;
  v0: number;
  baseV0: number;
  lane: number;
  target: number;
  uFrom: number;
  laneT: number;
  signal: number;
  signalT: number;
  decideT: number;
  /** Heading offset relative to the road (lane changes, recovery). */
  yawOff: number;
  x: number;
  z: number;
  y: number;
  h: number;
  px: number;
  pz: number;
  py: number;
  ph: number;
  vx: number;
  vz: number;
  w: number;
  freeT: number;
  hitT: number;
  beside: boolean;
  hint: number;
  obb: OBB;
  /** Slip road being followed, and whether it is the exit. */
  ramp: { j: Junction; exit: boolean } | null;
  /** 0..1 progress of the merge from the acceleration lane into lane 0 (0 = not merging). */
  mergeT: number;
  /** Height above the motorway (slip roads). */
  yOff: number;
  /** Arc length of the breakdown this car stands for (parked cars), else NaN. */
  parkedAt: number;
  /** Junction already considered for leaving (so each car decides once). */
  exitChecked: number;
  exiting: boolean;
}

/** A car on the other carriageway: drives towards us at a steady pace, no interaction. */
interface Oncoming {
  kind: CarKind;
  visual: CarVisual;
  s: number;
  u: number;
  v: number;
  lane: number;
  x: number;
  z: number;
  y: number;
  h: number;
  px: number;
  pz: number;
  py: number;
  ph: number;
}

export interface Impact {
  impulse: number;
  x: number;
  z: number;
  withPlayer: boolean;
}

const COLORS = [0xd9d4c7, 0x2f3a4a, 0x8c2f39, 0x5b6770, 0x9fb1bf, 0x3f5e4a, 0xc9a66b, 0x1f1f22, 0x6d4c7d, 0xe3dccf, 0x4d6f8f, 0xa34d2f];
const TRUCK_COLORS = [0x2d5f8a, 0xb23a2e, 0xe2e2e2, 0x3c6e47, 0x404448];
const BODY_OFFSET: Record<CarKind, number> = { sedan: -0.32, hatch: -0.25, van: -0.35, truck: 0, f1: 0.5, drift: 0.21, crawler: -0.15 };
const MASS: Record<CarKind, number> = { sedan: 1450, hatch: 1150, van: 2100, truck: 14000, f1: 800, drift: 1300, crawler: 2100 };

const BEHIND = 380;
const AHEAD = 950;

/**
 * Highway traffic. Cars normally live in road coordinates (s, u) and are
 * driven by IDM car-following plus occasional, signalled lane changes. When
 * hit they switch to a free rigid body (impulse response, friction slide,
 * spin), then glide back into a lane and rejoin the flow.
 */
export class Traffic {
  readonly group = new THREE.Group();
  private cars: TCar[] = [];
  private pool = new Map<CarKind, CarVisual[]>();
  private rng = mulberry32(1234);
  private time = 0;
  private tmpP: RoadPoint = { x: 0, z: 0, y: 0, h: 0 };
  private tmpProj: RoadProjection = { s: 0, u: 0, y: 0, h: 0, i: 0 };
  private bodyA: Body = { x: 0, z: 0, vx: 0, vz: 0, w: 0, invMass: 0, invInertia: 0 };
  private bodyB: Body = { x: 0, z: 0, vx: 0, vz: 0, w: 0, invMass: 0, invInertia: 0 };
  private cs: number[] = [];
  nearMisses = 0;
  readonly impacts: Impact[] = [];
  density = 1;
  private laneW: number;
  /** Barrier lines on each side of our carriageway. */
  private railL: number;
  private railR: number;
  /** Motorway layout (junctions, breakdowns, oncoming carriageway), if any. */
  private layout: HighwayLayout | null = null;
  private oncoming: Oncoming[] = [];
  private parked = new Set<number>();
  private entryTimer = 0;

  constructor(
    private road: RoadPath,
    private params: TrafficParams,
    private mats: CarMaterials,
    seed: number,
  ) {
    this.rng = mulberry32(seed ^ 0x51ed27);
    const p = road.params;
    this.laneW = p.width / p.lanes;
    this.railR = p.width / 2 + p.shoulder - 0.45;
    this.railL = p.width / 2 + (p.shoulderLeft ?? p.shoulder) - 0.45;
  }

  setLayout(layout: HighwayLayout | null): void {
    this.layout = layout;
  }

  get count(): number {
    return this.cars.length;
  }

  laneU(k: number): number {
    return -this.road.params.width / 2 + this.laneW * (k + 0.5);
  }

  private laneOf(u: number): number {
    return clamp(Math.floor((u + this.road.params.width / 2) / this.laneW), 0, this.road.params.lanes - 1);
  }

  private acquire(kind: CarKind): CarVisual {
    const list = this.pool.get(kind);
    const v = list?.pop();
    if (v) {
      v.resetDeform();
      v.root.visible = true;
      return v;
    }
    const palette = kind === 'truck' ? TRUCK_COLORS : COLORS;
    const visual = new CarVisual(kind, palette[Math.floor(this.rng() * palette.length)], this.mats, false);
    this.group.add(visual.root);
    return visual;
  }

  private release(c: { kind: CarKind; visual: CarVisual }): void {
    c.visual.root.visible = false;
    c.visual.setBlinker(0, false);
    let list = this.pool.get(c.kind);
    if (!list) this.pool.set(c.kind, (list = []));
    list.push(c.visual);
  }

  private spawn(s: number, lane: number): TCar {
    const r = this.rng();
    const truckOk = lane <= 1;
    const kind: CarKind = truckOk && r < this.params.truckShare * (lane === 0 ? 1 : 0.35) ? 'truck' : r > 0.85 ? 'van' : r > 0.6 ? 'hatch' : 'sedan';
    const [lo, hi] = this.params.laneSpeeds[Math.min(lane, this.params.laneSpeeds.length - 1)];
    let v0 = (lo + (hi - lo) * this.rng()) / 3.6;
    if (kind === 'truck') v0 = Math.min(v0, 88 / 3.6);
    const d = KIND_DIMS[kind];
    const u = this.laneU(lane);
    const c: TCar = {
      kind,
      visual: this.acquire(kind),
      idm: kind === 'truck' ? IDM_TRUCK : IDM_CAR,
      len: d.length,
      wid: d.width,
      bodyOffset: BODY_OFFSET[kind],
      mass: MASS[kind],
      inertia: MASS[kind] * (d.length * d.length + d.width * d.width) / 14,
      state: 'lane',
      s,
      u,
      v: v0 * 0.95,
      v0,
      baseV0: v0,
      lane,
      target: lane,
      uFrom: u,
      laneT: 1,
      signal: 0,
      signalT: 0,
      decideT: 2 + this.rng() * 6,
      yawOff: 0,
      x: 0, z: 0, y: 0, h: 0, px: 0, pz: 0, py: 0, ph: 0,
      vx: 0, vz: 0, w: 0,
      freeT: 0,
      hitT: 99,
      beside: false,
      hint: Math.floor(s / 2),
      obb: { x: 0, z: 0, heading: 0, hl: d.length / 2, hw: d.width / 2 },
      ramp: null,
      mergeT: 0,
      yOff: 0,
      parkedAt: NaN,
      exitChecked: NaN,
      exiting: false,
    };
    this.poseFromRoad(c);
    c.px = c.x; c.pz = c.z; c.py = c.y; c.ph = c.h;
    this.cars.push(c);
    return c;
  }

  private poseFromRoad(c: TCar): void {
    const p = this.road.toWorld(c.s, c.u, this.tmpP);
    c.x = p.x;
    c.z = p.z;
    c.y = p.y + c.yOff;
    c.h = p.h + c.yawOff;
  }

  private updateObb(c: TCar): void {
    c.obb.x = c.x + Math.sin(c.h) * c.bodyOffset;
    c.obb.z = c.z + Math.cos(c.h) * c.bodyOffset;
    c.obb.heading = c.h;
  }

  /** Fills the whole window around the player (mode start). */
  populate(sPlayer: number): void {
    const lanes = this.road.params.lanes;
    const per = (this.params.perKmPerLane * this.density * (AHEAD + BEHIND)) / 1000;
    for (let k = 0; k < lanes; k++) {
      const n = Math.round(per);
      for (let i = 0; i < n; i++) {
        const s = sPlayer - BEHIND + ((i + this.rng() * 0.6) / n) * (AHEAD + BEHIND);
        if (Math.abs(s - sPlayer) < 40) continue;
        if (s < this.road.startS + 10 || s > this.road.endS - 10) continue;
        this.spawn(s, k);
      }
    }
    if (this.layout) {
      // The other carriageway, already busy.
      const lanesU = this.layout.oncomingLanes;
      for (let k = 0; k < lanesU.length; k++) {
        const n = Math.round((this.params.perKmPerLane * this.density * 1.7) / 1.4);
        for (let i = 0; i < n; i++) this.spawnOncoming(sPlayer - 500 + ((i + this.rng() * 0.5) / n) * 1700, k);
      }
    }
  }

  clear(): void {
    for (const c of this.cars) this.release(c);
    for (const o of this.oncoming) this.release(o);
    this.cars = [];
    this.oncoming = [];
    this.parked.clear();
  }

  private spawnOncoming(s: number, k: number): void {
    const L = this.layout!;
    const u = L.oncomingLanes[k];
    const truck = k === 0 && this.rng() < this.params.truckShare * 0.8;
    const kind: CarKind = truck ? 'truck' : this.rng() > 0.8 ? 'van' : this.rng() > 0.5 ? 'hatch' : 'sedan';
    const [lo, hi] = this.params.laneSpeeds[Math.min(k, this.params.laneSpeeds.length - 1)];
    const v = (truck ? 85 : (lo + hi) / 2) / 3.6;
    const o: Oncoming = { kind, visual: this.acquire(kind), s, u, v, lane: k, x: 0, z: 0, y: 0, h: 0, px: 0, pz: 0, py: 0, ph: 0 };
    this.poseOncoming(o);
    o.px = o.x; o.pz = o.z; o.py = o.y; o.ph = o.h;
    this.oncoming.push(o);
  }

  private poseOncoming(o: Oncoming): void {
    const p = this.road.toWorld(o.s, o.u, this.tmpP);
    o.x = p.x;
    o.z = p.z;
    o.y = p.y;
    o.h = p.h + Math.PI;
  }

  /** Oncoming carriageway, broken-down cars and cars joining from slip roads. */
  private motorway(dt: number, sP: number): void {
    const L = this.layout;
    if (!L) return;
    // Oncoming traffic: constant pace per lane, spawned far ahead, gone behind us.
    for (let i = this.oncoming.length - 1; i >= 0; i--) {
      const o = this.oncoming[i];
      o.px = o.x; o.pz = o.z; o.py = o.y; o.ph = o.h;
      o.s -= o.v * dt;
      if (o.s < sP - 520 || o.s > sP + 1300 || o.s < this.road.startS + 5) {
        this.release(o);
        this.oncoming.splice(i, 1);
        continue;
      }
      this.poseOncoming(o);
    }
    const want = (this.params.perKmPerLane * this.density * 1.7) / 1.4;
    const lanesU = L.oncomingLanes;
    for (let k = 0; k < lanesU.length; k++) {
      if (this.rng() > 0.05) continue;
      let n = 0;
      let clear = true;
      const s = sP + 1180 + this.rng() * 80;
      for (const o of this.oncoming) {
        if (o.lane !== k) continue;
        n++;
        if (Math.abs(o.s - s) < 45) clear = false;
      }
      if (n < want && clear && s < this.road.endS - 20) this.spawnOncoming(s, k);
    }

    // Broken-down cars on the hard shoulder, hazard lights on.
    for (const b of L.breakdownsIn(sP - BEHIND, sP + AHEAD)) {
      if (this.parked.has(b)) continue;
      this.parked.add(b);
      const c = this.spawn(b, 0);
      c.state = 'parked';
      c.parkedAt = b;
      c.v = 0;
      c.u = -(L.W + L.shR / 2 + 0.05);
      this.poseFromRoad(c);
      c.px = c.x; c.pz = c.z; c.py = c.y; c.ph = c.h;
    }

    // Cars joining from the entry slip road of a junction near us.
    this.entryTimer -= dt;
    const j = L.junctionNear(sP + 300) ?? L.junctionNear(sP);
    if (j && this.entryTimer <= 0) {
      const start = j.s + EXIT_TO + 2;
      const busy = this.cars.some((c) => c.ramp && !c.ramp.exit && Math.abs(c.s - start) < 30);
      if (start > sP - 150 && start < sP + 650 && !busy) {
        const c = this.spawn(start, 0);
        const q = L.entryAt(j, start)!;
        c.state = 'ramp';
        c.ramp = { j, exit: false };
        c.v = 14;
        c.u = q.u;
        c.yOff = q.y;
        this.poseFromRoad(c);
        c.px = c.x; c.pz = c.z; c.py = c.y; c.ph = c.h;
      }
      this.entryTimer = 5 + this.rng() * 9;
    }
  }

  /** Following a slip road: leaving towards the overpass, or joining and merging into lane 0. */
  private stepRamp(c: TCar, dt: number, player: Player, pv: number): boolean {
    const L = this.layout!;
    const { j, exit } = c.ramp!;
    let ahead = Infinity;
    let aheadV = 0;
    for (const o of this.cars) {
      if (o === c || !o.ramp || o.ramp.j !== j || o.ramp.exit !== exit || o.s <= c.s) continue;
      const g = o.s - c.s - (o.len + c.len) / 2;
      if (g < ahead) {
        ahead = g;
        aheadV = o.v;
      }
    }
    if (!exit && c.mergeT === 0) {
      // The acceleration lane ends: wait there rather than run out of road.
      const end = j.s + ENTRY_TO - 6 - c.s - c.len / 2;
      if (end < ahead) {
        ahead = end;
        aheadV = 0;
      }
    }
    const vT = exit ? 19 : Math.max(26, c.baseV0 * 0.95);
    c.v = Math.max(0, c.v + idmAccel(c.v, vT, ahead, c.v - aheadV, c.idm) * dt);
    const prevU = c.u;
    c.s += c.v * dt;
    const q = exit ? L.exitAt(j, c.s) : L.entryAt(j, c.s);
    if (exit) {
      // Gone past the end of the exit: off the map.
      if (!q) return false;
      c.u = lerp(this.laneU(0), q.u, smoothstep(0, 0.22, q.t));
      c.yOff = q.y;
      c.signal = q.t < 0.35 ? -1 : 0;
    } else if (c.mergeT > 0) {
      c.mergeT = Math.min(1, c.mergeT + dt / 2.6);
      const accel = -(L.W + 1.5);
      c.u = lerp(accel, this.laneU(0), smoothstep(0, 1, c.mergeT));
      c.yOff = 0;
      c.signal = c.mergeT < 0.8 ? 1 : 0;
      if (c.mergeT >= 1) {
        c.state = 'lane';
        c.ramp = null;
        c.lane = 0;
        c.target = 0;
        c.signal = 0;
        c.v0 = c.baseV0;
      }
    } else if (q) {
      c.u = q.u;
      c.yOff = q.y;
      if (q.t > 0.68) {
        c.signal = 1;
        if (this.safe(c, 0, player, pv)) c.mergeT = 0.001;
      }
    } else {
      // Past the end without a gap (rare): squeeze in.
      c.mergeT = 0.001;
    }
    c.yawOff = Math.atan2(c.u - prevU, Math.max(0.5, c.v * dt));
    this.poseFromRoad(c);
    c.visual.setBlinker(c.signal, c.signal !== 0 && Math.floor(this.time * 3) % 2 === 0);
    return true;
  }

  /** Gap ahead/behind in lane band [u − half, u + half], including the player. */
  private gaps(self: TCar | null, s: number, u: number, half: number, player: Player, pv: number): { ahead: number; aheadV: number; behind: number; behindV: number } {
    let ahead = Infinity, aheadV = 0, behind = Infinity, behindV = 0;
    const consider = (os: number, ou: number, ow: number, olen: number, ov: number) => {
      if (Math.abs(ou - u) > half + ow / 2) return;
      const d = os - s;
      const myLen = self ? self.len : 4.5;
      if (d >= 0) {
        const g = d - (olen + myLen) / 2;
        if (g < ahead) {
          ahead = g;
          aheadV = ov;
        }
      } else {
        const g = -d - (olen + myLen) / 2;
        if (g < behind) {
          behind = g;
          behindV = ov;
        }
      }
    };
    for (const o of this.cars) if (o !== self) consider(o.s, o.u, o.wid, o.len, o.state === 'free' ? 0 : o.v);
    consider(player.proj.s, player.proj.u, player.obb.hw * 2, player.obb.hl * 2, pv);
    return { ahead, aheadV, behind, behindV };
  }

  update(dt: number, player: Player): void {
    this.time += dt;
    this.impacts.length = 0;
    const sP = player.proj.s;
    const pv = player.phys.vx * Math.cos(player.phys.heading - player.proj.h);
    const lanes = this.road.params.lanes;

    // Despawn / spawn.
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      if (c.s < sP - BEHIND - 40 || c.s > sP + AHEAD + 60 || c.s > this.road.endS - 5 || c.s < this.road.startS + 5) {
        if (!Number.isNaN(c.parkedAt)) this.parked.delete(c.parkedAt);
        this.release(c);
        this.cars.splice(i, 1);
      }
    }
    const target = (this.params.perKmPerLane * this.density * (AHEAD + BEHIND)) / 1000;
    for (let k = 0; k < lanes; k++) {
      let n = 0;
      for (const c of this.cars) if (c.lane === k && c.state !== 'parked' && !c.ramp) n++;
      if (n >= target || this.rng() > 0.08) continue;
      const laneV = (this.params.laneSpeeds[Math.min(k, this.params.laneSpeeds.length - 1)][0] + 5) / 3.6;
      const behind = laneV > pv + 3 && this.rng() < 0.5;
      const s = behind ? sP - BEHIND + this.rng() * 60 : sP + AHEAD - this.rng() * 120;
      if (s < this.road.startS + 20 || s > this.road.endS - 20) continue;
      const g = this.gaps(null, s, this.laneU(k), 1.2, player, pv);
      if (g.ahead > 35 && g.behind > 35) this.spawn(s, k);
    }

    this.motorway(dt, sP);

    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      c.px = c.x; c.pz = c.z; c.py = c.y; c.ph = c.h;
      c.hitT += dt;
      if (c.state === 'free') this.stepFree(c, dt);
      else if (c.state === 'parked') c.visual.setHazard(Math.floor(this.time * 2.4) % 2 === 0);
      else if (c.state === 'ramp') {
        if (!this.stepRamp(c, dt, player, pv)) {
          this.release(c);
          this.cars.splice(i, 1);
          continue;
        }
      } else this.stepLane(c, dt, player, pv, lanes);
      this.updateObb(c);
    }

    this.collide(player);
    this.nearMiss(player, pv);
  }

  private stepLane(c: TCar, dt: number, player: Player, pv: number, lanes: number): void {
    // Car following on the current lane, and on the target lane while changing.
    const half = c.wid / 2 + 0.4;
    let g = this.gaps(c, c.s, c.u, half, player, pv);
    if (c.target !== c.lane) {
      const g2 = this.gaps(c, c.s, this.laneU(c.target), half, player, pv);
      if (g2.ahead < g.ahead) g = g2;
    }
    if (c.state === 'recover') c.v0 = approach(c.v0, c.baseV0, 1.5 * dt);
    const acc = idmAccel(c.v, c.v0, g.ahead, c.v - g.aheadV, c.idm);
    c.v = Math.max(0, c.v + acc * dt);
    c.s += c.v * dt;

    if (c.state === 'recover') {
      c.laneT = Math.min(1, c.laneT + dt / 3);
      c.u = lerp(c.uFrom, this.laneU(c.lane), smoothstep(0, 1, c.laneT));
      c.yawOff *= Math.exp(-1.4 * dt);
      if (c.laneT >= 1 && Math.abs(c.yawOff) < 0.02) {
        c.state = 'lane';
        c.yawOff = 0;
      }
    } else {
      this.laneLogic(c, dt, g, player, pv, lanes);
      this.considerExit(c);
    }
    this.poseFromRoad(c);
    const on = c.signal !== 0 && Math.floor(this.time * 3) % 2 === 0;
    c.visual.setBlinker(c.signal, on);
  }

  /** Light MOBIL-style lane changes: overtake slow leaders, keep right when free. */
  private laneLogic(c: TCar, dt: number, g: { ahead: number; aheadV: number }, player: Player, pv: number, lanes: number): void {
    const half = c.wid / 2 + 0.4;
    if (c.target !== c.lane) {
      if (c.signalT > 0) {
        c.signalT -= dt;
        // Abort if the target lane became unsafe before moving.
        if (!this.safe(c, c.target, player, pv)) {
          c.target = c.lane;
          c.signal = 0;
        }
        return;
      }
      const prevU = c.u;
      c.laneT = Math.min(1, c.laneT + dt / 3.2);
      c.u = lerp(c.uFrom, this.laneU(c.target), smoothstep(0, 1, c.laneT));
      c.yawOff = Math.atan2(c.u - prevU, Math.max(1, c.v * dt));
      if (c.laneT >= 1) {
        c.lane = c.target;
        c.yawOff = 0;
        c.signalT = -0.6;
      }
      return;
    }
    if (c.signal !== 0) {
      c.signalT += dt;
      if (c.signalT > 0) c.signal = 0;
    }
    c.decideT -= dt;
    if (c.decideT > 0) return;
    c.decideT = 2 + this.rng() * 4;
    if (this.rng() > this.params.laneChangeRate * 12) return;
    let want = -1;
    const maxLane = c.kind === 'truck' ? Math.min(1, lanes - 1) : lanes - 1;
    if (g.ahead < 90 && g.aheadV < c.v0 - 2 && c.lane < maxLane) want = c.lane + 1;
    else if (c.lane > 0 && this.rng() < 0.4) {
      const r = this.gaps(c, c.s, this.laneU(c.lane - 1), half, player, pv);
      if (r.ahead > 120 || r.aheadV > c.v0) want = c.lane - 1;
    }
    if (want < 0 || !this.safe(c, want, player, pv)) return;
    c.target = want;
    c.uFrom = c.u;
    c.laneT = 0;
    c.signal = want > c.lane ? 1 : -1;
    c.signalT = 1.6;
  }

  /** Some cars in lane 0 take the next exit: signal early, then follow the slip road. */
  private considerExit(c: TCar): void {
    const L = this.layout;
    if (!L || c.lane !== 0 || c.target !== 0 || c.state !== 'lane') return;
    const j = L.junctionNear(c.s);
    if (!j) return;
    const start = j.s - EXIT_FROM;
    if (c.exitChecked !== j.s && c.s > start - 260 && c.s < start - 40) {
      c.exitChecked = j.s;
      c.exiting = this.rng() < 0.35;
    }
    if (!c.exiting || c.exitChecked !== j.s) return;
    if (c.s < start) {
      c.signal = c.s > start - 160 ? -1 : 0;
      c.signalT = -1;
      return;
    }
    c.state = 'ramp';
    c.ramp = { j, exit: true };
    c.exiting = false;
  }

  private safe(c: TCar, lane: number, player: Player, pv: number): boolean {
    const g = this.gaps(c, c.s, this.laneU(lane), c.wid / 2 + 0.6, player, pv);
    return g.ahead > Math.max(25, c.v * 1.2) && g.behind > Math.max(20, (g.behindV - c.v) * 3 + 15);
  }

  private stepFree(c: TCar, dt: number): void {
    c.freeT += dt;
    const fx = Math.sin(c.h), fz = Math.cos(c.h);
    const lx = Math.cos(c.h), lz = -Math.sin(c.h);
    let vf = c.vx * fx + c.vz * fz;
    let vl = c.vx * lx + c.vz * lz;
    // Sliding tyres: strong lateral friction, gentle braking to a calmer pace.
    vl = approach(vl, 0, 7.5 * dt);
    vf = approach(vf, Number.isNaN(c.parkedAt) ? c.baseV0 * 0.45 : 0, 3 * dt);
    c.vx = vf * fx + vl * lx;
    c.vz = vf * fz + vl * lz;
    c.w *= Math.exp(-2.2 * dt);
    c.w = approach(c.w, 0, 0.6 * dt);
    c.x += c.vx * dt;
    c.z += c.vz * dt;
    c.h += c.w * dt;
    const pr = this.road.project(c.x, c.z, c.hint, this.tmpProj);
    c.hint = pr.i;
    c.s = pr.s;
    c.u = pr.u;
    c.y = pr.y;
    c.lane = this.laneOf(pr.u);
    this.railCollide(c, pr);
    if (c.freeT > 1.3 && Math.abs(c.w) < 0.35 && Math.abs(vl) < 1.5 && Number.isNaN(c.parkedAt)) {
      // Glide back into the nearest lane and rejoin the traffic.
      c.state = 'recover';
      c.v = Math.max(3, vf * Math.cos(c.h - pr.h));
      c.v0 = Math.max(c.v, c.baseV0 * 0.5);
      c.uFrom = clamp(pr.u, -this.railR + 1.2, this.railL - 1.2);
      c.u = c.uFrom;
      c.target = c.lane;
      c.laneT = 0;
      c.yawOff = wrapAngle(c.h - pr.h);
      c.signal = 0;
    }
  }

  private railCollide(c: TCar, pr: RoadProjection): void {
    corners(c.obb, this.cs);
    const ch = Math.cos(pr.h), sh = Math.sin(pr.h);
    for (const side of [1, -1]) {
      let worst = 0, wx = 0, wz = 0;
      for (let k = 0; k < 4; k++) {
        const cx = this.cs[k * 2], cz = this.cs[k * 2 + 1];
        const pen = side * (pr.u + (cx - c.x) * ch - (cz - c.z) * sh) - (side > 0 ? this.railL : this.railR);
        if (pen > worst) {
          worst = pen;
          wx = cx;
          wz = cz;
        }
      }
      if (worst <= 0 || worst > 2.5) continue;
      if (side < 0 && this.layout?.railGap(pr.s)) continue;
      const nx = ch * side, nz = -sh * side;
      const b = this.toBody(c, this.bodyA);
      resolveContact(b, staticBody(wx + nx, wz + nz), wx, wz, nx, nz, 0.15, 0.3);
      this.fromBody(c, b);
      c.x -= nx * worst;
      c.z -= nz * worst;
    }
  }

  private toBody(c: TCar, b: Body): Body {
    if (c.state !== 'free') {
      c.vx = Math.sin(c.h) * c.v;
      c.vz = Math.cos(c.h) * c.v;
      c.w = 0;
    }
    b.x = c.x; b.z = c.z; b.vx = c.vx; b.vz = c.vz; b.w = c.w;
    b.invMass = 1 / c.mass;
    b.invInertia = 1 / c.inertia;
    return b;
  }

  private fromBody(c: TCar, b: Body): void {
    c.x = b.x; c.z = b.z; c.vx = b.vx; c.vz = b.vz; c.w = b.w;
  }

  private makeFree(c: TCar): void {
    if (c.state === 'free') return;
    c.vx = Math.sin(c.h) * c.v;
    c.vz = Math.cos(c.h) * c.v;
    c.w = 0;
    c.state = 'free';
    c.freeT = 0;
    c.signal = 0;
    c.target = c.lane;
    c.visual.setBlinker(0, false);
  }

  private dent(v: CarVisual, x: number, z: number, h: number, px: number, pz: number, nx: number, nz: number, j: number): void {
    const dx = px - x, dz = pz - z;
    const c = Math.cos(h), s = Math.sin(h);
    const lx = dx * c - dz * s;
    const lz = dx * s + dz * c;
    const dirX = nx * c - nz * s;
    const dirZ = nx * s + nz * c;
    v.deform(lx, lz, dirX, dirZ, Math.min(0.3, j / 25000));
  }

  private collide(player: Player): void {
    const ph = player.phys;
    const A = this.bodyA;
    for (const c of this.cars) {
      if (Math.abs(c.s - player.proj.s) > 18) continue;
      const hit = obbOverlap(player.obb, c.obb);
      if (!hit) continue;
      A.x = ph.x; A.z = ph.z; A.vx = ph.velX; A.vz = ph.velZ; A.w = ph.r;
      A.invMass = 1 / ph.p.mass;
      A.invInertia = 1 / ph.p.inertia;
      const B = this.toBody(c, this.bodyB);
      const j = resolveContact(A, B, hit.px, hit.pz, hit.nx, hit.nz, 0.25, 0.45);
      separate(A, B, hit.nx, hit.nz, hit.depth);
      ph.x = A.x; ph.z = A.z;
      ph.setWorldVelocity(A.vx, A.vz);
      ph.r = A.w;
      if (j > 0) {
        this.makeFree(c);
        this.fromBody(c, B);
        c.hitT = 0;
        if (j > 400) {
          this.dent(player.visual, ph.x, ph.z, ph.heading, hit.px, hit.pz, -hit.nx, -hit.nz, j);
          this.dent(c.visual, c.x, c.z, c.h, hit.px, hit.pz, hit.nx, hit.nz, j);
        }
        this.impacts.push({ impulse: j, x: hit.px, z: hit.pz, withPlayer: true });
      } else if (c.state === 'free') this.fromBody(c, B);
      else {
        c.x = B.x;
        c.z = B.z;
      }
      this.updateObb(c);
    }
    // Knock-on: a sliding car may hit others.
    for (const a of this.cars) {
      if (a.state !== 'free') continue;
      for (const b of this.cars) {
        if (b === a || Math.abs(b.s - a.s) > 18) continue;
        const hit = obbOverlap(a.obb, b.obb);
        if (!hit) continue;
        const BA = this.toBody(a, this.bodyA);
        const BB = this.toBody(b, this.bodyB);
        const j = resolveContact(BA, BB, hit.px, hit.pz, hit.nx, hit.nz, 0.25, 0.45);
        separate(BA, BB, hit.nx, hit.nz, hit.depth);
        this.fromBody(a, BA);
        if (j > 300) {
          this.makeFree(b);
          this.dent(a.visual, a.x, a.z, a.h, hit.px, hit.pz, -hit.nx, -hit.nz, j);
          this.dent(b.visual, b.x, b.z, b.h, hit.px, hit.pz, hit.nx, hit.nz, j);
          this.impacts.push({ impulse: j, x: hit.px, z: hit.pz, withPlayer: false });
        }
        if (b.state === 'free') this.fromBody(b, BB);
        else {
          b.x = BB.x;
          b.z = BB.z;
        }
        this.updateObb(a);
        this.updateObb(b);
      }
    }
  }

  /** Counts close passes: overtaking a car with less than 0.8 m of side clearance, without touching it. */
  private nearMiss(player: Player, pv: number): void {
    const pr = player.proj;
    const hw = player.obb.hw;
    for (const c of this.cars) {
      if (c.state === 'free') continue;
      const ds = c.s - pr.s;
      const clearance = Math.abs(c.u - pr.u) - hw - c.wid / 2;
      if (Math.abs(ds) < c.len / 2 + 1 && clearance < 0.8 && clearance > 0 && pv - c.v > 4) c.beside = true;
      if (c.beside && ds < -(c.len / 2 + player.obb.hl)) {
        if (c.hitT > 3) this.nearMisses++;
        c.beside = false;
      }
      if (ds > c.len + 10) c.beside = false;
    }
  }

  render(alpha: number): void {
    for (const c of this.cars) {
      c.visual.setPose(lerp(c.px, c.x, alpha), lerp(c.py, c.y, alpha), lerp(c.pz, c.z, alpha), lerpAngle(c.ph, c.h, alpha));
    }
    for (const o of this.oncoming) {
      o.visual.setPose(lerp(o.px, o.x, alpha), lerp(o.py, o.y, alpha), lerp(o.pz, o.z, alpha), lerpAngle(o.ph, o.h, alpha));
    }
  }

  /** Closest traffic distance (for audio pass-by). */
  nearestDistance(x: number, z: number): number {
    let best = Infinity;
    for (const c of this.cars) best = Math.min(best, Math.hypot(c.x - x, c.z - z));
    return best;
  }

  dispose(): void {
    for (const c of this.cars) c.visual.dispose();
    for (const o of this.oncoming) o.visual.dispose();
    for (const list of this.pool.values()) for (const v of list) v.dispose();
    this.cars = [];
    this.oncoming = [];
    this.pool.clear();
    this.group.clear();
  }
}
