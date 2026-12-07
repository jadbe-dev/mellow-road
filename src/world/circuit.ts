import { lerp, smoothstep } from '../core/math';
import type { RoadParams } from '../modes/types';
import type { CircuitData } from './circuitData';
import { ELEVATION, type ElevationData } from './circuitElevation';
import { DS } from './road';

/**
 * One lap of a closed circuit, resampled every DS metres. Index 0 is the
 * start/finish line. Headings are unwrapped along the lap; `turn` is the
 * total heading change over one lap (±2π, or 0 for a figure-of-eight).
 */
export interface CircuitLap {
  n: number;
  xs: Float64Array;
  zs: Float64Array;
  ys: Float64Array;
  hs: Float64Array;
  turn: number;
  /** Smoothed curvature dh/ds (1/m), positive when turning left (towards +u). */
  kappa: Float64Array;
  /** Sample index pairs where the lap crosses itself (the second one is the bridge). */
  crossings: [number, number][];
  /** Real landscape around the circuit (null without elevation data). */
  ground: GroundGrid | null;
  /** Cross slope dy/du of the track surface (banked corners), positive when the left side is higher. */
  bank: Float64Array;
}

/** Regular height grid: h[j·nx + i] at (x0 + i·step, z0 + j·step). */
export interface HeightGrid {
  x0: number;
  z0: number;
  step: number;
  nx: number;
  nz: number;
  h: Float32Array;
}

/** Land around a circuit, in the lap's frame (lowest point of the track = 0). */
export interface GroundGrid {
  /** 150 m grid reaching 1.2 km beyond the circuit. */
  coarse: HeightGrid;
  /** 40 m grid close to the track (coastal circuits), blended into the coarse one at its edges. */
  fine: HeightGrid | null;
  /** Sea level for coastal circuits (open water below it), else -Infinity. */
  water: number;
}

/** Bilinear height, clamped to the grid edges. */
function sampleGrid(g: HeightGrid, x: number, z: number): number {
  const fi = Math.min(Math.max((x - g.x0) / g.step, 0), g.nx - 1.0001);
  const fj = Math.min(Math.max((z - g.z0) / g.step, 0), g.nz - 1.0001);
  const i = Math.floor(fi), j = Math.floor(fj);
  const s = fi - i, t = fj - j;
  const k = j * g.nx + i;
  const h = g.h;
  return (h[k] * (1 - s) + h[k + 1] * s) * (1 - t) + (h[k + g.nx] * (1 - s) + h[k + g.nx + 1] * s) * t;
}

export function groundHeight(g: GroundGrid, x: number, z: number): number {
  const coarse = sampleGrid(g.coarse, x, z);
  const f = g.fine;
  if (!f) return coarse;
  // Distance inside the fine grid, in its cells: blend over the outer three.
  const inside = Math.min((x - f.x0) / f.step, (z - f.z0) / f.step, f.nx - 1 - (x - f.x0) / f.step, f.nz - 1 - (z - f.z0) / f.step);
  if (inside <= 0) return coarse;
  return lerp(coarse, sampleGrid(f, x, z), smoothstep(0, 3, inside));
}

/** Steepest grade kept on a circuit (Eau Rouge / Raidillon is about 18 %). */
const MAX_GRADE = 0.18;

/**
 * Banked corners: [from, to] as lap fractions from the line, and the bank
 * angle (degrees). The outside of the corner is the high side.
 */
const BANKS: Record<string, [number, number, number][]> = {
  // Zandvoort: Hugenholtzbocht (19°) and Arie Luyendykbocht onto the main straight (18°).
  'nl-1948': [
    [0.2, 0.233, 19],
    [0.871, 0.934, 18],
  ],
  // Indianapolis: the oval's turn 1, taken backwards onto the front straight (9°).
  'us-1909': [[0.829, 0.914, 9]],
};
/** Length over which the banking builds up and fades (m). */
const BANK_RAMP = 40;

