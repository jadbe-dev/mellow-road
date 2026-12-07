import { approach, clamp, damp, G, lerp, smoothstep } from '../core/math';
import type { BodyStops, CarParams, DiffParams } from '../modes/types';
import { Gearbox, torqueAt } from './gearbox';
import { combinedSlip, effectiveMu, peakSlipAngle, type TyreForce } from './tyre';
import type { TyreSet, TyreWorkload } from './tyreWear';

export interface Controls {
  /** -1 (left) .. 1 (right) */
  steer: number;
  throttle: number;
  brake: number;
  handbrake: number;
}

export interface Assists {
  abs: boolean;
  autoGear: boolean;
  /**
   * 0..1 driving aid (keyboard / gamepad friendly): steering aims at the
   * front tyres' best slip angle relative to the direction of travel and
   * self-aligns, a stability torque damps runaway slides, and in drift mode
   * the throttle asks for rear wheelspin instead of raw torque.
   */
  help: number;
}

export interface WheelInfo {
  fz: number;
  /** Relaxed slip angle (rad). */
  slipAngle: number;
  /** Longitudinal slip ratio: > 0 spinning, −1 locked. */
  slipRatio: number;
  /** 0 = gripping, > 0 past the friction peak (sliding, spinning, locked). */
  slide: number;
  /** Share of the tyre's grip in use: combined slip over its peak (1 = at the limit, > 1 sliding). */
  usage: number;
  locked: boolean;
  /** Wheel angular velocity (rad/s). */
  omega: number;
  /** World position of the contact patch (x, z). */
  wx: number;
  wz: number;
  /** Rolling angle for rendering. */
  spin: number;
}

/** Body stops of a road or racing car: 12 cm of heave, 5.7° of pitch, 8° of roll. */
export const BODY_STOPS: Readonly<BodyStops> = { heave: 0.12, pitch: 0.1, roll: 0.14 };
const RHO = 1.225;
/** Minimum speed used as slip denominator (avoids the singularity at rest). */
const SLIP_V_MIN = 3;
const RPM_PER_RADS = 60 / (2 * Math.PI);
/** Radial stiffness of a tyre (N/m): 200–300 kN/m for racing and road tyres alike. */
const TYRE_RATE = 2.5e5;
const OPEN: DiffParams = { type: 'open', preload: 0, ratio: 0 };
const LOCKED: DiffParams = { type: 'locked', preload: 0, ratio: 0 };
/** Four-wheel drive without a centre differential given: open, 40 % of the torque to the front. */
const CENTRE_DEFAULT: DiffParams & { split: number } = { ...OPEN, split: 0.4 };
/** Fastest speed (m/s) at which the transfer case changes range: a crawl. */
export const RANGE_SHIFT_SPEED = 1.5;

/**
 * Planar 4-wheel vehicle model with spinning wheels and a sprung body.
 *
 * Chassis state lives in the body frame: vx forward, vy left, r yaw rate
 * (positive = turning left). Each step:
 *  1. wheel loads = static share + suspension spring/damper/anti-roll-bar
 *     forces (the body heaves, pitches and rolls, so load transfer builds up
 *     over time instead of instantly); bumps under a wheel (kerbs) push it
 *     up through the tyre's own spring, and a wheel whose load falls to
 *     zero is off the ground;
 *  2. slip angles are low-pass filtered by the tyre relaxation length;
 *  3. wheel spin: each axle's wheel speeds are advanced with an implicit
 *     (linearised backward Euler) step, including engine/drive torque, the
 *     differential coupling and the tyre reaction; on a four-wheel drive the
 *     centre differential then couples the two axles; brakes then clamp the
 *     speed towards zero, which is how wheels lock;
 *  4. tyre forces from the slip ratio and slip angle (combined slip), summed
 *     into Fx, Fy and the yaw moment Mz;
 *  5. chassis integration with semi-implicit Euler in the rotating frame
 *     (v̇x = Fx/m + vy·r, v̇y = Fy/m − vx·r), then the suspension.
 */
