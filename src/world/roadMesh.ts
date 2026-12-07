import * as THREE from 'three';
import { hash1 } from '../core/rng';
import { GeomBuilder } from './geom';
import { isHump, KERB_WIDTH, kerbCuts, type KerbType } from './kerbs';
import { DS, rowPoint, SHOULDER_DY, type RoadPath } from './road';
import { ROCK_CELL, rockIn, rockShape, type Rock } from './rocks';

/** Samples per road chunk (100 m). */
export const CHUNK_SAMPLES = 50;

interface Strip {
  u0: number;
  u1: number;
  dy: number;
  color: (i: number) => number | THREE.Color;
  /** The shoulder strip on this side (a side corridor may take part of it). */
  shoulder?: 1 | -1;
}

const WHITE = 0xe9e6dc;
const RED = 0xc8392f;
const RUNOFF = 0x6a6c6e;
const DARK = 0x1c1c1e;
const STONE = 0xb2aa9a;
const YELLOW = 0xe8c21e;

function buildProfile(road: RoadPath): Strip[] {
  const p = road.params;
  const W = p.width / 2;
  const seed = road.seed;
  const asphaltA = new THREE.Color(p.colors.asphalt);
  const asphaltB = asphaltA.clone().multiplyScalar(1.08);
  const asphalt = (i: number) => (hash1(seed, i >> 2) > 0.5 ? asphaltA : asphaltB);
  const shoulder = () => p.colors.shoulder;
  const strips: Strip[] = [];
  const add = (u0: number, u1: number, color: Strip['color'], dy = 0, shoulder?: 1 | -1) => strips.push({ u0, u1, dy, color, shoulder });

  let edge = W;
  if (p.markings === 'f1') {
    add(-W, -W + 0.35, () => WHITE);
    add(-W + 0.35, W - 0.35, asphalt);
    add(W - 0.35, W, () => WHITE);
  } else if (p.markings === 'trail') {
    // Bare dirt, two darker ruts where the wheels run.
    const rutA = asphaltA.clone().multiplyScalar(0.84);
    const rutB = asphaltB.clone().multiplyScalar(0.84);
    const rut = (i: number) => (hash1(seed, i >> 2) > 0.5 ? rutA : rutB);
    add(-W, -1.2, asphalt);
    add(-1.2, -0.5, rut);
    add(-0.5, 0.5, asphalt);
    add(0.5, 1.2, rut);
    add(1.2, W, asphalt);
  } else if (p.markings === 'country') {
    add(-W, -W + 0.3, asphalt);
    add(-W + 0.3, -W + 0.45, () => WHITE);
    add(-W + 0.45, -0.07, asphalt);
    add(-0.07, 0.07, (i) => (i % 6 < 2 ? WHITE : asphalt(i)));
    add(0.07, W - 0.45, asphalt);
    add(W - 0.45, W - 0.3, () => WHITE);
    add(W - 0.3, W, asphalt);
  } else {
    const lw = p.width / p.lanes;
    add(-W, -W + 0.25, asphalt);
    add(-W + 0.25, -W + 0.5, () => WHITE);
    let u = -W + 0.5;
    for (let k = 1; k < p.lanes; k++) {
      const c = -W + k * lw;
      add(u, c - 0.08, asphalt);
      add(c - 0.08, c + 0.08, (i) => (i % 6 < 2 ? WHITE : asphalt(i)));
      u = c + 0.08;
    }
    add(u, W - 0.5, asphalt);
    add(W - 0.5, W - 0.25, () => WHITE);
    add(W - 0.25, W, asphalt);
  }
  // The kerb bands are drawn apart (kerbQuads): their profile changes along the track.
  if (p.kerbs) edge += KERB_WIDTH;
  add(edge, edge + (p.shoulderLeft ?? p.shoulder), shoulder, SHOULDER_DY, 1);
  add(-edge - p.shoulder, -edge, shoulder, SHOULDER_DY, -1);
  return strips;
}

/**
 * The kerb band on one side between samples i and i + 1: one quad per piece
 * of the profile (the breakpoints of both samples' kerbs), each corner at
 * the height road.kerbDy gives the wheels there. Red and white blocks, the
 * sausage's hump yellow, the straights' plain strip grey.
 */