/**
 * Wider bump removal (opening radius, in 20 m profile samples) where the DEM sees a
 * structure over the track: Monaco's Sainte-Dévote, in a narrow built-up valley with a bridge.
 */
const OPENING: Record<string, number> = { 'mc-1929': 8 };

/**
 * Circuits on flat ground (reclaimed land, parks in flat cities, islands)
 * lined with trees or buildings long enough to fool the usual filters: their
 * profile gets a much wider opening (≈ 800 m).
 */
const FLAT_SITES = new Set(['sg-2008', 'mx-1962', 'ar-1952', 'ca-1978', 'au-1953', 'us-1909', 'us-2022']);

/**
 * Stretches (lap fractions from the line) where the DEM sees what is above
 * the track rather than the track: replaced by a straight ramp.
 */
const TUNNELS: Record<string, [number, number][]> = {
  // Monaco: the tunnel under the Fairmont hotel, from Portier to the harbour chicane.
  'mc-1929': [[0.44, 0.64]],
};

/** Circuits by the sea, with its level (m): the land at that level is drawn as water. The Caspian is 28 m below the ocean. */
const SEA_LEVEL: Record<string, number> = {
  'mc-1929': 0,
  'az-2016': -28,
  'ae-2009': 0,
  'sg-2008': 0,
  'sa-2021': 0,
  'ru-2014': 0,
  'nl-1948': 0,
  'br-1977': 0,
  'au-1953': 0,
};

/** Height of a bridge where the track crosses itself (m). */
const BRIDGE = 8;
const BRIDGE_FLAT = 30;
const BRIDGE_RAMP = 220;

/** Closed centripetal Catmull-Rom through the polyline, sampled roughly every `step` metres. */
function spline(px: number[], pz: number[], step: number): [number[], number[]] {
  const n = px.length;
  const ox: number[] = [];
  const oz: number[] = [];
  for (let i = 0; i < n; i++) {
    const i0 = (i - 1 + n) % n, i2 = (i + 1) % n, i3 = (i + 2) % n;
    const P = [i0, i, i2, i3].map((k) => [px[k], pz[k]]);
    const t = [0];
    for (let k = 1; k < 4; k++) t.push(t[k - 1] + Math.max(1e-3, Math.sqrt(Math.hypot(P[k][0] - P[k - 1][0], P[k][1] - P[k - 1][1]))));
    const seg = Math.hypot(P[2][0] - P[1][0], P[2][1] - P[1][1]);
    const m = Math.max(1, Math.ceil(seg / step));
    for (let j = 0; j < m; j++) {
      const u = t[1] + ((t[2] - t[1]) * j) / m;
      const out = [0, 0];
      for (let d = 0; d < 2; d++) {
        const lerp = (a: number, b: number, ta: number, tb: number) => ((tb - u) * a + (u - ta) * b) / (tb - ta);
        const a1 = lerp(P[0][d], P[1][d], t[0], t[1]);
        const a2 = lerp(P[1][d], P[2][d], t[1], t[2]);
        const a3 = lerp(P[2][d], P[3][d], t[2], t[3]);
        const b1 = lerp(a1, a2, t[0], t[2]);
        const b2 = lerp(a2, a3, t[1], t[3]);
        out[d] = lerp(b1, b2, t[1], t[2]);
      }
      ox.push(out[0]);
      oz.push(out[1]);
    }
  }
  return [ox, oz];
}

/** Resamples a closed polyline into `n` points evenly spaced in arc length, starting at point 0. */
function resample(px: number[], pz: number[], n: number): [Float64Array, Float64Array] {
  const m = px.length;
  const cum = new Float64Array(m + 1);
  for (let i = 0; i < m; i++) cum[i + 1] = cum[i] + Math.hypot(px[(i + 1) % m] - px[i], pz[(i + 1) % m] - pz[i]);
  const L = cum[m];
  const xs = new Float64Array(n);
  const zs = new Float64Array(n);
  let j = 0;
  for (let k = 0; k < n; k++) {
    const s = (L * k) / n;
    while (cum[j + 1] < s) j++;
    const t = (s - cum[j]) / Math.max(1e-9, cum[j + 1] - cum[j]);
    const b = (j + 1) % m;
    xs[k] = px[j] + (px[b] - px[j]) * t;
    zs[k] = pz[j] + (pz[b] - pz[j]) * t;
  }
  return [xs, zs];
}

