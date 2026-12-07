import { describe, expect, it } from 'vitest';
import { CarPhysics, RANGE_SHIFT_SPEED, type Assists, type Controls } from '../src/vehicle/carPhysics';
import { drift } from '../src/modes/drift';
import type { CarParams } from '../src/modes/types';

const DT = 1 / 240;
const KMH = 3.6;

/**
 * A part-time off-roader built for these tests: 2 t, 35-inch tyres, a
 * torquey engine, four short gears and a 2.72:1 low range, open
 * differentials everywhere unless a test locks them.
 */
const offRoader: CarParams = {
  ...drift.car,
  mass: 2000,
  inertia: 3200,
  wheelbase: 2.5,
  cgToFront: 1.2,
  track: 1.7,
  cgHeight: 0.7,
  wheelRadius: 0.44,
  front: { ...drift.car.front, mu: 1.0, nominalLoad: 5300 },
  rear: { ...drift.car.front, mu: 1.0, nominalLoad: 4500 },
  engine: { ...drift.car.engine, torqueCurve: [[800, 380], [2000, 520], [3500, 500], [5000, 380]], idleRpm: 750, redlineRpm: 5200 },
  gears: [4.0, 2.4, 1.5, 1.0],
  reverseRatio: 3.6,
  finalDrive: 4.1,
  upshiftRpm: 4600,
  downshiftRpm: 1600,
  drive: 'awd',
  diff: { type: 'open', preload: 0, ratio: 0 },
  centreDiff: { type: 'open', preload: 0, ratio: 0, split: 0.5 },
  lowRange: 2.72,
  tractionControl: false,
  assist: { slipAngle: 0.2, stiffness: 20, damping: 2, driftThrottle: false },
};

const NO_AIDS: Assists = { abs: true, autoGear: true, help: 0 };

/** Full throttle, straight ahead, for `seconds`; returns the speed reached (m/s, negative = rolling back). */
function climb(car: CarPhysics, seconds: number, ctl: Partial<Controls> = {}): number {
  for (let i = 0; i < seconds / DT; i++) car.step(DT, { steer: 0, throttle: 1, brake: 0, handbrake: 0, ...ctl }, NO_AIDS);
  return car.vx;
}

/** A car at rest on a slope (dy/ds), with per-wheel grip (FL, FR, RL, RR). */
function onSlope(p: CarParams, slope: number, grip = [1, 1, 1, 1]): CarPhysics {
  const car = new CarPhysics(p);
  car.reset(0, 0, 0, 0);
  car.slope = slope;
  grip.forEach((g, k) => (car.grip[k] = g));
  return car;
}