export class CarPhysics {
  /** Extra counter-steer lock, as a multiple of the front axle's velocity angle. */
  static counterGain = 1.15;
  /** Body slip range (rad) over which the extra counter-steer lock fades in. */
  static counterGate: [number, number] = [0.1, 0.25];
  x = 0;
  z = 0;
  heading = 0;
  vx = 0;
  vy = 0;
  r = 0;
  steer = 0;
  rpm = 0;
  /** Filtered body accelerations (m/s², for HUD and camera). */
  axF = 0;
  ayF = 0;
  /** Sprung body: heave (m, up), pitch (rad, nose down), roll (rad, leaning right). */
  heave = 0;
  pitch = 0;
  roll = 0;
  private heaveV = 0;
  private pitchV = 0;
  private rollV = 0;
  /** Road slope dy/ds and vertical curvature d²y/ds² along the heading, set each step. */
  slope = 0;
  vertCurv = 0;
  /** Cross slope dy/dy_left under the car (banked corners), positive when its left side is higher. */
  bank = 0;
  /** Per-wheel surface grip multiplier and extra rolling resistance. */
  readonly grip = [1, 1, 1, 1];
  readonly drag = [0, 0, 0, 0];
  /**
   * Relief of the ground under each wheel (m, up) over the plane the car
   * stands on: kerbs. Set each step; 0 on a smooth road.
   */
  readonly relief = [0, 0, 0, 0];
  /**
   * How far each wheel has been pushed up by the relief (m): it follows it
   * through the tyre, a spring in series with the suspension, so the tyre
   * soaks up the sharpest edges (and a wheel launched off a hump comes back
   * down at the pace of its spring and damper).
   */
  readonly wheelRise = [0, 0, 0, 0];
  private riseV = [0, 0, 0, 0];
  /**
   * Slope of that relief under each wheel along the car's heading (dy/dx,
   * rocks; 0 elsewhere). The ground pushes back along its normal: a wheel
   * climbing a rock's face is held back by its load × that slope (and
   * pushed on coming down the far side), so a rock takes torque to climb.
   */
  readonly climb = [0, 0, 0, 0];
  /**
   * The car's tyres (temperature, wear, compound), owned by the car and
   * handed to the physics: their grip scales each wheel's friction, and each
   * step heats and wears them. Null: tyres that never change (grip 1).
   */
  tyres: TyreSet | null = null;
  /**
   * Differential lockers the driver has engaged: each one locks its
   * differential whatever the car's own (an axle's only when it is driven,
   * the centre's only on a four-wheel drive).
   */
  readonly lockers = { front: false, centre: false, rear: false };
  readonly wheels: WheelInfo[];
  readonly gearbox: Gearbox;
  throttleOut = 0;
  /** Traction-control torque factor (1 = no intervention). */
  tcGain = 1;
  private wx: number[];
  private wy: number[];
  private staticFz: number[];
  private ks: number[];
  private kd: number[];
  private kArb: [number, number];
  private iPitch: number;
  private iRoll: number;
  private stops: Readonly<BodyStops>;
  private absGain = [1, 1, 1, 1];
  private axleShare: [number, number];
  private ax = 0;
  private ay = 0;
  private prevBeta = 0;
  // Per-step scratch
  private vl = [0, 0, 0, 0];
  private vt = [0, 0, 0, 0];
  private fmax = [0, 0, 0, 0];
  private alpha = [0, 0, 0, 0];
  private load = [0, 0, 0, 0];
  private tf: TyreForce = { fx: 0, fy: 0, rho: 0 };
  private compliance = [0, 0, 0, 0];
  private axleInertia: [number, number] = [0, 0];
  private work: TyreWorkload = { fx: 0, fy: 0, slipX: 0, slipY: 0, load: 0, speed: 0, width: 0 };

  constructor(readonly p: CarParams) {
    const a = p.cgToFront;
    const L = p.wheelbase;
    const b = L - a;
    const t = p.track / 2;
    const m = p.mass;
    this.wx = [a, a, -b, -b];
    this.wy = [t, -t, t, -t];
    this.wheels = this.wx.map(() => ({ fz: 0, slipAngle: 0, slipRatio: 0, slide: 0, usage: 0, locked: false, omega: 0, wx: 0, wz: 0, spin: 0 }));
    const split = (p.centreDiff ?? CENTRE_DEFAULT).split;
    this.axleShare = p.drive === 'rwd' ? [0, 1] : p.drive === 'fwd' ? [1, 0] : [split, 1 - split];
    this.gearbox = new Gearbox(p);
    this.rpm = p.engine.idleRpm;

    // Suspension: corner springs from ride frequency, dampers from damping ratio.
    const cornerMass = [(m * b) / L / 2, (m * b) / L / 2, (m * a) / L / 2, (m * a) / L / 2];
    this.staticFz = cornerMass.map((cm) => cm * G);
    const s = p.suspension;
    this.ks = cornerMass.map((cm, k) => cm * (2 * Math.PI * (k < 2 ? s.freqFront : s.freqRear)) ** 2);
    this.kd = cornerMass.map((cm, k) => 2 * s.damping * Math.sqrt(this.ks[k] * cm));
    // Anti-roll bars sized so total roll stiffness gives rollPerG, split by rollDistFront.
    // Axle roll stiffness = track² · (k_spring/2 + k_arb).
    const kRollTotal = (m * p.cgHeight * G) / Math.max(0.05, (p.rollPerG * Math.PI) / 180);
    const t2 = p.track * p.track;
    this.kArb = [
      Math.max(0, (kRollTotal * p.rollDistFront) / t2 - this.ks[0] / 2),
      Math.max(0, (kRollTotal * (1 - p.rollDistFront)) / t2 - this.ks[2] / 2),
    ];
    this.iPitch = 0.2 * m * L * L;
    this.iRoll = 0.15 * m * p.track * p.track;
    this.stops = s.stops ?? BODY_STOPS;
  }

