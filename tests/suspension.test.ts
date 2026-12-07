import { describe, expect, it } from 'vitest';
import { BODY_STOPS, CarPhysics, type Assists } from '../src/vehicle/carPhysics';
import { drift } from '../src/modes/drift';
import type { BodyStops, CarParams } from '../src/modes/types';

const DT = 1 / 240;
const deg = (r: number) => (r * 180) / Math.PI;
const NO_AIDS: Assists = { abs: true, autoGear: true, help: 0 };
const LOOSE: BodyStops = { heave: 0.3, pitch: 0.3, roll: 0.3 };

/** A soft off-roader: 2 t, a high centre of gravity, low ride frequencies, lots of roll. */
const soft: CarParams = {
  ...drift.car,
  mass: 2000,
  inertia: 3200,
  wheelbase: 2.5,
  cgToFront: 1.2,
  track: 1.7,
  cgHeight: 0.7,
  rollPerG: 15,
  rollDistFront: 0.5,
  suspension: { freqFront: 1.1, freqRear: 1.2, damping: 0.45 },
};

const withStops = (p: CarParams, stops?: BodyStops): CarParams => ({ ...p, suspension: { ...p.suspension, stops } });

/** Lets the car settle at rest, brakes on, with this relief under its wheels (FL, FR, RL, RR). */
function settle(p: CarParams, relief: number[], seconds = 4): CarPhysics {
  const car = new CarPhysics(p);
  car.reset(0, 0, 0, 0);
  relief.forEach((r, k) => (car.relief[k] = r));
  for (let i = 0; i < seconds / DT; i++) car.step(DT, { steer: 0, throttle: 0, brake: 1, handbrake: 0 }, NO_AIDS);
  return car;
}

/** A hard corner at a held 16 m/s for six seconds (~0.85 g); returns the largest roll (rad). */
function corner(p: CarParams): number {
  const car = new CarPhysics(p);
  car.reset(0, 0, 0, 16);
  let roll = 0;
  for (let i = 0; i < 6 / DT; i++) {
    car.step(DT, { steer: 0.2, throttle: Math.min(1, Math.max(0, (16 - car.vx) * 0.5 + 0.3)), brake: 0, handbrake: 0 }, NO_AIDS);
    roll = Math.max(roll, Math.abs(car.roll));
  }
  return roll;
}

describe('body stops', () => {
  it("default to a road car's, as before", () => {
    const plain = corner(drift.car);
    const explicit = corner(withStops(drift.car, { ...BODY_STOPS }));
    expect(explicit).toBe(plain);
    expect(BODY_STOPS).toEqual({ heave: 0.12, pitch: 0.1, roll: 0.14 });
  });

  it("let a soft car roll as far as its springs ask, past a road car's 8°", () => {
    const road = corner(soft);
    const loose = corner(withStops(soft, LOOSE));
    console.log(`soft car in a hard corner: max roll ${deg(road).toFixed(1)}° on a road car's stops, ${deg(loose).toFixed(1)}° on its own`);
    expect(road).toBeCloseTo(BODY_STOPS.roll, 6);
    expect(deg(loose)).toBeGreaterThan(deg(BODY_STOPS.roll) + 1);
    expect(loose).toBeLessThan(LOOSE.roll);
  });

  it("let the body rise more than 12 cm when the front wheels climb a 30 cm step", () => {
    const step = [0.3, 0.3, 0, 0];
    const road = settle(soft, step);
    const loose = settle(withStops(soft, LOOSE), step);
    console.log(`front wheels on a 30 cm step: heave ${(road.heave * 100).toFixed(1)} cm on a road car's stops, ${(loose.heave * 100).toFixed(1)} cm on its own; pitch ${deg(loose.pitch).toFixed(1)}°`);
    expect(road.heave).toBeCloseTo(BODY_STOPS.heave, 6);
    expect(loose.heave).toBeGreaterThan(0.13);
    expect(loose.heave).toBeLessThan(LOOSE.heave);
    // Nose up, and the front wheels carry more than their static share of the weight.
    expect(loose.pitch).toBeLessThan(0);
    const front = loose.wheels[0].fz + loose.wheels[1].fz;
    expect(front / (soft.mass * 9.81)).toBeGreaterThan((soft.wheelbase - soft.cgToFront) / soft.wheelbase);
  });
});