describe('four-wheel drive', () => {
  it('without a centre differential given, splits the torque 40 / 60 with no coupling, as before', () => {
    const plain = new CarPhysics({ ...offRoader, centreDiff: undefined });
    const explicit = new CarPhysics({ ...offRoader, centreDiff: { type: 'open', preload: 0, ratio: 0, split: 0.4 } });
    for (const car of [plain, explicit]) car.reset(0, 0, 0, 0);
    const a = climb(plain, 3);
    const b = climb(explicit, 3);
    expect(a).toBe(b);
    expect(plain.centreDiff()).toMatchObject({ type: 'open' });
  });

  it('low range multiplies every gear, reverse included, and the revs at a given speed', () => {
    const car = new CarPhysics(offRoader);
    car.reset(0, 0, 0, 0);
    const gb = car.gearbox;
    const high = gb.ratio;
    const highRpm = gb.rpmInGear(3, 1);
    expect(car.setLowRange(true)).toBe(true);
    expect(car.lowRange).toBe(true);
    expect(gb.ratio).toBeCloseTo(high * 2.72, 6);
    expect(gb.rpmInGear(3, 1)).toBeCloseTo(highRpm * 2.72, 3);
    gb.gear = -1;
    expect(gb.ratio).toBeCloseTo(-offRoader.reverseRatio * offRoader.finalDrive * 2.72, 6);
  });

  it('changes range only at a crawl, and a car without a low range stays in high', () => {
    const car = new CarPhysics(offRoader);
    car.reset(0, 0, 0, 5);
    expect(car.setLowRange(true)).toBe(false);
    expect(car.lowRange).toBe(false);
    car.reset(0, 0, 0, RANGE_SHIFT_SPEED * 0.9);
    expect(car.setLowRange(true)).toBe(true);
    car.reset(0, 0, 0, 5);
    expect(car.setLowRange(false)).toBe(false);
    expect(car.lowRange).toBe(true);
    const road = new CarPhysics(drift.car);
    road.reset(0, 0, 0, 0);
    const ratio = road.gearbox.ratio;
    expect(road.setLowRange(true)).toBe(false);
    expect(road.gearbox.ratio).toBe(ratio);
  });

  it('in low range, engine braking holds a steep descent at a crawl; in high range the car runs away', () => {
    const p: CarParams = { ...offRoader, engine: { ...offRoader.engine, engineBrake: 120 } };
    const coast = (low: boolean) => {
      const car = onSlope(p, -0.3);
      car.setLowRange(low);
      car.reset(0, 0, 0, 1);
      car.slope = -0.3;
      let top = 0;
      for (let i = 0; i < 10 / DT; i++) {
        car.step(DT, { steer: 0, throttle: 0, brake: 0, handbrake: 0 }, { ...NO_AIDS, autoGear: false });
        top = Math.max(top, car.vx);
      }
      return { top: top * KMH, end: car.vx * KMH };
    };
    const low = coast(true);
    const high = coast(false);
    console.log(`30 % descent on engine braking, first gear: low range ${low.end.toFixed(1)} km/h (top ${low.top.toFixed(1)}), high ${high.end.toFixed(1)} km/h`);
    expect(low.top).toBeLessThan(15);
    expect(Math.abs(low.end - low.top)).toBeLessThan(1);
    expect(high.end).toBeGreaterThan(40);
  });

  it('the front axle takes `diffFront`, the rear `diff`, and a locker locks either', () => {
    const p: CarParams = { ...offRoader, diffFront: { type: 'open', preload: 0, ratio: 0 }, diff: { type: 'lsd', preload: 100, ratio: 0.4 } };
    const car = new CarPhysics(p);
    expect(car.axleDiff(0).type).toBe('open');
    expect(car.axleDiff(1).type).toBe('lsd');
    car.lockers.front = true;
    expect(car.axleDiff(0).type).toBe('locked');
    expect(car.axleDiff(1).type).toBe('lsd');
    car.lockers.centre = true;
    expect(car.centreDiff()?.type).toBe('locked');
    // A two-wheel drive has no centre differential, and its undriven axle no locker.
    const rwd = new CarPhysics(drift.car);
    rwd.lockers.front = rwd.lockers.centre = true;
    expect(rwd.centreDiff()).toBeNull();
    expect(rwd.axleDiff(0).type).toBe('open');
  });

  it('axle lockers climb a split-grip slope that open differentials slide back down', () => {
    // Left wheels on ice, right ones on rock, 20 % up, low range.
    const split = [0.1, 1, 0.1, 1];
    const run = (lock: boolean, p = offRoader) => {
      const car = onSlope(p, 0.2, split);
      car.setLowRange(true);
      car.lockers.front = car.lockers.rear = lock;
      return climb(car, 6) * KMH;
    };
    const open = run(false);
    const locked = run(true);
    const lsd = run(false, { ...offRoader, diff: { type: 'lsd', preload: 200, ratio: 0.5 } });
    console.log(`split grip, 20 % up, after 6 s: open ${open.toFixed(1)} km/h, limited slip ${lsd.toFixed(1)}, lockers ${locked.toFixed(1)}`);
    expect(open).toBeLessThan(0);
    expect(locked).toBeGreaterThan(5);
    expect(lsd).toBeGreaterThan(3);
  });

  it('a locked centre differential climbs with the front axle on ice; an open one spins the front and rolls back', () => {
    const ice = [0.05, 0.05, 1, 1];
    const run = (p: CarParams, lock: boolean) => {
      const car = onSlope(p, 0.2, ice);
      car.setLowRange(true);
      car.lockers.centre = lock;
      const v = climb(car, 6) * KMH;
      return { v, front: (car.wheels[0].omega + car.wheels[1].omega) / 2, rear: (car.wheels[2].omega + car.wheels[3].omega) / 2 };
    };
    const open = run(offRoader, false);
    const locked = run(offRoader, true);
    const lsd = run({ ...offRoader, centreDiff: { type: 'lsd', preload: 300, ratio: 0.5, split: 0.5 } }, false);
    console.log(`front on ice, 20 % up, after 6 s: open centre ${open.v.toFixed(1)} km/h (front ${open.front.toFixed(0)} rad/s, rear ${open.rear.toFixed(0)}), limited slip ${lsd.v.toFixed(1)}, locked ${locked.v.toFixed(1)}`);
    expect(open.v).toBeLessThan(0);
    expect(open.front).toBeGreaterThan(50);
    expect(locked.v).toBeGreaterThan(10);
    expect(Math.abs(locked.front - locked.rear)).toBeLessThan(0.5);
    expect(lsd.v).toBeGreaterThan(10);
  });
});