/** Gaussian smoothing over a closed loop (sigma in samples). */
function smoothLoop(v: Float64Array, sigma: number): Float64Array {
  const n = v.length;
  const r = Math.ceil(sigma * 3);
  const w: number[] = [];
  let sum = 0;
  for (let k = -r; k <= r; k++) {
    const g = Math.exp(-(k * k) / (2 * sigma * sigma));
    w.push(g);
    sum += g;
  }
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let a = 0;
    for (let k = -r; k <= r; k++) a += v[(i + k + n) % n] * w[k + r];
    out[i] = a / sum;
  }
  return out;
}

/** Running median over a closed loop (removes buildings and bridges the DEM sees on the track). */
function medianLoop(v: Float64Array, r: number): Float64Array {
  const n = v.length;
  const out = new Float64Array(n);
  const win: number[] = [];
  for (let i = 0; i < n; i++) {
    win.length = 0;
    for (let k = -r; k <= r; k++) win.push(v[(i + k + n) % n]);
    win.sort((a, b) => a - b);
    out[i] = win[r];
  }
  return out;
}

/** Morphological opening over a closed loop: removes bumps narrower than 2r + 1 samples, keeps wider hills. */
function openLoop(v: Float64Array, r: number): Float64Array {
  const n = v.length;
  const pass = (src: Float64Array, pick: (a: number, b: number) => number) =>
    Float64Array.from({ length: n }, (_, i) => {
      let m = src[i];
      for (let k = -r; k <= r; k++) m = pick(m, src[(i + k + n) % n]);
      return m;
    });
  return pass(pass(v, Math.min), Math.max);
}

/** Limits the grade between neighbouring samples, going round the loop until it settles. */
function limitGrade(v: Float64Array, step: number, grade: number): void {
  const n = v.length;
  const d = step * grade;
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      const p = v[(i - 1 + n) % n];
      const c = Math.min(Math.max(v[i], p - d), p + d);
      if (c !== v[i]) changed = true;
      v[i] = c;
    }
    for (let i = n - 1; i >= 0; i--) {
      const p = v[(i + 1) % n];
      v[i] = Math.min(Math.max(v[i], p - d), p + d);
    }
    if (!changed) break;
  }
}

/**
 * Track elevation for each lap sample. The DEM profile is filtered (opening,
 * median, then Gaussian) to keep the real hills and drop survey noise, mapped onto
 * the lap by arc-length fraction, then smoothed again so crests and dips
 * stay drivable.
 */
function trackProfile(e: ElevationData, n: number, startFrac: number, tunnels: [number, number][], opening: number): Float64Array {
  const K = e.track.length;
  // Buildings beside a street circuit are bumps on top of the ground: shave them first.
  const prof = smoothLoop(medianLoop(openLoop(Float64Array.from(e.track), opening), 4), 2);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let f = (i / n + startFrac) % 1;
    if (f < 0) f += 1;
    const x = f * K;
    const a = Math.floor(x) % K;
    ys[i] = prof[a] + (prof[(a + 1) % K] - prof[a]) * (x - Math.floor(x));
  }
  for (const [f0, f1] of tunnels) {
    const a = Math.floor(f0 * n), b = Math.floor(f1 * n);
    for (let i = a + 1; i < b; i++) ys[i] = ys[a] + ((ys[b] - ys[a]) * (i - a)) / (b - a);
  }
  const out = smoothLoop(ys, 12);
  limitGrade(out, DS, MAX_GRADE);
  return out;
}