function kerbQuads(
  g: GeomBuilder,
  road: RoadPath,
  i: number,
  side: 1 | -1,
  pt: (i: number, u: number, dy: number) => number[],
): void {
  const W = road.params.width / 2;
  const a = road.kerbAt(i, side);
  const b = road.kerbAt(i + 1, side);
  const cuts = kerbCuts(a, b);
  const stripe = ((i >> 1) & 1) === 0 ? RED : WHITE;
  const color = (t: KerbType | null, into: number) => (!t ? RUNOFF : isHump(t, into) ? YELLOW : stripe);
  for (let k = 0; k + 1 < cuts.length; k++) {
    // Signed u, smaller first: the quad faces up on both sides.
    const [n0, n1] = side > 0 ? [cuts[k], cuts[k + 1]] : [cuts[k + 1], cuts[k]];
    const u0 = side * (W + n0);
    const u1 = side * (W + n1);
    const dy = (j: number, u: number) => road.kerbDy(j * DS, u);
    g.quad(pt(i, u0, dy(i, u0)), pt(i, u1, dy(i, u1)), pt(i + 1, u0, dy(i + 1, u0)), pt(i + 1, u1, dy(i + 1, u1)), color(a, (cuts[k] + cuts[k + 1]) / 2));
  }
}

/** Rings and segments of a rock's mesh: its heights match rockDy within about a centimetre. */
const ROCK_RINGS = 6;
const ROCK_SEGMENTS = 12;

/**
 * A rock as a dome of rings around its centre, each vertex at the height
 * rockDy gives the wheels there (its rim tucked 2 cm into the trail so no
 * seam shows), in its own shade of the road's rock colour.
 */
export function rockQuads(g: GeomBuilder, rock: Rock, seed: number, base: number, at: (s: number, u: number, dy: number) => number[]): void {
  const color = new THREE.Color(base).multiplyScalar(0.8 + 0.35 * hash1(seed + 89, Math.round(rock.s * 10)));
  const ring = (k: number): number[][] => {
    const d = k / ROCK_RINGS;
    const dy = k === ROCK_RINGS ? -0.02 : rock.h * rockShape(d);
    const pts: number[][] = [];
    for (let j = 0; j <= ROCK_SEGMENTS; j++) {
      const t = (j / ROCK_SEGMENTS) * Math.PI * 2;
      pts.push(at(rock.s + Math.cos(t) * d * rock.r, rock.u + Math.sin(t) * d * rock.r, dy));
    }
    return pts;
  };
  let inner = ring(0);
  for (let k = 1; k <= ROCK_RINGS; k++) {
    const outer = ring(k);
    // Around the ring is +u at its front (+s) and outwards is +s there, as a road strip's quads: they face up.
    for (let j = 0; j < ROCK_SEGMENTS; j++) g.quad(inner[j], inner[j + 1], outer[j], outer[j + 1], color);
    inner = outer;
  }
}

export interface RoadChunk {
  index: number;
  group: THREE.Group;
  dispose(): void;
}

/** Optional per-sample tweaks from the motorway layout (junctions) or a circuit's pit lane. */
export interface RoadHooks {
  /** Right edge line dashed (a slip lane beside lane 0). */
  rightEdgeDashed?: (i: number) => boolean;
  /** No barrier on this side here (a slip road leaves or joins, the pit lane meets the track). */
  railGap?: (i: number, side: 1 | -1) => boolean;
  /**
   * A side corridor over the shoulder between samples i and i + 1 (the pit
   * lane): its band at both, on that side (distances from the centreline,
   * from the kerbs' edge out), drawn in `corridorColor` where it covers
   * the shoulder strip; null where there is none.
   */
  corridor?: (i: number, side: 1 | -1) => [number, number, number, number] | null;
  corridorColor?: number;
  /** Nothing may stand at (sample i, u) (light posts on the pit lane). */
  keepClear?: (i: number, u: number) => boolean;
}

/**
 * The shoulder strip [e0, e1] (on its side) between samples i and i + 1,
 * split where a corridor covers it: [kept pieces, corridor piece], each as
 * its band at both samples.
 */
function splitShoulder(e0: number, e1: number, band: [number, number, number, number]): { shoulder: number[][]; corridor: number[] } {
  const c = (v: number) => Math.min(Math.max(v, e0), e1);
  const [a0, b0, a1, b1] = band.map(c);
  return { shoulder: [[e0, a0, e0, a1], [b0, e1, b1, e1]], corridor: [a0, b0, a1, b1] };
}

