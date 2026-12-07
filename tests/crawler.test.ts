import { describe, expect, it } from 'vitest';
import { CarPhysics, type Assists } from '../src/vehicle/carPhysics';
import { crawler } from '../src/modes/crawler';
import { GeomBuilder } from '../src/world/geom';
import { RoadPath } from '../src/world/road';
import { rockQuads } from '../src/world/roadMesh';
import { ROCK_CELL, rockDy, rockIn, rockShape, rockSlope, type Rock } from '../src/world/rocks';

const DT = 1 / 240;
const KMH = 3.6;
const SEED = 12345;
const AIDS: Assists = { abs: true, autoGear: true, help: 0.7 };
const ROCKS = crawler.road.rocks!;
const W = crawler.road.width;
/** Grip of the trail's packed dirt (Player's DIRT). */
const DIRT = 0.82;

function onDirt(low: boolean, slope = 0): CarPhysics {
  const car = new CarPhysics(crawler.car);
  car.reset(0, 0, 0, 0);
  car.grip.fill(DIRT);
  car.setLowRange(low);
  car.slope = slope;
  return car;
}

/** Steps the car with `rock` under its wheels (heading 0: s = z, u = x), like Player does on the trail. */
function overRock(car: CarPhysics, rock: Rock, throttle: number, seconds: number, each?: () => boolean | void): void {
  const dy = (s: number, u: number) => rock.h * rockShape(Math.hypot(s - rock.s, u - rock.u) / rock.r);
  for (let t = 0; t < seconds; t += DT) {
    for (let k = 0; k < 4; k++) {
      const { wz: s, wx: u } = car.wheels[k];
      car.relief[k] = dy(s, u);
      car.climb[k] = (dy(s + 0.05, u) - dy(s - 0.05, u)) / 0.1;
    }
    car.step(DT, { steer: 0, throttle, brake: 0, handbrake: 0 }, AIDS);
    if (each?.()) return;
  }
}

describe('rocks on the trail', () => {
  it('are laid out from the seed, inside the trail, about one every `spacing` metres', () => {
    let count = 0;
    for (let c = 0; c < 5000; c++) {
      const rock = rockIn(SEED, ROCKS, W, c);
      expect(rockIn(SEED, ROCKS, W, c)).toEqual(rock);
      if (!rock) continue;
      count++;
      expect(rock.s).toBeGreaterThanOrEqual(c * ROCK_CELL);
      expect(rock.s).toBeLessThan((c + 1) * ROCK_CELL);
      expect(Math.abs(rock.u) + rock.r * 0.8).toBeLessThanOrEqual(W / 2 + 1e-9);
      expect(rock.h).toBeLessThanOrEqual(ROCKS.height);
      expect(rock.r).toBeLessThanOrEqual(ROCKS.radius);
    }
    const perKm = (count / (5000 * ROCK_CELL)) * 1000;
    expect(perKm).toBeGreaterThan((1000 / ROCKS.spacing) * 0.85);
    expect(perKm).toBeLessThan((1000 / ROCKS.spacing) * 1.15);
  });

  it('stand as high as their top at their centre, slope up towards it and down beyond, and are nothing between them', () => {
    let checked = 0;
    for (let c = 0; c < 400; c++) {
      const rock = rockIn(SEED, ROCKS, W, c);
      if (!rock) continue;
      expect(rockDy(SEED, ROCKS, W, rock.s, rock.u)).toBeGreaterThanOrEqual(rock.h - 1e-9);
      expect(rockSlope(SEED, ROCKS, W, rock.s - rock.r * 0.5, rock.u, 1, 0)).toBeGreaterThan(0);
      expect(rockSlope(SEED, ROCKS, W, rock.s + rock.r * 0.5, rock.u, 1, 0)).toBeLessThan(0);
      checked++;
    }
    expect(checked).toBeGreaterThan(100);
    // Off the trail's edge there are none.
    for (let s = 0; s < 400; s += 0.5) expect(rockDy(SEED, ROCKS, W, s, W / 2 + ROCKS.radius)).toBe(0);
  });

  it('are drawn as high as the wheels feel them, facing up', () => {
    // Drawn in the road's own frame (as on a straight, level road heading +z: x = u, z = s), where the wheels feel them.
    const at = (s: number, u: number, dy: number) => [u, dy, s];
    let worst = 0;
    let faces = 0;
    for (let c = 0; c < 100; c++) {
      const rock = rockIn(SEED, ROCKS, W, c);
      if (!rock) continue;
      const g = new GeomBuilder();
      rockQuads(g, rock, SEED, crawler.road.colors.rock, at);
      const p = g.pos;
      for (let t = 0; t < p.length; t += 9) {
        const ux = p[t + 3] - p[t], uy = p[t + 4] - p[t + 1], uz = p[t + 5] - p[t + 2];
        const vx = p[t + 6] - p[t], vy = p[t + 7] - p[t + 1], vz = p[t + 8] - p[t + 2];
        const ny = uz * vx - ux * vz;
        if (Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx) < 1e-9) continue;
        // Front faces (counter-clockwise seen from above) look up.
        expect(ny).toBeGreaterThan(0);
        faces++;
        // Each corner and the centre of the triangle against what the wheels feel there.
        for (const [a, b, w] of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1 / 3, 1 / 3, 1 / 3]]) {
          const u = a * p[t] + b * p[t + 3] + w * p[t + 6];
          const y = a * p[t + 1] + b * p[t + 4] + w * p[t + 7];
          const s = a * p[t + 2] + b * p[t + 5] + w * p[t + 8];
          worst = Math.max(worst, Math.abs(y - rock.h * rockShape(Math.hypot(s - rock.s, u - rock.u) / rock.r)));
        }
      }
    }
    console.log(`rocks drawn against felt: ${faces} faces, worst gap ${(worst * 100).toFixed(1)} cm`);
    expect(faces).toBeGreaterThan(1000);
    // The rim is tucked 2 cm into the trail; the faces between rings cut the hump's curve by less.
    expect(worst).toBeLessThan(0.025);
  });
});

