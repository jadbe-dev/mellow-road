import { hash1 } from '../core/rng';

/** Rocks strewn on a dirt trail (RoadParams.rocks). */
export interface RockParams {
  /** Mean distance between two rocks along the trail (m). */
  spacing: number;
  /** Tallest rock (m above the trail). */
  height: number;
  /** Widest rock's radius on the ground (m). */
  radius: number;
}

/** One rock: a smooth hump centred at (s, u) on the trail, radius r and height h. */
export interface Rock {
  s: number;
  u: number;
  r: number;
  h: number;
}

/** Length of trail (m) that holds at most one rock. */
export const ROCK_CELL = 4;

/**
 * Shape of a rock, 1 at its top, 0 at its rim (d = distance from its centre
 * over its radius): (1 − d²)², a hump with no edge, so a wheel rolls up and
 * over it, and the mesh draws it with the same heights.
 */
export function rockShape(d: number): number {
  if (d >= 1) return 0;
  const q = 1 - d * d;
  return q * q;
}

/**
 * The rock of cell c (trail between c·ROCK_CELL and (c + 1)·ROCK_CELL), or
 * null: deterministic from the seed, so the mesh and the wheels see the
 * same ones. Rocks stay on a trail `width` wide, their whole footprint on it.
 */
export function rockIn(seed: number, p: RockParams, width: number, c: number): Rock | null {
  if (hash1(seed + 71, c) >= ROCK_CELL / p.spacing) return null;
  // Smaller rocks are commoner than big ones.
  const size = 0.35 + 0.65 * hash1(seed + 73, c) ** 1.5;
  const r = p.radius * (0.55 + 0.45 * size);
  const h = p.height * size;
  const room = Math.max(0, width / 2 - r * 0.8);
  return {
    s: (c + 0.15 + 0.7 * hash1(seed + 79, c)) * ROCK_CELL,
    u: (hash1(seed + 83, c) * 2 - 1) * room,
    r,
    h,
  };
}

/**
 * Height of the rocks above the trail at (s, u): the tallest one there
 * where two of them overlap. 0 between them.
 */
export function rockDy(seed: number, p: RockParams, width: number, s: number, u: number): number {
  let top = 0;
  const c0 = Math.floor((s - p.radius) / ROCK_CELL);
  const c1 = Math.floor((s + p.radius) / ROCK_CELL);
  for (let c = c0; c <= c1; c++) {
    const rock = rockIn(seed, p, width, c);
    if (!rock) continue;
    const d = Math.hypot(s - rock.s, u - rock.u) / rock.r;
    if (d < 1) top = Math.max(top, rock.h * rockShape(d));
  }
  return top;
}

/**
 * Slope of the rocks (dy per metre) at (s, u) in a direction (ds, du) of
 * unit length: > 0 when a wheel going that way climbs a rock's face.
 */
export function rockSlope(seed: number, p: RockParams, width: number, s: number, u: number, ds: number, du: number): number {
  const e = 0.05;
  return (rockDy(seed, p, width, s + ds * e, u + du * e) - rockDy(seed, p, width, s - ds * e, u - du * e)) / (2 * e);
}