  get speed(): number {
    return Math.hypot(this.vx, this.vy);
  }

  /** Body slip angle β (rad): angle between heading and velocity. */
  get slipAngle(): number {
    return this.speed < 1 ? 0 : Math.atan2(this.vy, Math.abs(this.vx));
  }

  /** World-frame velocity. */
  get velX(): number {
    return this.vx * Math.sin(this.heading) + this.vy * Math.cos(this.heading);
  }
  get velZ(): number {
    return this.vx * Math.cos(this.heading) - this.vy * Math.sin(this.heading);
  }

  setWorldVelocity(vx: number, vz: number): void {
    const s = Math.sin(this.heading);
    const c = Math.cos(this.heading);
    this.vx = vx * s + vz * c;
    this.vy = vx * c - vz * s;
  }

  /** The transfer case is in low range. */
  get lowRange(): boolean {
    return this.gearbox.range > 1;
  }

  /**
   * Puts the transfer case in low (or high) range. It only changes near a
   * standstill (RANGE_SHIFT_SPEED), and a car without a low range stays in
   * high. Returns whether the car is now in the range asked for.
   */
  setLowRange(on: boolean): boolean {
    const range = on ? this.p.lowRange ?? 1 : 1;
    if (range !== this.gearbox.range && this.speed <= RANGE_SHIFT_SPEED) this.gearbox.range = range;
    return this.lowRange === on;
  }

  /** The differential of an axle (0 front, 1 rear) as it works now: the car's, or locked by the driver. */
  axleDiff(axle: 0 | 1): DiffParams {
    if (this.axleShare[axle] === 0) return OPEN;
    if (this.lockers[axle === 0 ? 'front' : 'rear']) return LOCKED;
    return axle === 0 && this.p.drive === 'awd' && this.p.diffFront ? this.p.diffFront : this.p.diff;
  }

  /**
   * Engages the next set of lockers: rear, then front and rear, then none
   * (the centre is left as it is). Returns false on a car whose axles
   * cannot be locked (not a four-wheel drive).
   */
  cycleLockers(): boolean {
    if (this.p.drive !== 'awd') return false;
    const l = this.lockers;
    if (!l.rear) l.rear = true;
    else if (!l.front) l.front = true;
    else l.front = l.rear = false;
    return true;
  }

  /**
   * What the four-wheel drive is doing, for the HUD: the range (4H, 4L)
   * and which axles are locked; null on a two-wheel drive.
   */
  drivetrainLabel(): string | null {
    if (this.p.drive !== 'awd') return null;
    const locked = (['front', 'rear'] as const).filter((_, axle) => this.axleDiff(axle as 0 | 1).type === 'locked');
    return `${this.lowRange ? '4L' : '4H'} · ${locked.length ? locked.join(' + ') + ' locked' : 'open diffs'}`;
  }

  /** The centre differential as it works now (four-wheel drive only, else null). */
  centreDiff(): DiffParams | null {
    if (this.p.drive !== 'awd') return null;
    return this.lockers.centre ? LOCKED : this.p.centreDiff ?? CENTRE_DEFAULT;
  }

  /** Steering lock available at the current speed. */
  steerLock(): number {
    const p = this.p;
    const k = Math.abs(this.vx) / p.steerSpeedRef;
    return Math.max(p.minSteer, p.maxSteer / (1 + k * k));
  }

  /** Average surface speed (ω·r) of the driven wheels. */
  private drivenSpeed(): number {
    const w = this.wheels;
    const [f, r] = this.axleShare;
    const front = (w[0].omega + w[1].omega) / 2;
    const rear = (w[2].omega + w[3].omega) / 2;
    return (front * f + rear * r) * this.p.wheelRadius;
  }