/** Shaves buildings and trees off a DEM grid: morphological opening over (2r + 1)² cells. */
function openGrid(src: { x0: number; z0: number; step: number; nx: number; nz: number; grid: number[] }, r: number): HeightGrid {
  const { nx, nz } = src;
  const filter = (a: Float32Array, pick: (u: number, v: number) => number) => {
    const out = new Float32Array(a.length);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        let v = a[j * nx + i];
        for (let dj = -r; dj <= r; dj++) {
          for (let di = -r; di <= r; di++) {
            const ii = i + di, jj = j + dj;
            if (ii >= 0 && jj >= 0 && ii < nx && jj < nz) v = pick(v, a[jj * nx + ii]);
          }
        }
        out[j * nx + i] = v;
      }
    }
    return out;
  };
  const h = filter(filter(Float32Array.from(src.grid), Math.min), Math.max);
  return { x0: src.x0, z0: src.z0, step: src.step, nx, nz, h };
}

/** Land around the circuit, in absolute metres (shifted to the lap's reference afterwards). */
function groundGrid(e: ElevationData, sea: number | undefined, r: number): GroundGrid {
  return {
    coarse: openGrid(e, r),
    fine: e.detail ? openGrid(e.detail, 1) : null,
    water: sea === undefined ? -Infinity : sea + 0.8,
  };
}

const loopLength = (xs: Float64Array, zs: Float64Array): number => {
  let L = 0;
  for (let i = 0; i < xs.length; i++) {
    const j = (i + 1) % xs.length;
    L += Math.hypot(xs[j] - xs[i], zs[j] - zs[i]);
  }
  return L;
};

/** Finds where the lap crosses itself (segment intersections far apart along the lap). */
function findCrossings(xs: Float64Array, zs: Float64Array): [number, number][] {
  const n = xs.length;
  const CELL = 16;
  const grid = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const key = `${Math.floor(xs[i] / CELL)},${Math.floor(zs[i] / CELL)}`;
    let c = grid.get(key);
    if (!c) grid.set(key, (c = []));
    c.push(i);
  }
  const found: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const i1 = (i + 1) % n;
    const cx = Math.floor(xs[i] / CELL), cz = Math.floor(zs[i] / CELL);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gz = cz - 1; gz <= cz + 1; gz++) {
        for (const j of grid.get(`${gx},${gz}`) ?? []) {
          const gap = Math.min(Math.abs(j - i), n - Math.abs(j - i));
          if (j <= i || gap < 50) continue;
          const j1 = (j + 1) % n;
          const d1x = xs[i1] - xs[i], d1z = zs[i1] - zs[i];
          const d2x = xs[j1] - xs[j], d2z = zs[j1] - zs[j];
          const den = d1x * d2z - d1z * d2x;
          if (Math.abs(den) < 1e-9) continue;
          const ex = xs[j] - xs[i], ez = zs[j] - zs[i];
          const t = (ex * d2z - ez * d2x) / den;
          const u = (ex * d1z - ez * d1x) / den;
          if (t >= 0 && t < 1 && u >= 0 && u < 1 && !found.some(([a, b]) => Math.abs(a - i) < 50 && Math.abs(b - j) < 50)) found.push([i, j]);
        }
      }
    }
  }
  return found;
}

/**
 * Turns a coarse surveyed centreline into a drivable lap: spline through
 * the points, smooth away survey kinks, then resample so the lap is exactly
 * n·DS long (the shape is scaled by well under 1 %).
 */