export interface RoadMaterials {
  surface: THREE.Material;
  lamp: THREE.Material;
  /** See-through catch fences above the barriers of street circuits. */
  fence: THREE.Material;
}

/** Advertising boards on the barriers: plain colours, no brands. */
const BOARDS = [0xf2f2ef, 0x1d3b6e, 0xc8102e, 0x0a6e4f, 0xf2c200, 0x1b1b1d, 0x6b2a5e, 0x2a8fc4];

/**
 * Builds the mesh for samples [c·50, c·50 + 50]. Vertices are expressed
 * relative to the chunk's first sample so they stay small (the matrix carries
 * the large world offset in double precision on the CPU).
 */
/**
 * @param skirtDepth how far the skirt on each side of sample i drops (2 m by
 * default; circuits drop it to the ground so raised sections read as walls).
 */
export function buildRoadChunk(
  road: RoadPath,
  c: number,
  mats: RoadMaterials,
  skirtDepth: (i: number, side: 1 | -1) => number = () => 2,
  hooks: RoadHooks = {},
): RoadChunk {
  const i0 = c * CHUNK_SAMPLES;
  const i1 = i0 + CHUNK_SAMPLES;
  const ox = road.x(i0);
  const oy = road.y(i0);
  const oz = road.z(i0);
  const p = road.params;
  const strips = buildProfile(road);
  if (hooks.rightEdgeDashed) {
    // The solid right edge line turns dashed beside a slip lane.
    const W = p.width / 2;
    const edge = strips.find((s) => Math.abs(s.u0 + W - 0.25) < 1e-6);
    if (edge) {
      const solid = edge.color;
      const asphalt = strips.find((s) => Math.abs(s.u0 + W) < 1e-6)?.color ?? solid;
      edge.color = (i) => (hooks.rightEdgeDashed!(i) && i % 6 >= 2 ? asphalt(i) : solid(i));
    }
  }
  const g = new GeomBuilder();
  const lamps = new GeomBuilder();
  const fence = new GeomBuilder();

  const pt = (i: number, u: number, dy: number): number[] => {
    const q = rowPoint(road, i, u, dy);
    return [q[0] - ox, q[1] - oy, q[2] - oz];
  };
  const at = (s: number, u: number, dy: number): number[] => {
    const q = road.toWorld(s, u);
    return [q.x - ox, q.y + dy - oy, q.z - oz];
  };

  let uMin = 0;
  let uMax = 0;
  for (const s of strips) {
    uMin = Math.min(uMin, s.u0);
    uMax = Math.max(uMax, s.u1);
  }
  const railU = p.width / 2 + p.shoulder - 0.4;
  const railFor = (side: number) => (side > 0 ? p.width / 2 + (p.shoulderLeft ?? p.shoulder) - 0.4 : railU);
  const depthL: number[] = [];
  const depthR: number[] = [];
  for (let i = i0; i <= i1; i++) {
    depthL.push(skirtDepth(i, 1));
    depthR.push(skirtDepth(i, -1));
  }

  /** A piece of strip from [u0, u1] at sample i to [v0, v1] at i + 1 (signed, u0 ≤ u1), unless it has no width. */
  const piece = (i: number, u0: number, u1: number, v0: number, v1: number, dy: number, color: number | THREE.Color) => {
    if (u1 - u0 > 1e-6 || v1 - v0 > 1e-6) g.quad(pt(i, u0, dy), pt(i, u1, dy), pt(i + 1, v0, dy), pt(i + 1, v1, dy), color);
  };

  for (let i = i0; i < i1; i++) {
    for (const s of strips) {
      const band = s.shoulder ? hooks.corridor?.(i, s.shoulder) : null;
      if (!band) {
        g.quad(pt(i, s.u0, s.dy), pt(i, s.u1, s.dy), pt(i + 1, s.u0, s.dy), pt(i + 1, s.u1, s.dy), s.color(i));
        continue;
      }
      // The pit lane over the shoulder: its asphalt where it covers it, the shoulder either side.
      const side = s.shoulder!;
      const [e0, e1] = side > 0 ? [s.u0, s.u1] : [-s.u1, -s.u0];
      const { shoulder, corridor } = splitShoulder(e0, e1, band);
      const signed = (q: number[], dy: number, color: number | THREE.Color) =>
        side > 0 ? piece(i, q[0], q[1], q[2], q[3], dy, color) : piece(i, -q[1], -q[0], -q[3], -q[2], dy, color);
      for (const q of shoulder) signed(q, s.dy, s.color(i));
      signed(corridor, s.dy, hooks.corridorColor ?? p.colors.asphalt);
    }
    if (p.kerbs) {
      kerbQuads(g, road, i, 1, pt);
      kerbQuads(g, road, i, -1, pt);
    }
    if (p.rocks && !road.loop) {
      // Each rock is drawn with the chunk its centre lies in.
      const s0 = i * DS;
      for (let c = Math.floor(s0 / ROCK_CELL); c * ROCK_CELL < s0 + DS; c++) {
        const rock = rockIn(road.seed, p.rocks, p.width, c);
        if (rock && rock.s >= s0 && rock.s < s0 + DS) rockQuads(g, rock, road.seed, p.colors.rock, at);
      }
    }
    // Skirts hide the seam between road and terrain.
    const skirt = 0x4a4a46;
    const dl0 = depthL[i - i0], dl1 = depthL[i - i0 + 1], dr0 = depthR[i - i0], dr1 = depthR[i - i0 + 1];
    // Tall skirts are retaining walls: light stone rather than the dark asphalt edge.
    const wall = (d: number) => (d > 3 ? STONE : skirt);
    g.quad(pt(i, uMax, SHOULDER_DY), pt(i, uMax + 1, -dl0), pt(i + 1, uMax, SHOULDER_DY), pt(i + 1, uMax + 1, -dl1), wall(Math.max(dl0, dl1)));
    g.quad(pt(i, uMin - 1, -dr0), pt(i, uMin, SHOULDER_DY), pt(i + 1, uMin - 1, -dr1), pt(i + 1, uMin, SHOULDER_DY), wall(Math.max(dr0, dr1)));

    if (road.loop) {
      // Underside of bridges, seen when driving below.
      if (road.otherBelow(road.x(i), road.z(i), i, road.y(i) - 3)) g.quad(pt(i, uMax + 1, -2), pt(i, uMin - 1, -2), pt(i + 1, uMax + 1, -2), pt(i + 1, uMin - 1, -2), skirt);
      if (i % road.loop.n === 0) {
        // Chequered start/finish line: two rows of squares across the track.
        const cells = Math.round(p.width / 1.1);
        const cw = p.width / cells;
        for (let r = 0; r < 2; r++) {
          for (let c = 0; c < cells; c++) {
            const s0 = i * DS - 1.1 + r * 1.1;
            const u0 = -p.width / 2 + c * cw;
            g.quad(at(s0, u0, 0.03), at(s0, u0 + cw, 0.03), at(s0 + 1.1, u0, 0.03), at(s0 + 1.1, u0 + cw, 0.03), (r + c) % 2 ? DARK : WHITE);
          }
        }
      }
    }

    if (p.rails) {
      const metal = 0xa9adb0;
      for (const side of [1, -1] as const) {
        if (hooks.railGap?.(i, side)) continue;
        const u = side * railFor(side);
        const b0 = pt(i, u, 0.5), t0 = pt(i, u, 0.82), b1 = pt(i + 1, u, 0.5), t1 = pt(i + 1, u, 0.82);
        g.quad(b0, t0, b1, t1, metal);
        g.quad(t0, b0, t1, b1, metal);
        if (road.loop) {
          // Boards on the track side of the barrier, in 16 m blocks of one colour with a white top line.
          const ub = u - side * 0.06;
          const col = BOARDS[Math.floor(hash1(road.seed + side, Math.floor(i / 8)) * BOARDS.length)];
          const top = col === BOARDS[0] ? 0xc8102e : 0xf2f2ef;
          const B0 = pt(i, ub, 0.05), B1 = pt(i + 1, ub, 0.05), M0 = pt(i, ub, 0.85), M1 = pt(i + 1, ub, 0.85), T0 = pt(i, ub, 1), T1 = pt(i + 1, ub, 1);
          // Bottom-first faces −u: towards the track on the left barrier.
          if (side > 0) {
            g.quad(B0, M0, B1, M1, col);
            g.quad(M0, T0, M1, T1, top);
          } else {
            g.quad(M0, B0, M1, B1, col);
            g.quad(T0, M0, T1, M1, top);
          }
          // Catch fence: posts every 6 m, mesh up to 3.8 m, then leaning 0.8 m over the track.
          const uf = u + side * 0.15;
          const lean = u - side * 0.65;
          fence.quad(pt(i, uf, 1), pt(i, uf, 3.8), pt(i + 1, uf, 1), pt(i + 1, uf, 3.8), 0x2c3034);
          fence.quad(pt(i, uf, 3.8), pt(i, lean, 4.5), pt(i + 1, uf, 3.8), pt(i + 1, lean, 4.5), 0x2c3034);
          if (i % 3 === 0) {
            const q = pt(i, uf, 2.3);
            g.box(q[0], q[1], q[2], 0.12, 4.6, 0.12, 0x55595d);
          }
        }
        if (i % 2 === 0) {
          const ds = 0.12 / DS;
          const pb0 = pt(i, u + side * 0.05, 0), pt0 = pt(i, u + side * 0.05, 0.6);
          const hN = road.h(i);
          const fx = Math.sin(hN) * DS * ds, fz = Math.cos(hN) * DS * ds;
          const pb1 = [pb0[0] + fx, pb0[1], pb0[2] + fz], pt1 = [pt0[0] + fx, pt0[1], pt0[2] + fz];
          g.quad(pb0, pt0, pb1, pt1, 0x6d7073);
          g.quad(pt0, pb0, pt1, pb1, 0x6d7073);
        }
      }
    }

    if (p.lamps && i % 25 === 0 && !hooks.keepClear?.(i, railU + 1.2)) {
      const u = railU + 1.2;
      const base = pt(i, u, 0);
      const h = road.h(i);
      const lx = Math.cos(h), lz = -Math.sin(h);
      const pole = 0x8a8f94;
      g.box(base[0], base[1] + 4.5, base[2], 0.22, 9, 0.22, pole);
      g.box(base[0] - lx * 1.4, base[1] + 9, base[2] - lz * 1.4, Math.abs(lx) * 2.8 + 0.15, 0.15, Math.abs(lz) * 2.8 + 0.15, pole);
      lamps.box(base[0] - lx * 2.6, base[1] + 8.85, base[2] - lz * 2.6, 0.7, 0.18, 0.7, 0xfff1c8);
    }

    if (p.lamps && p.markings === 'highway' && i % 500 === 250) {
      // Blank gantry-style sign on the right side.
      const u = -railU - 1.5;
      const base = pt(i, u, 0);
      const h = road.h(i);
      const lx = Math.cos(h), lz = -Math.sin(h);
      for (const off of [-1.8, 1.8]) {
        g.box(base[0] + lx * off, base[1] + 2, base[2] + lz * off, 0.15, 4, 0.15, 0x8a8f94);
      }
      const w = 4.4;
      const a = [base[0] - lx * w / 2, base[1] + 2.6, base[2] - lz * w / 2];
      const b = [base[0] + lx * w / 2, base[1] + 2.6, base[2] + lz * w / 2];
      const a2 = [a[0], a[1] + 2.2, a[2]];
      const b2 = [b[0], b[1] + 2.2, b[2]];
      g.quad(a, a2, b, b2, 0x2f6b46);
      g.quad(a2, a, b2, b, 0x2f6b46);
    }
  }

  const group = new THREE.Group();
  group.position.set(ox, oy, oz);
  const geo = g.build();
  const mesh = new THREE.Mesh(geo, mats.surface);
  mesh.receiveShadow = true;
  group.add(mesh);
  let lampGeo: THREE.BufferGeometry | null = null;
  if (!lamps.empty) {
    lampGeo = lamps.build();
    group.add(new THREE.Mesh(lampGeo, mats.lamp));
  }
  let fenceGeo: THREE.BufferGeometry | null = null;
  if (!fence.empty) {
    fenceGeo = fence.build();
    group.add(new THREE.Mesh(fenceGeo, mats.fence));
  }
  group.updateMatrixWorld(true);
  return {
    index: c,
    group,
    dispose() {
      geo.dispose();
      lampGeo?.dispose();
      fenceGeo?.dispose();
    },
  };
}