  /** Longitudinal tyre force of wheel k if it spun at omega (uses this step's scratch). */
  private tyreFx(k: number, omega: number): number {
    const vl = this.vl[k];
    const kappa = (omega * this.p.wheelRadius - vl) / Math.max(Math.abs(vl), SLIP_V_MIN);
    return combinedSlip(kappa, this.alpha[k], this.fmax[k], k < 2 ? this.p.front : this.p.rear, this.tf).fx;
  }

  /**
   * Advances both wheels of an axle (indices i, j = left, right) by one
   * implicit step. Linearising the tyre force around the current speed,
   * Fx(ω + Δω) ≈ Fx + J·Δω, backward Euler gives a 2×2 linear system with the
   * differential coupling c·(ωL − ωR). This stays stable even though the
   * tyre is very stiff relative to the tiny wheel inertia.
   */
  private solveAxle(i: number, j: number, torque: number, inertia: number, dt: number, diff: DiffParams): void {
    const p = this.p;
    const R = p.wheelRadius;
    const wi = this.wheels[i];
    const wj = this.wheels[j];
    const eps = 0.05;
    const fi = this.tyreFx(i, wi.omega);
    const fj = this.tyreFx(j, wj.omega);
    const ji = Math.max(0, (this.tyreFx(i, wi.omega + eps) - fi) / eps) * R;
    const jj = Math.max(0, (this.tyreFx(j, wj.omega + eps) - fj) / eps) * R;
    const di = inertia / dt + ji;
    const dj = inertia / dt + jj;
    const ri = torque / 2 - fi * R;
    const rj = torque / 2 - fj * R;
    let c = diff.type === 'locked' ? 2e4 : diff.type === 'lsd' ? 400 : 0;
    const slipW = wi.omega - wj.omega;
    let dwi: number;
    let dwj: number;
    if (c > 0) {
      // [di + c, −c; −c, dj + c] · [Δi, Δj] = [ri − c·slip, rj + c·slip]
      const a11 = di + c, a12 = -c, a22 = dj + c;
      const b1 = ri - c * slipW;
      const b2 = rj + c * slipW;
      const det = a11 * a22 - a12 * a12;
      dwi = (b1 * a22 - a12 * b2) / det;
      dwj = (a11 * b2 - a12 * b1) / det;
      const coupling = c * (wi.omega + dwi - (wj.omega + dwj));
      const cap = diff.type === 'lsd' ? diff.preload + diff.ratio * Math.abs(torque) : Infinity;
      if (Math.abs(coupling) > cap) {
        // Clutch pack slipping: it transfers its maximum torque, no more.
        const tc = Math.sign(coupling) * cap;
        c = 0;
        dwi = (ri - tc) / di;
        dwj = (rj + tc) / dj;
      }
    } else {
      dwi = ri / di;
      dwj = rj / dj;
    }
    wi.omega += dwi;
    wj.omega += dwj;
  }

  /**
   * Centre differential: after each axle has taken its step, the torque the
   * coupling passes from the faster axle to the slower one, solved the same
   * implicit way. A torque T taken from the front and given to the rear
   * changes each wheel by ∓(T/2)·g, g = 1 / (I/dt + R·dFx/dω) its
   * compliance (inertia and the tyre's grip), and each axle's mean speed by
   * ∓T·G, G = (g_left + g_right) / 4: they meet for T = slip / (G_front +
   * G_rear). A limited-slip centre caps it.
   */
  private coupleAxles(diff: DiffParams, torque: number, inertia: [number, number], dt: number): void {
    if (diff.type === 'open') return;
    const R = this.p.wheelRadius;
    const w = this.wheels;
    const g = this.compliance;
    const eps = 0.05;
    for (let k = 0; k < 4; k++) {
      const f = this.tyreFx(k, w[k].omega);
      const jk = Math.max(0, (this.tyreFx(k, w[k].omega + eps) - f) / eps) * R;
      g[k] = 1 / (inertia[k < 2 ? 0 : 1] / dt + jk);
    }
    const slip = (w[0].omega + w[1].omega) / 2 - (w[2].omega + w[3].omega) / 2;
    let t = slip / ((g[0] + g[1]) / 4 + (g[2] + g[3]) / 4);
    if (diff.type === 'lsd') {
      const cap = diff.preload + diff.ratio * Math.abs(torque);
      t = clamp(t, -cap, cap);
    }
    for (let k = 0; k < 4; k++) w[k].omega += (k < 2 ? -t : t) * 0.5 * g[k];
  }