export function buildLap(data: CircuitData): CircuitLap {
  const px: number[] = [];
  const pz: number[] = [];
  for (let i = 0; i < data.pts.length; i += 2) {
    px.push(data.pts[i]);
    pz.push(data.pts[i + 1]);
  }
  const [sx, sz] = spline(px, pz, 0.5);
  // Dense 1 m samples, smoothed (σ = 5 m for the surveys, less for the finer OpenStreetMap traces).
  const dense = Math.round(loopLength(Float64Array.from(sx), Float64Array.from(sz)));
  let [dx, dz] = resample(sx, sz, dense);
  const off = ((Math.round(data.startAt) % dense) + dense) % dense;
  if (off) {
    // Rotate the loop so that it begins on the start/finish line.
    const rot = (v: Float64Array) => Float64Array.from({ length: dense }, (_, i) => v[(i + off) % dense]);
    dx = rot(dx);
    dz = rot(dz);
  }
  // Keep the start/finish line where it was surveyed.
  const x0 = dx[0], z0 = dz[0];
  dx = smoothLoop(dx, data.smooth);
  dz = smoothLoop(dz, data.smooth);
  const shiftX = x0 - dx[0], shiftZ = z0 - dz[0];
  for (let i = 0; i < dense; i++) {
    dx[i] += shiftX;
    dz[i] += shiftZ;
  }

  const L = loopLength(dx, dz);
  const n = Math.round(L / DS);
  const k = (n * DS) / L;
  for (let i = 0; i < dense; i++) {
    dx[i] = x0 + (dx[i] - x0) * k;
    dz[i] = z0 + (dz[i] - z0) * k;
  }
  const [xs, zs] = resample(Array.from(dx), Array.from(dz), n);

  // Unwrapped headings (forward = (sin h, cos h)).
  const hs = new Float64Array(n);
  let prev = 0;
  let total = 0;
  for (let i = 0; i <= n; i++) {
    const a = (i - 1 + n) % n, b = (i + 1) % n;
    let h = Math.atan2(xs[b] - xs[a], zs[b] - zs[a]);
    if (i > 0) {
      while (h - prev > Math.PI) h -= Math.PI * 2;
      while (h - prev < -Math.PI) h += Math.PI * 2;
    }
    if (i < n) hs[i] = h;
    else total = h - hs[0];
    prev = h;
  }
  const turn = Math.round(total / (Math.PI * 2)) * Math.PI * 2;
  // Spread the rounding residual so h(n) = h(0) + turn exactly.
  const residual = total - turn;
  for (let i = 0; i < n; i++) hs[i] -= (residual * i) / n;

  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = i === 0 ? hs[n - 1] - turn : hs[i - 1];
    const b = i === n - 1 ? hs[0] + turn : hs[i + 1];
    raw[i] = (b - a) / (2 * DS);
  }
  const kappa = smoothLoop(raw, 2);

  const elev = ELEVATION[data.id];
  const ys = elev ? trackProfile(elev, n, off / dense, TUNNELS[data.id] ?? [], FLAT_SITES.has(data.id) ? 20 : OPENING[data.id] ?? 5) : new Float64Array(n);
  // Absolute ground with buildings shaved off; shifted to the lap's reference below.
  const ground = elev ? groundGrid(elev, SEA_LEVEL[data.id], FLAT_SITES.has(data.id) ? 2 : 1) : null;
  const crossings = findCrossings(xs, zs);
  for (const [a, j] of crossings) {
    // The DEM does not know about the bridge: lift the second branch clear of the first.
    const lift = Math.max(0, ys[a] + BRIDGE - ys[j]);
    const bump = new Float64Array(n);
    for (let d = -(BRIDGE_FLAT + BRIDGE_RAMP) / DS; d <= (BRIDGE_FLAT + BRIDGE_RAMP) / DS; d++) {
      bump[(j + d + n) % n] = lift * (1 - smoothstep(BRIDGE_FLAT, BRIDGE_FLAT + BRIDGE_RAMP, Math.abs(d * DS)));
    }
    for (let i = 0; i < n; i++) ys[i] += bump[i];
  }
  if (crossings.length) limitGrade(ys, DS, MAX_GRADE);
  let ref = Infinity;
  for (let i = 0; i < n; i++) ref = Math.min(ref, ys[i]);
  for (let i = 0; i < n; i++) ys[i] -= ref;
  if (ground) {
    for (const g of [ground.coarse, ground.fine]) if (g) for (let k = 0; k < g.h.length; k++) g.h[k] -= ref;
    // Keep the sea clearly below the lowest point of the track.
    if (ground.water !== -Infinity) ground.water = Math.min(ground.water - ref, -0.5);
  }
  const bank = new Float64Array(n);
  for (const [f0, f1, deg] of BANKS[data.id] ?? []) {
    const a = Math.round(f0 * n), b = Math.round(f1 * n);
    let k = 0;
    for (let i = a; i < b; i++) k += kappa[i % n];
    const slope = -Math.sign(k) * Math.tan((deg * Math.PI) / 180);
    const ramp = BANK_RAMP / DS;
    for (let i = a - ramp; i < b + ramp; i++) {
      const t = smoothstep(a - ramp, a, i) * (1 - smoothstep(b, b + ramp, i));
      bank[(i + n) % n] = slope * t;
    }
  }
  return { n, xs, zs, ys, hs, turn, kappa, crossings, ground, bank };
}