describe('crawler', () => {
  it("has a trail up to 50 % steep, and climbs its steepest grade from a standstill in either range", () => {
    const road = new RoadPath(SEED, crawler.road);
    road.ensure(20000);
    let steepest = 0;
    for (let s = 0; s < 20000; s += 2) steepest = Math.max(steepest, Math.abs(road.slope(s)));
    expect(steepest).toBeGreaterThan(0.4);
    expect(steepest).toBeLessThan(0.52);
    for (const low of [false, true]) {
      const car = onDirt(low, steepest);
      let lowest = 0;
      for (let i = 0; i < 8 / DT; i++) {
        car.step(DT, { steer: 0, throttle: 1, brake: 0, handbrake: 0 }, AIDS);
        lowest = Math.min(lowest, car.vx);
      }
      console.log(`${(steepest * 100).toFixed(0)} % up on dirt, ${low ? 'low' : 'high'} range: ${(car.vx * KMH).toFixed(0)} km/h after 8 s, never rolling back (${(lowest * KMH).toFixed(2)})`);
      expect(car.vx * KMH).toBeGreaterThan(20);
      expect(lowest).toBeGreaterThan(-0.05);
    }
  });

  it("a rock's face holds back a car rolling into it, and a touch of throttle in low range climbs it at a crawl", () => {
    // Under the left wheels, its foot 0.4 m ahead of the front axle.
    const rock: Rock = { s: 2.4, u: crawler.car.track / 2, r: ROCKS.radius, h: ROCKS.height };
    // Coasting at 6 km/h in high range: the face stops the left front wheel, and the car rolls back.
    const coast = onDirt(false);
    coast.reset(0, 0, 0, 6 / KMH);
    coast.grip.fill(DIRT);
    let furthest = 0;
    overRock(coast, rock, 0, 6, () => void (furthest = Math.max(furthest, coast.z)));
    const front = furthest + crawler.car.cgToFront;
    console.log(`coasting into a ${rock.h * 100} cm rock: the front axle stops ${(rock.s - front).toFixed(2)} m before its top`);
    expect(front).toBeLessThan(rock.s);
    expect(coast.vx).toBeLessThan(0);
    // Without the face's push (the relief only lifting the wheel), it would have rolled on over it.
    const free = onDirt(false);
    free.reset(0, 0, 0, 6 / KMH);
    free.grip.fill(DIRT);
    const step = free.step.bind(free);
    free.step = (dt, c, a) => {
      free.climb.fill(0);
      step(dt, c, a);
    };
    overRock(free, rock, 0, 6);
    expect(free.z + crawler.car.cgToFront).toBeGreaterThan(rock.s + rock.r);
    // Low range, 5 % throttle, from a standstill: over it with both axles, at a walk.
    const crawl = onDirt(true);
    let top = 0;
    let time = 0;
    overRock(crawl, rock, 0.05, 15, () => {
      time += DT;
      if (crawl.z + crawler.car.cgToFront > rock.s - rock.r && crawl.z - (crawler.car.wheelbase - crawler.car.cgToFront) < rock.s + rock.r) top = Math.max(top, crawl.vx);
      return crawl.z - (crawler.car.wheelbase - crawler.car.cgToFront) > rock.s + rock.r;
    });
    console.log(`low range, 5 % throttle: over the rock in ${time.toFixed(1)} s, at most ${(top * KMH).toFixed(1)} km/h on it`);
    expect(time).toBeLessThan(10);
    expect(top * KMH).toBeLessThan(8);
  });

  it('lockers pull it out of a cross-axle ditch that it barely crawls out of on open differentials', () => {
    const run = (lock: boolean) => {
      const car = onDirt(true, 0.25);
      if (lock) car.lockers.front = car.lockers.rear = true;
      // Front left and rear right up on rocks: the other two wheels go light.
      car.relief[0] = car.relief[3] = 0.3;
      for (let i = 0; i < 6 / DT; i++) car.step(DT, { steer: 0, throttle: 1, brake: 0, handbrake: 0 }, AIDS);
      return { v: car.vx * KMH, light: Math.min(...car.wheels.map((w) => w.fz)) };
    };
    const open = run(false);
    const locked = run(true);
    console.log(`crossed up 25 % uphill, low range, 6 s: open ${open.v.toFixed(1)} km/h, lockers ${locked.v.toFixed(1)} km/h (lightest wheel ${open.light.toFixed(0)} N)`);
    expect(open.light).toBeLessThan(500);
    expect(open.v).toBeLessThan(6);
    expect(locked.v).toBeGreaterThan(20);
  });

  it('the lockers key goes rear, front and rear, then open, and the HUD says what the drive is doing', () => {
    const car = onDirt(true);
    expect(car.drivetrainLabel()).toBe('4L · open diffs');
    expect(car.cycleLockers()).toBe(true);
    expect(car.drivetrainLabel()).toBe('4L · rear locked');
    car.cycleLockers();
    expect(car.drivetrainLabel()).toBe('4L · front + rear locked');
    car.cycleLockers();
    expect(car.drivetrainLabel()).toBe('4L · open diffs');
    // The centre stays locked throughout, as the part-time transfer case has it.
    expect(car.centreDiff()?.type).toBe('locked');
    const road = new CarPhysics({ ...crawler.car, drive: 'rwd' });
    expect(road.cycleLockers()).toBe(false);
    expect(road.drivetrainLabel()).toBeNull();
  });
});