  step(dt: number, c: Controls, assists: Assists): void {
    const p = this.p;
    const m = p.mass;
    const a = p.cgToFront;
    const R = p.wheelRadius;
    const v = this.speed;
    const gb = this.gearbox;

    gb.update(dt, this.drivenSpeed(), c.throttle, c.brake, assists.autoGear, this.vx);
    let throttle = c.throttle;
    let brake = c.brake;
    if (gb.gear < 0) {
      // In reverse the pedals swap, like most driving games.
      throttle = c.brake;
      brake = c.throttle;
    }
    // Moving backwards in a forward gear (or vice versa): throttle also brakes.
    if (gb.gear > 0 && this.vx < -1 && throttle > 0) brake = Math.max(brake, throttle);

    // --- Steering -------------------------------------------------------
    // Angle at which the front axle would roll exactly along its velocity.
    const align = this.vx > 2 ? Math.atan2(this.vy + a * this.r, this.vx) : 0;
    // The speed-dependent lock calms inputs *into* a corner; steering towards
    // the direction of travel (counter-steer) may go as far as needed to
    // catch a slide, like a real driver would.
    const lock = this.steerLock();
    const want = -c.steer;
    const counter = want * align > 0 ? Math.abs(align) * CarPhysics.counterGain * smoothstep(CarPhysics.counterGate[0], CarPhysics.counterGate[1], Math.abs(this.slipAngle)) : 0;
    const geometric = want * (lock + counter);
    // Assisted steering (the approach of gamepad assists such as AC Advanced
    // Gamepad Assist): the input asks for a front slip angle, measured from
    // the front axle's direction of travel, up to just below the tyre's peak.
    // With no input the wheels self-align with the travel direction, like the
    // caster of a real car, which counter-steers a slide automatically. The
    // front tyres can never be overloaded, whatever the speed or the input.
    const help = clamp(assists.help, 0, 1);
    const slipSteer = align + want * peakSlipAngle(p.front) * 0.95;
    const blend = help * smoothstep(3, 9, this.vx);
    let target = lerp(geometric, slipSteer, blend);
    target = clamp(target, -p.maxSteer, p.maxSteer);
    this.steer = approach(this.steer, target, p.steerRate * dt);

    // --- Wheel loads from the suspension -------------------------------------
    this.followRelief(dt);
    const dF = this.suspensionForces();
    for (let k = 0; k < 4; k++) this.load[k] = Math.max(0, this.staticFz[k] + dF[k]);

    // --- Per-wheel kinematics, relaxed slip angle -----------------------------
    const sh = Math.sin(this.heading);
    const ch = Math.cos(this.heading);
    for (let k = 0; k < 4; k++) {
      const front = k < 2;
      const tyre = front ? p.front : p.rear;
      const d = front ? this.steer : 0;
      const cs = Math.cos(d);
      const sn = Math.sin(d);
      const vxw = this.vx - this.r * this.wy[k];
      const vyw = this.vy + this.r * this.wx[k];
      const vl = vxw * cs + vyw * sn;
      const vt = -vxw * sn + vyw * cs;
      this.vl[k] = vl;
      this.vt[k] = vt;
      const target = Math.atan2(vt, Math.max(Math.abs(vl), SLIP_V_MIN));
      // Relaxation: lateral slip builds over a distance σ rolled. The 10 m/s
      // floor keeps it from lagging (and oscillating) at walking pace.
      const kRel = 1 - Math.exp((-dt * (Math.abs(vl) + 10)) / tyre.relax);
      this.alpha[k] += (target - this.alpha[k]) * kRel;
      const load = Math.max(1, this.load[k]);
      this.fmax[k] = effectiveMu(tyre, load) * this.grip[k] * (this.tyres ? this.tyres.grip[k] : 1) * load;
    }

    // --- Engine --------------------------------------------------------------
    const e = p.engine;
    const ratio = gb.ratio;
    const wheelRpm = (Math.abs(this.drivenSpeed()) / R) * Math.abs(ratio) * RPM_PER_RADS;
    // Clutch slip at low speed lets the engine rev above the wheels.
    const launch = e.idleRpm + throttle * (e.redlineRpm * 0.45 - e.idleRpm);
    const clutch = smoothstep(0, 1, wheelRpm / launch);
    const rpm = Math.max(e.idleRpm, wheelRpm, Math.min(launch, e.redlineRpm) * (1 - clutch) + wheelRpm * clutch);
    this.rpm = damp(this.rpm, Math.min(rpm, e.redlineRpm * 1.02), 18, dt);
    let torque = 0;
    if (!gb.shifting) {
      if (throttle > 0.02 && wheelRpm < e.redlineRpm) torque = torqueAt(e.torqueCurve, this.rpm) * throttle * this.tcGain;
      else if (throttle <= 0.02) torque = -e.engineBrake * Math.min(1, wheelRpm / e.redlineRpm);
    }
    this.throttleOut = gb.shifting ? 0 : throttle;
    const wheelTorque = torque * ratio * p.drivetrainEff;
    // The engine's inertia, seen through the gearing, slows wheelspin in low gears.
    const reflected = gb.shifting ? 0 : (p.engineInertia * ratio * ratio * clutch) / 2;

    // --- Wheel spin ----------------------------------------------------------
    for (const axle of [0, 1] as const) {
      const share = this.axleShare[axle];
      const i = axle * 2;
      this.axleInertia[axle] = p.wheelInertia + reflected * share;
      this.solveAxle(i, i + 1, wheelTorque * share, this.axleInertia[axle], dt, this.axleDiff(axle));
    }
    const centre = this.centreDiff();
    if (centre) this.coupleAxles(centre, wheelTorque, this.axleInertia, dt);
    // Brakes and handbrake clamp the wheel speed towards zero: if the torque
    // they can remove this step exceeds the spin, the wheel locks.
    for (let k = 0; k < 4; k++) {
      const front = k < 2;
      const w = this.wheels[k];
      let tb = ((brake * p.brakeForce * (front ? p.brakeBias : 1 - p.brakeBias)) / 2) * R * this.absGain[k];
      if (!front && c.handbrake > 0.5) tb += (p.handbrakeForce / 2) * R;
      const share = this.axleShare[front ? 0 : 1];
      const dw = (tb * dt) / (p.wheelInertia + reflected * share);
      w.omega = Math.abs(w.omega) <= dw ? 0 : w.omega - Math.sign(w.omega) * dw;
    }

    // --- Tyre forces -----------------------------------------------------------
    let fxSum = 0;
    let fySum = 0;
    let mz = 0;
    let drivenSlip = 0;
    for (let k = 0; k < 4; k++) {
      const front = k < 2;
      const tyre = front ? p.front : p.rear;
      const w = this.wheels[k];
      const vl = this.vl[k];
      const kappa = (w.omega * R - vl) / Math.max(Math.abs(vl), SLIP_V_MIN);
      const f = combinedSlip(kappa, this.alpha[k], this.fmax[k], tyre, this.tf);
      const fx = f.fx - clamp(vl / 0.5, -1, 1) * (p.rollingRes + this.drag[k]) * this.load[k] - this.climb[k] * this.load[k];
      const fy = f.fy;
      const d = front ? this.steer : 0;
      const cs = Math.cos(d);
      const sn = Math.sin(d);
      const fxb = fx * cs - fy * sn;
      const fyb = fx * sn + fy * cs;
      fxSum += fxb;
      fySum += fyb;
      mz += this.wx[k] * fyb - this.wy[k] * fxb;

      // ABS: release a wheel heading for lock, reapply when it rolls again.
      if (assists.abs && kappa < -tyre.kappaPeak * 1.4 && Math.abs(vl) > 2) this.absGain[k] = Math.max(0.1, this.absGain[k] - 30 * dt);
      else this.absGain[k] = assists.abs ? Math.min(1, this.absGain[k] + 7 * dt) : 1;
      if (this.axleShare[front ? 0 : 1] > 0 && wheelTorque * Math.sign(gb.ratio) > 0) drivenSlip = Math.max(drivenSlip, kappa * Math.sign(gb.ratio));

      w.fz = this.load[k];
      w.slipAngle = this.alpha[k];
      w.slipRatio = kappa;
      w.locked = w.omega === 0 && Math.abs(vl) > 0.5;
      w.slide = clamp((f.rho - 1) * Math.min(1, v / 4), 0, 2);
      w.usage = f.rho;
      w.wx = this.x + sh * this.wx[k] + ch * this.wy[k];
      w.wz = this.z + ch * this.wx[k] - sh * this.wy[k];
      w.spin += w.omega * dt;

      if (this.tyres) {
        // Heat and wear: the tyre gets its forces and the contact patch's slip velocities.
        const work = this.work;
        work.fx = f.fx;
        work.fy = fy;
        work.slipX = w.omega * R - vl;
        work.slipY = this.vt[k];
        work.load = this.load[k];
        work.speed = vl;
        work.width = tyre.width;
        this.tyres.step(k, work, dt);
      }
    }
    // Traction control trims engine torque when the driven wheels spin past the peak.
    const drivenTyre = this.axleShare[1] > 0 ? p.rear : p.front;
    // Traction control aims at the peak slip. The drift aid instead lets the
    // throttle choose how much wheelspin you want (more throttle, more angle),
    // so a pinned key gives a usable slide rather than a tyre fire.
    let slipTarget = p.tractionControl ? drivenTyre.kappaPeak * 1.25 : Infinity;
    if (p.assist.driftThrottle && help > 0) slipTarget = Math.min(slipTarget, lerp(3, 0.1 + 0.3 * throttle, help));
    if (drivenSlip > slipTarget) this.tcGain = Math.max(0.15, this.tcGain - 12 * dt);
    else this.tcGain = Math.min(1, this.tcGain + 4 * dt);

    // Stability aid: a yaw moment that resists the body slip growing past the
    // mode's comfortable angle (and damps how fast it grows on the way there),
    // like the stability assist of rally and drift games. It never fights a
    // slide that is already recovering faster than the aid would.
    const beta = this.slipAngle;
    const betaRate = (beta - this.prevBeta) / dt;
    this.prevBeta = beta;
    if (help > 0 && v > 5) {
      const st = p.assist;
      const excess = beta - clamp(beta, -st.slipAngle, st.slipAngle);
      const growing = betaRate * Math.sign(beta) > 0 ? 1 : 0;
      const damping = st.damping * betaRate * growing * smoothstep(st.slipAngle * 0.4, st.slipAngle, Math.abs(beta));
      mz += p.inertia * help * (st.stiffness * excess + damping);
    }

    // --- Aero, slope -----------------------------------------------------
    const kd = 0.5 * RHO * p.dragArea * v;
    fxSum -= kd * this.vx + m * G * this.slope;
    fySum -= kd * this.vy;
    // Banking: gravity pulls towards the low side.
    fySum -= m * G * this.bank;

    // --- Chassis integration (body frame, semi-implicit) -------------------
    this.ax = fxSum / m;
    this.ay = fySum / m;
    this.vx += (this.ax + this.vy * this.r) * dt;
    this.vy += (this.ay - this.vx * this.r) * dt;
    this.r += (mz / p.inertia) * dt;

    // Hold still when stopped with brakes on (avoids creeping).
    const holding = (brake > 0.3 || c.handbrake > 0.5) && throttle < 0.05;
    if (this.speed < 0.4 && (holding || (throttle < 0.05 && Math.abs(this.slope) < 0.05 && this.speed < 0.15))) {
      this.vx *= 0.8;
      this.vy *= 0.8;
      this.r *= 0.8;
      for (const w of this.wheels) w.omega *= 0.8;
    }

    this.heading += this.r * dt;
    const s2 = Math.sin(this.heading);
    const c2 = Math.cos(this.heading);
    this.x += (this.vx * s2 + this.vy * c2) * dt;
    this.z += (this.vx * c2 - this.vy * s2) * dt;

    this.axF = damp(this.axF, this.ax, 10, dt);
    this.ayF = damp(this.ayF, this.ay, 10, dt);
    this.integrateBody(dt, dF, 0.5 * RHO * v * v * p.liftArea, v);
  }