const STREET = new Set(['mc-1929', 'sg-2008', 'az-2016', 'sa-2021', 'us-2023']);
const NIGHT = new Set(['sg-2008', 'us-2023', 'sa-2021', 'bh-2002', 'qa-2004', 'ae-2009']);

/**
 * Local time the Grand Prix starts, used as the starting hour of the day
 * cycle on that circuit: mid-afternoon in Europe, after dark for the night
 * races, at sunset in Abu Dhabi.
 */
export function raceHour(id: string): number {
  if (id === 'ae-2009') return 17.2;
  if (NIGHT.has(id)) return 20.5;
  return 15;
}
const DESERT = new Set(['bh-2002', 'qa-2004', 'ae-2009', 'sa-2021', 'us-2023']);

/** Circuits in the desert: sandy landscape rather than grass. */
export function isDesert(id: string): boolean {
  return DESERT.has(id);
}
const WIDTH: Record<string, number> = { 'mc-1929': 9, 'az-2016': 10, 'sg-2008': 11, 'sa-2021': 12, 'us-2023': 13 };

/** Road profile and landscape for a circuit, on top of the car mode's own road. */
export function circuitRoad(base: RoadParams, data: CircuitData): RoadParams {
  const street = STREET.has(data.id);
  const desert = DESERT.has(data.id);
  // With its real city (buildings, palms), Monaco gets no random trees and Riviera colours.
  const city = data.id === 'mc-1929';
  return {
    ...base,
    // Real width where OpenStreetMap gives one, else a typical width for the kind of circuit.
    width: data.width ?? WIDTH[data.id] ?? 13,
    lanes: 1,
    shoulder: street ? 1.8 : 7,
    elevAmp: 0,
    kerbs: true,
    rails: street,
    // Light posts on every circuit, lit at dusk (floodlit night sessions).
    lamps: true,
    markings: 'f1',
    rocks: undefined,
    hillAmp: 7,
    hillScale: 420,
    treeDensity: city ? 0 : desert ? 2 : street ? 6 : 22,
    rockDensity: city ? 0 : desert ? 3 : 1,
    // Street circuits run between barriers: kerbs only where the corner is really tight.
    kerbRadius: street ? 45 : 260,
    colors: city
      ? {
          // Paved city: pale stone and pavements, limestone walls, scrub on the hills above.
          asphalt: 0x3e4045,
          shoulder: 0xb9b4a9,
          grass: 0xb1aa9b,
          grassDry: 0xc4bba7,
          rock: 0xbdb19b,
          foliage: [0x5f8a3a],
          upland: 0x7f8b5c,
          uplandFrom: 95,
        }
      : desert
      ? {
          asphalt: 0x3e4045,
          shoulder: 0xb9a47c,
          grass: 0xc8ae7a,
          grassDry: 0xdcc292,
          rock: 0xa78f6c,
          foliage: [0x5d7a3a, 0x6f8a44, 0x4f6b33],
        }
      : { ...base.colors, shoulder: street ? 0x8c8d88 : 0x7fa25a },
  };
}