  /**
   * Moves each wheel towards the relief under it. The tyre (stiffness kt)
   * and the corner's spring and damper (ks, kd) share the push of the
   * ground: kt·(relief − z) = ks·z + kd·ż, solved implicitly (stable at any
   * step). Its time constant kd / (kt + ks), ~10 ms, is the wheel's: what
   * passes faster is absorbed by the tyre. On a smooth road z stays 0.
   */
  private followRelief(dt: number): void {
    for (let k = 0; k < 4; k++) {
      const z = this.wheelRise[k];
      const kd = this.kd[k];
      const next = (TYRE_RATE * this.relief[k] + (kd / dt) * z) / (TYRE_RATE + this.ks[k] + kd / dt);
      this.riseV[k] = (next - z) / dt;
      this.wheelRise[k] = next;
    }
  }

  /** Spring + damper + anti-roll bar force at each corner (relative to static load). */
  private suspensionForces(): number[] {
    const f = [0, 0, 0, 0];
    const comp = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      // Compression: heave up extends, nose-down pitch compresses the front,
      // leaning right compresses the right side (y < 0), a wheel pushed up compresses its corner.
      comp[k] = -this.heave + this.wx[k] * this.pitch - this.wy[k] * this.roll + this.wheelRise[k];
      const rate = -this.heaveV + this.wx[k] * this.pitchV - this.wy[k] * this.rollV + this.riseV[k];
      f[k] = this.ks[k] * comp[k] + this.kd[k] * rate;
    }
    for (let axle = 0; axle < 2; axle++) {
      const i = axle * 2;
      const bar = this.kArb[axle] * (comp[i] - comp[i + 1]);
      f[i] += bar;
      f[i + 1] -= bar;
    }
    // A wheel cannot pull the ground: clamp at zero total load.
    for (let k = 0; k < 4; k++) f[k] = Math.max(-this.staticFz[k], f[k]);
    return f;
  }

  /**
   * Body dynamics. Accelerating, braking and cornering create pitch and roll
   * moments (m·a·h about the ground); the springs push back. Downforce and
   * the extra normal acceleration of crests/dips (v²·κ_v) load the springs.
   */
  private integrateBody(dt: number, dF: number[], down: number, v: number): void {
    const p = this.p;
    const m = p.mass;
    const a = p.cgToFront;
    const b = p.wheelbase - a;
    const h = p.cgHeight;
    let sumF = 0;
    let pitchM = 0;
    let rollM = 0;
    for (let k = 0; k < 4; k++) {
      sumF += dF[k];
      pitchM -= dF[k] * this.wx[k];
      rollM += dF[k] * this.wy[k];
    }
    // Dip (κ_v > 0) presses the car down, crest lightens it (never below −0.9 g).
    // Cornering into a banked turn also presses the car onto the track (a·tanθ).
    const normal = Math.max(-0.9 * G, v * v * this.vertCurv + Math.max(0, -this.ay * this.bank));
    const downF = down * p.aeroBalance;
    const downR = down * (1 - p.aeroBalance);
    const heaveA = (sumF - down - m * normal) / m;
    const pitchA = (-m * this.ax * h + pitchM + downF * a - downR * b) / this.iPitch;
    const rollA = (m * this.ay * h + rollM) / this.iRoll;
    this.heaveV += heaveA * dt;
    this.pitchV += pitchA * dt;
    this.rollV += rollA * dt;
    this.heave += this.heaveV * dt;
    this.pitch += this.pitchV * dt;
    this.roll += this.rollV * dt;
    // Bump stops (CarParams.suspension.stops).
    const lim = (val: number, max: number, vel: number): [number, number] => (Math.abs(val) > max ? [Math.sign(val) * max, 0] : [val, vel]);
    const st = this.stops;
    [this.heave, this.heaveV] = lim(this.heave, st.heave, this.heaveV);
    [this.pitch, this.pitchV] = lim(this.pitch, st.pitch, this.pitchV);
    [this.roll, this.rollV] = lim(this.roll, st.roll, this.rollV);
  }

  /**
   * Applies a world-space impulse (N·s) at world point (px, pz). Planar
   * convention: offset ρ, torque = ρz·Jx − ρx·Jz (positive = yaw left).
   */
  applyImpulse(jx: number, jz: number, px: number, pz: number): void {
    const vx = this.velX + jx / this.p.mass;
    const vz = this.velZ + jz / this.p.mass;
    this.setWorldVelocity(vx, vz);
    const rx = px - this.x;
    const rz = pz - this.z;
    this.r += (rz * jx - rx * jz) / this.p.inertia;
  }

  /** Velocity of a world point attached to the car. */
  pointVelocity(px: number, pz: number): [number, number] {
    const rx = px - this.x;
    const rz = pz - this.z;
    return [this.velX + this.r * rz, this.velZ - this.r * rx];
  }

  reset(x: number, z: number, heading: number, speed: number): void {
    this.x = x;
    this.z = z;
    this.heading = heading;
    this.vx = speed;
    this.vy = 0;
    this.r = 0;
    this.steer = 0;
    this.axF = this.ayF = this.ax = this.ay = 0;
    this.heave = this.pitch = this.roll = 0;
    this.heaveV = this.pitchV = this.rollV = 0;
    this.alpha.fill(0);
    this.absGain.fill(1);
    this.relief.fill(0);
    this.climb.fill(0);
    this.wheelRise.fill(0);
    this.riseV.fill(0);
    this.prevBeta = 0;
    this.tcGain = 1;
    for (const w of this.wheels) w.omega = speed / this.p.wheelRadius;
  }
}
