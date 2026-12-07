import * as THREE from 'three';
import { coloured, GeomBuilder, mergeColoured } from '../world/geom';

export type CarKind = 'sedan' | 'drift' | 'f1' | 'hatch' | 'van' | 'truck' | 'crawler';

interface Dims {
  length: number;
  width: number;
  /** Axle positions along z, relative to the centre of gravity. */
  front: number;
  rear: number;
  track: number;
  wheelR: number;
  wheelW: number;
}

export const KIND_DIMS: Record<CarKind, Dims> = {
  sedan: { length: 4.6, width: 1.82, front: 1.08, rear: -1.62, track: 1.55, wheelR: 0.32, wheelW: 0.24 },
  drift: { length: 4.4, width: 1.78, front: 1.56, rear: -1.04, track: 1.55, wheelR: 0.32, wheelW: 0.26 },
  f1: { length: 5.6, width: 2.0, front: 1.95, rear: -1.65, track: 1.6, wheelR: 0.36, wheelW: 0.4 },
  hatch: { length: 4.0, width: 1.75, front: 1.0, rear: -1.5, track: 1.5, wheelR: 0.3, wheelW: 0.22 },
  van: { length: 4.9, width: 1.95, front: 1.2, rear: -1.9, track: 1.65, wheelR: 0.34, wheelW: 0.25 },
  truck: { length: 13, width: 2.5, front: 4.9, rear: -5.4, track: 2.0, wheelR: 0.5, wheelW: 0.4 },
  crawler: { length: 4.3, width: 1.95, front: 1.15, rear: -1.3, track: 1.7, wheelR: 0.45, wheelW: 0.32 },
};

const DARK = 0x26282b;
const TRIM = 0x17181a;
const GLASS = 0x26313c;
const PLATE = 0xe8e6df;
const HEAD = 0xfff6dc;
const TAIL = 0xd8241f;

interface BoxOpts {
  /** Scale applied to the top face (x, z) for tapered shapes. */
  top?: [number, number];
  seg?: [number, number, number];
}

function box(w: number, h: number, l: number, x: number, y: number, z: number, color: number, o: BoxOpts = {}): THREE.BufferGeometry {
  const s = o.seg ?? [1, 1, 1];
  const g = new THREE.BoxGeometry(w, h, l, s[0], s[1], s[2]);
  if (o.top) {
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      if (p.getY(i) > 0) {
        p.setX(i, p.getX(i) * o.top[0]);
        p.setZ(i, p.getZ(i) * o.top[1]);
      }
    }
  }
  g.translate(x, y, z);
  return coloured(g, color);
}

function wheelGeometry(r: number, w: number): THREE.BufferGeometry {
  // Tyre: lathed profile with rounded shoulders around a deep-dish alloy rim.
  const h = w / 2;
  const profile = [
    new THREE.Vector2(r * 0.62, -h),
    new THREE.Vector2(r * 0.9, -h),
    new THREE.Vector2(r, -h * 0.6),
    new THREE.Vector2(r, h * 0.6),
    new THREE.Vector2(r * 0.9, h),
    new THREE.Vector2(r * 0.62, h),
  ];
  const parts = [
    coloured(new THREE.LatheGeometry(profile, 14).rotateZ(Math.PI / 2), 0x1d1e20),
    coloured(new THREE.CylinderGeometry(r * 0.63, r * 0.63, w * 0.7, 14).rotateZ(Math.PI / 2), 0x3b3f45),
    coloured(new THREE.CylinderGeometry(r * 0.16, r * 0.16, w * 0.86, 8).rotateZ(Math.PI / 2), 0xc4c9ce),
  ];
  for (let k = 0; k < 5; k++) {
    const spoke = new THREE.BoxGeometry(w * 0.8, r * 0.5, r * 0.15).translate(0, r * 0.36, 0).rotateX((k / 5) * Math.PI * 2);
    parts.push(coloured(spoke, 0xc4c9ce));
  }
  return mergeColoured(parts);
}

interface Parts {
  body: THREE.BufferGeometry[];
  lights: THREE.BufferGeometry[];
  blinkL: [number, number, number][];
  blinkR: [number, number, number][];
}

/** Body station: [z, sill y, belt y, top y, half-width at belt, half-width at top], listed front to back. */
type Key = [number, number, number, number, number, number];
type V3 = [number, number, number];

interface Shell {
  keys: Key[];
  /** z ranges [front, back] whose top surface is glass (windscreen, rear window). */
  glassTop: [number, number][];
  /** z ranges [front, back] whose upper side band is glass (side windows). */
  glassSide: [number, number][];
}

function sampleKey(keys: Key[], z: number): Key {
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (z <= a[0] && z >= b[0]) {
      const t = (a[0] - z) / (a[0] - b[0] || 1);
      return a.map((v, k) => v + (b[k] - v) * t) as Key;
    }
  }
  return (z > keys[0][0] ? keys[0] : keys[keys.length - 1]).slice() as Key;
}

const inRanges = (z: number, ranges: [number, number][]): boolean => ranges.some(([a, b]) => z <= a && z >= b);

const tmpU = new THREE.Vector3();
const tmpV = new THREE.Vector3();

/** Polygon (fan) with its winding chosen so the face points away from `centre`. */
function face(b: GeomBuilder, pts: V3[], centre: V3, color: number): void {
  const c = [0, 0, 0];
  for (const p of pts) for (let k = 0; k < 3; k++) c[k] += p[k] / pts.length;
  const out = [c[0] - centre[0], c[1] - centre[1], c[2] - centre[2]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [p, q, r] = [pts[0], pts[i], pts[i + 1]];
    tmpU.set(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    tmpV.set(r[0] - p[0], r[1] - p[1], r[2] - p[2]);
    tmpU.cross(tmpV);
    if (tmpU.x * out[0] + tmpU.y * out[1] + tmpU.z * out[2] < 0) b.tri(p, r, q, color);
    else b.tri(p, q, r, color);
  }
}

/**
 * Lofted body shell: one cross-section per station (sill, shoulder crease,
 * belt line, roof edge, mirrored), joined by quads. The sill is lifted into
 * an arch around each axle, and the cabin bands turn to glass by z range.
 */
function shell(o: Shell, axles: number[], wheelR: number, color: number): THREE.BufferGeometry {
  const front = o.keys[0][0];
  const back = o.keys[o.keys.length - 1][0];
  const R = wheelR * 1.22;
  const zs = o.keys.map((k) => k[0]);
  for (const a of axles) for (const f of [-1, -0.75, -0.4, 0, 0.4, 0.75, 1]) zs.push(a + f * R);
  for (const [a, b] of [...o.glassTop, ...o.glassSide]) zs.push(a, b);
  const st = zs
    .filter((z) => z <= front && z >= back)
    .sort((a, b) => b - a)
    .filter((z, i, arr) => i === 0 || arr[i - 1] - z > 1e-3);

  // Right-hand half of each ring: sill, crease, belt, roof edge.
  const rings: V3[][] = [];
  const mids: number[] = [];
  for (const z of st) {
    const [, y0, y1, y2, w1, w2] = sampleKey(o.keys, z);
    let ya = y0;
    let xa = w1 * 0.93;
    for (const a of axles) {
      const dz = z - a;
      if (Math.abs(dz) >= R) continue;
      const arch = wheelR + Math.sqrt(R * R - dz * dz);
      if (arch > ya) {
        ya = arch;
        xa = w1 * 0.99;
      }
    }
    const yb = Math.max(y0 + (y1 - y0) * 0.55, ya + 0.05);
    rings.push([[xa, ya, z], [w1, yb, z], [w1 * 0.97, y1, z], [w2, y2, z]]);
    mids.push((y0 + y2) / 2);
  }

  const b = new GeomBuilder();
  const mir = (p: V3): V3 => [-p[0], p[1], p[2]];
  for (let i = 0; i < rings.length - 1; i++) {
    const r0 = rings[i];
    const r1 = rings[i + 1];
    const zm = (st[i] + st[i + 1]) / 2;
    const centre: V3 = [0, (mids[i] + mids[i + 1]) / 2, zm];
    const bands = [color, color, inRanges(zm, o.glassSide) ? GLASS : color];
    for (const s of [1, -1]) {
      const f = (p: V3): V3 => (s > 0 ? p : mir(p));
      for (let k = 0; k < 3; k++) face(b, [f(r0[k]), f(r0[k + 1]), f(r1[k + 1]), f(r1[k])], centre, bands[k]);
    }
    face(b, [r0[3], mir(r0[3]), mir(r1[3]), r1[3]], centre, inRanges(zm, o.glassTop) ? GLASS : color);
    face(b, [r0[0], mir(r0[0]), mir(r1[0]), r1[0]], centre, TRIM);
  }
  for (const [ring, dz] of [[rings[0], -1], [rings[rings.length - 1], 1]] as const) {
    const pts: V3[] = [...ring, ...ring.map(mir).reverse()];
    face(b, pts, [0, pts[0][1], pts[0][2] + dz], color);
  }
  return b.build();
}

interface RoadCarOpts extends Shell {
  /** z of the door mirrors. */
  mirrorZ: number;
  /** Glass panel on the tail (hatchbacks and vans), as [height, centre y]. */
  tailGlass?: [number, number];
}

function roadCar(kind: CarKind, color: number, o: RoadCarOpts, extras: (p: Parts) => void = () => {}): Parts {
  const d = KIND_DIMS[kind];
  const p: Parts = { body: [], lights: [], blinkL: [], blinkR: [] };
  p.body.push(shell(o, [d.front, d.rear], d.wheelR, color));
  const kf = o.keys[0];
  const kb = o.keys[o.keys.length - 1];
  const zf = kf[0];
  const zb = kb[0];
  const lyF = kf[1] + (kf[2] - kf[1]) * 0.7;
  const lyB = kb[1] + (kb[2] - kb[1]) * 0.75;
  p.body.push(box(kf[4] * 1.9, 0.16, 0.12, 0, kf[1] + 0.1, zf + 0.02, DARK));
  p.body.push(box(kb[4] * 1.9, 0.16, 0.12, 0, kb[1] + 0.1, zb - 0.02, DARK));
  p.body.push(box(kf[4] * 0.62, 0.12, 0.04, 0, lyF - 0.13, zf + 0.01, TRIM));
  p.body.push(box(0.46, 0.11, 0.03, 0, kb[1] + 0.29, zb - 0.015, PLATE));
  if (o.tailGlass) p.body.push(box(kb[5] * 1.7, o.tailGlass[0], 0.03, 0, o.tailGlass[1], zb - 0.01, GLASS));
  const km = sampleKey(o.keys, o.mirrorZ);
  for (const s of [-1, 1]) {
    p.body.push(box(0.16, 0.1, 0.12, s * (km[4] + 0.06), km[2] + 0.07, o.mirrorZ, color));
    p.lights.push(box(0.34, 0.1, 0.05, s * kf[4] * 0.56, lyF, zf + 0.01, HEAD));
    p.lights.push(box(0.4, 0.11, 0.05, s * kb[4] * 0.6, lyB, zb - 0.01, TAIL));
  }
  p.blinkL.push([kf[4] * 0.86, lyF, zf + 0.02], [kb[4] * 0.86, lyB, zb - 0.02]);
  p.blinkR.push([-kf[4] * 0.86, lyF, zf + 0.02], [-kb[4] * 0.86, lyB, zb - 0.02]);
  extras(p);
  return p;
}

function buildParts(kind: CarKind, color: number): Parts {
  switch (kind) {
    case 'sedan':
      return roadCar(kind, color, {
        keys: [
          [1.98, 0.42, 0.78, 0.84, 0.86, 0.8],
          [1.75, 0.38, 0.92, 0.98, 0.91, 0.84],
          [0.75, 0.38, 0.98, 1.06, 0.91, 0.82],
          [-0.15, 0.38, 1.0, 1.42, 0.91, 0.66],
          [-1.3, 0.38, 1.0, 1.44, 0.91, 0.66],
          [-2.0, 0.4, 1.0, 1.1, 0.91, 0.8],
          [-2.55, 0.42, 0.98, 1.06, 0.89, 0.8],
          [-2.62, 0.48, 0.92, 0.98, 0.84, 0.76],
        ],
        glassTop: [[0.75, -0.15], [-1.3, -2.0]],
        glassSide: [[0.7, -0.66], [-0.76, -1.6]],
        mirrorZ: 0.6,
      });
    case 'hatch':
      return roadCar(kind, color, {
        keys: [
          [1.75, 0.42, 0.78, 0.84, 0.82, 0.76],
          [1.55, 0.38, 0.92, 0.98, 0.875, 0.8],
          [0.75, 0.38, 0.97, 1.04, 0.875, 0.8],
          [-0.1, 0.38, 1.0, 1.45, 0.875, 0.66],
          [-1.85, 0.38, 1.0, 1.43, 0.875, 0.66],
          [-2.18, 0.42, 0.98, 1.2, 0.86, 0.7],
          [-2.25, 0.48, 0.92, 1.1, 0.82, 0.7],
        ],
        glassTop: [[0.75, -0.1], [-1.85, -2.18]],
        glassSide: [[0.7, -0.88], [-0.98, -1.75]],
        mirrorZ: 0.6,
      });
    case 'van':
      return roadCar(kind, color, {
        keys: [
          [2.1, 0.44, 0.85, 0.92, 0.92, 0.86],
          [1.9, 0.4, 1.0, 1.08, 0.975, 0.9],
          [1.35, 0.4, 1.08, 1.2, 0.975, 0.88],
          [0.55, 0.4, 1.12, 1.95, 0.975, 0.84],
          [-2.7, 0.4, 1.12, 1.97, 0.975, 0.84],
          [-2.8, 0.44, 1.1, 1.92, 0.95, 0.82],
        ],
        glassTop: [[1.35, 0.55]],
        glassSide: [[1.3, 0.12], [0.02, -1.1]],
        mirrorZ: 1.15,
        tailGlass: [0.5, 1.55],
      });
    case 'drift':
      return roadCar(
        kind,
        color,
        {
          keys: [
            [2.1, 0.4, 0.72, 0.76, 0.84, 0.78],
            [1.85, 0.36, 0.86, 0.9, 0.89, 0.82],
            [0.55, 0.36, 0.9, 0.96, 0.89, 0.8],
            [-0.35, 0.36, 0.92, 1.3, 0.89, 0.62],
            [-1.1, 0.36, 0.92, 1.3, 0.89, 0.62],
            [-1.95, 0.38, 0.93, 1.0, 0.89, 0.8],
            [-2.3, 0.44, 0.9, 0.95, 0.86, 0.78],
          ],
          glassTop: [[0.55, -0.35], [-1.1, -1.95]],
          glassSide: [[0.5, -1.15]],
          mirrorZ: 0.4,
        },
        (p) => {
          p.body.push(box(1.62, 0.05, 0.3, 0, 1.13, -2.12, DARK));
          for (const s of [-1, 1]) {
            p.body.push(box(0.05, 0.16, 0.12, s * 0.6, 1.03, -2.12, DARK));
            p.body.push(box(0.06, 0.08, 2.0, s * 0.9, 0.4, -0.05, DARK));
          }
          p.body.push(box(1.6, 0.05, 0.16, 0, 0.42, 2.15, DARK));
        },
      );
    case 'crawler':
      // A lifted, boxy two-door off-roader: upright windscreen, flat roof, high sills.
      return roadCar(
        kind,
        color,
        {
          keys: [
            [2.05, 0.8, 1.05, 1.12, 0.9, 0.86],
            [1.9, 0.75, 1.22, 1.3, 0.96, 0.9],
            [0.55, 0.75, 1.25, 1.36, 0.97, 0.92],
            [0.25, 0.75, 1.28, 2.0, 0.97, 0.84],
            [-1.95, 0.75, 1.28, 2.02, 0.97, 0.86],
            [-2.2, 0.8, 1.25, 1.95, 0.95, 0.86],
          ],
          glassTop: [[0.55, 0.25]],
          glassSide: [[0.45, -0.6], [-0.75, -1.85]],
          mirrorZ: 0.45,
          tailGlass: [0.42, 1.68],
        },
        (p) => {
          // Winch bumper, skid plate, roof rack, spare wheel, rock sliders, fender flares.
          p.body.push(box(1.95, 0.24, 0.24, 0, 0.86, 2.12, DARK));
          p.body.push(box(1.1, 0.06, 1.2, 0, 0.62, 1.2, DARK));
          p.body.push(box(1.62, 0.07, 1.7, 0, 2.09, -0.85, DARK));
          p.body.push(box(0.72, 0.72, 0.24, 0, 1.22, -2.34, TRIM));
          p.body.push(box(0.36, 0.36, 0.25, 0, 1.22, -2.35, 0x6b6e72));
          for (const s of [-1, 1]) {
            p.body.push(box(0.09, 0.11, 2.1, s * 0.99, 0.72, -0.08, DARK));
            for (const z of [1.15, -1.3]) p.body.push(box(0.12, 0.1, 1.1, s * 0.99, 1.05, z, DARK));
          }
        },
      );
    case 'f1': {
      const d = KIND_DIMS.f1;
      const p: Parts = { body: [], lights: [], blinkL: [], blinkR: [] };
      // Survival cell from the nose tip to the gearbox; the cockpit opening is the dark "glass" band.
      const tub: Shell = {
        keys: [
          [3.25, 0.16, 0.24, 0.3, 0.07, 0.05],
          [2.4, 0.14, 0.34, 0.44, 0.17, 0.12],
          [1.3, 0.12, 0.42, 0.58, 0.29, 0.2],
          [0.9, 0.1, 0.48, 0.62, 0.35, 0.25],
          [0.1, 0.1, 0.5, 0.64, 0.37, 0.27],
          [-0.12, 0.1, 0.55, 0.98, 0.37, 0.17],
          [-0.9, 0.1, 0.5, 0.82, 0.31, 0.12],
          [-1.9, 0.12, 0.36, 0.48, 0.17, 0.08],
          [-2.25, 0.18, 0.32, 0.38, 0.1, 0.06],
        ],
        glassTop: [[0.85, 0.12]],
        glassSide: [],
      };
      const pods: Shell = {
        keys: [
          [0.62, 0.12, 0.4, 0.48, 0.68, 0.6],
          [0.3, 0.1, 0.44, 0.54, 0.72, 0.6],
          [-0.8, 0.1, 0.4, 0.48, 0.6, 0.48],
          [-1.65, 0.12, 0.24, 0.28, 0.3, 0.24],
        ],
        glassTop: [],
        glassSide: [],
      };
      p.body.push(shell(tub, [], 0, color), shell(pods, [], 0, color));
      p.body.push(box(1.42, 0.04, 3.4, 0, 0.07, -0.3, DARK));
      p.body.push(box(1.0, 0.14, 0.32, 0, 0.14, -2.15, DARK));
      // Front wing: main plane, coloured flap, endplates.
      p.body.push(box(1.9, 0.04, 0.44, 0, 0.1, 3.02, DARK));
      p.body.push(box(1.76, 0.03, 0.2, 0, 0.17, 2.92, color));
      // Rear wing on a central pylon.
      p.body.push(box(1.0, 0.05, 0.34, 0, 0.98, -2.05, DARK));
      p.body.push(box(1.0, 0.04, 0.2, 0, 1.08, -2.15, color));
      p.body.push(box(0.1, 0.36, 0.14, 0, 0.72, -1.95, DARK));
      // Halo: a horizontal arc over the cockpit, a front pylon and two rear legs.
      const halo = new THREE.TorusGeometry(0.26, 0.028, 4, 10, Math.PI).rotateX(Math.PI / 2).scale(1, 1, 1.35).translate(0, 0.84, 0.2);
      p.body.push(coloured(halo, DARK), box(0.05, 0.22, 0.05, 0, 0.74, 0.55, DARK));
      p.body.push(coloured(new THREE.IcosahedronGeometry(0.15, 1).translate(0, 0.74, 0.3), 0xf2c94c));
      p.body.push(box(0.2, 0.04, 0.12, 0, 0.83, 0.32, TRIM));
      for (const s of [-1, 1]) {
        p.body.push(box(0.03, 0.22, 0.56, s * 0.95, 0.18, 3.0, color));
        p.body.push(box(0.04, 0.52, 0.56, s * 0.52, 0.86, -2.08, color));
        p.body.push(box(0.04, 0.2, 0.04, s * 0.26, 0.74, 0.2, DARK));
        p.body.push(box(0.2, 0.18, 0.04, s * 0.5, 0.32, 0.63, TRIM));
        p.body.push(box(0.12, 0.06, 0.08, s * 0.48, 0.64, 0.7, color), box(0.02, 0.1, 0.02, s * 0.46, 0.57, 0.7, DARK));
        // Wishbones out to the uprights.
        for (const [z, half] of [[d.front, 0.5], [d.rear, 0.45]] as const) {
          const x = s * (d.track / 2 - d.wheelW / 2 - half / 2 + 0.02);
          p.body.push(box(half, 0.025, 0.07, x, 0.42, z, DARK), box(half, 0.025, 0.07, x, 0.24, z + 0.05, DARK));
        }
      }
      p.lights.push(box(0.14, 0.08, 0.03, 0, 0.3, -2.27, TAIL));
      return p;
    }
    case 'truck': {
      const d = KIND_DIMS.truck;
      const p: Parts = { body: [], lights: [], blinkL: [], blinkR: [] };
      const cab: Shell = {
        keys: [
          [6.42, 0.6, 1.7, 2.3, 1.2, 1.12],
          [6.25, 0.6, 1.7, 3.0, 1.2, 1.1],
          [4.1, 0.6, 1.7, 3.05, 1.2, 1.1],
        ],
        glassTop: [[6.42, 6.25]],
        glassSide: [[6.25, 5.3]],
      };
      p.body.push(shell(cab, [d.front], d.wheelR, color));
      p.body.push(box(2.0, 0.45, 0.04, 0, 1.45, 6.43, TRIM));
      p.body.push(box(2.44, 0.3, 0.2, 0, 0.72, 6.45, DARK));
      p.body.push(box(2.3, 0.08, 0.3, 0, 3.0, 6.3, TRIM));
      p.body.push(box(2.5, 2.9, 10.2, 0, 2.25, -1.1, 0xd9dadb, { seg: [2, 2, 8] }));
      p.body.push(box(2.52, 0.22, 10.0, 0, 1.05, -1.1, color));
      p.body.push(box(2.3, 0.5, 12.6, 0, 0.55, -0.2, DARK));
      p.body.push(box(2.3, 0.15, 0.1, 0, 0.5, -6.25, 0x9a9da1));
      for (const s of [-1, 1]) {
        p.body.push(box(0.22, 0.3, 0.16, s * 1.32, 2.2, 6.0, TRIM));
        p.body.push(box(0.05, 0.22, 4.2, s * 1.2, 0.62, -1.6, 0x9a9da1));
        p.body.push(box(0.4, 0.45, 1.0, s * 1.0, 0.75, 3.3, 0xa8adb3));
        p.lights.push(box(0.35, 0.15, 0.05, s * 0.85, 1.0, 6.43, HEAD));
        p.lights.push(box(0.3, 0.15, 0.05, s * 1.0, 0.85, -6.22, TAIL));
      }
      p.blinkL.push([1.12, 1.0, 6.44], [1.2, 0.85, -6.22]);
      p.blinkR.push([-1.12, 1.0, 6.44], [-1.2, 0.85, -6.22]);
      return p;
    }
  }
}

export interface CarMaterials {
  body: THREE.Material;
  lights: THREE.Material;
  blink: THREE.Material;
}

export function createCarMaterials(): CarMaterials {
  return {
    // Satin paint: a soft sun highlight on each facet.
    body: new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.42, metalness: 0.05 }),
    lights: new THREE.MeshBasicMaterial({ vertexColors: true }),
    blink: new THREE.MeshBasicMaterial({ color: 0xffa31a }),
  };
}

/**
 * Low-poly car built entirely from code. The body is one merged mesh (one
 * draw call) with vertex colours; it keeps a copy of its original vertices
 * so collisions can dent it and a respawn can restore it.
 */
export class CarVisual {
  readonly root = new THREE.Group();
  /** Follows the ground (slope and banking) and carries the wheels and the body. */
  readonly chassis = new THREE.Group();
  /** Sprung body: adds its own suspension roll and pitch on top of the chassis. */
  readonly body = new THREE.Group();
  readonly bodyMesh: THREE.Mesh;
  readonly wheels: { steer: THREE.Group; spin: THREE.Mesh; front: boolean }[] = [];
  readonly blinkers: THREE.Mesh[][] = [[], []];
  readonly lights: THREE.Mesh | null;
  private original: Float32Array;
  private bodyGeo: THREE.BufferGeometry;
  private extraGeos: THREE.BufferGeometry[] = [];
  readonly dims: Dims;
  deformed = false;

  constructor(
    readonly kind: CarKind,
    color: number,
    mats: CarMaterials,
    separateWheels: boolean,
    lightsMaterial?: THREE.Material,
  ) {
    this.dims = KIND_DIMS[kind];
    const d = this.dims;
    const parts = buildParts(kind, color);
    const wheelGeo = wheelGeometry(d.wheelR, d.wheelW);
    const positions: [number, number, boolean][] = [
      [d.track / 2, d.front, true],
      [-d.track / 2, d.front, true],
      [d.track / 2, d.rear, false],
      [-d.track / 2, d.rear, false],
    ];
    if (kind === 'truck') positions.push([1, d.rear + 1.3, false], [-1, d.rear + 1.3, false], [1, 1.2, false], [-1, 1.2, false]);
    if (!separateWheels) {
      for (const [x, z] of positions) parts.body.push(wheelGeo.clone().translate(x, d.wheelR, z));
    }
    this.bodyGeo = mergeColoured(parts.body);
    this.original = (this.bodyGeo.getAttribute('position').array as Float32Array).slice();
    this.bodyMesh = new THREE.Mesh(this.bodyGeo, mats.body);
    this.bodyMesh.castShadow = true;
    this.body.add(this.bodyMesh);
    if (parts.lights.length) {
      const lg = mergeColoured(parts.lights);
      this.extraGeos.push(lg);
      this.lights = new THREE.Mesh(lg, lightsMaterial ?? mats.lights);
      this.body.add(this.lights);
    } else this.lights = null;
    const blinkGeo = new THREE.BoxGeometry(0.14, 0.1, 0.05);
    this.extraGeos.push(blinkGeo);
    parts.blinkL.forEach((p) => this.addBlink(0, p, blinkGeo, mats.blink));
    parts.blinkR.forEach((p) => this.addBlink(1, p, blinkGeo, mats.blink));
    this.root.add(this.chassis);
    this.chassis.add(this.body);

    if (separateWheels) {
      for (const [x, z, front] of positions) {
        const steer = new THREE.Group();
        steer.position.set(x, d.wheelR, z);
        const spin = new THREE.Mesh(wheelGeo, mats.body);
        spin.castShadow = true;
        steer.add(spin);
        this.chassis.add(steer);
        this.wheels.push({ steer, spin, front });
      }
      this.extraGeos.push(wheelGeo);
    } else wheelGeo.dispose();
  }

  private addBlink(side: number, p: [number, number, number], geo: THREE.BufferGeometry, mat: THREE.Material): void {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(p[0], p[1], p[2]);
    m.visible = false;
    this.body.add(m);
    this.blinkers[side].push(m);
  }

  /**
   * @param roll, pitch suspension attitude of the body (rad)
   * @param groundRoll, groundPitch attitude of the ground under the wheels (rad);
   *   rotation.x > 0 is nose down, rotation.z > 0 lowers the right side
   */
  setPose(x: number, y: number, z: number, heading: number, roll = 0, pitch = 0, groundRoll = 0, groundPitch = 0): void {
    this.root.position.set(x, y, z);
    this.root.rotation.set(0, heading, 0);
    this.chassis.rotation.set(groundPitch, 0, groundRoll);
    this.body.rotation.set(pitch, 0, roll);
  }

  /** @param drops vertical wheel travel (m) so each wheel touches its own patch of ground */
  setWheels(steer: number, spins: number[], drops?: number[]): void {
    for (let k = 0; k < this.wheels.length; k++) {
      const w = this.wheels[k];
      w.steer.rotation.y = w.front ? steer : 0;
      w.spin.rotation.x = spins[k] ?? 0;
      w.steer.position.y = this.dims.wheelR + (drops?.[k] ?? 0);
    }
  }

  /** Hazard lights: both sides flash together. */
  setHazard(on: boolean): void {
    for (const list of this.blinkers) for (const m of list) m.visible = on;
  }

  /** side: -1 right, 0 off, 1 left. `on` toggles the flash phase. */
  setBlinker(side: number, on: boolean): void {
    for (const m of this.blinkers[0]) m.visible = side === 1 && on;
    for (const m of this.blinkers[1]) m.visible = side === -1 && on;
  }

  /**
   * Dents the body around a local point (x, z) by pushing nearby vertices
   * along the local direction (dx, dz). Displacement is capped so cars stay
   * recognisable.
   */
  deform(lx: number, lz: number, dx: number, dz: number, amount: number): void {
    const pos = this.bodyGeo.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const radius = 1.1;
    const maxDisp = 0.28;
    for (let i = 0; i < pos.count; i++) {
      const k = i * 3;
      const ox = this.original[k];
      const oz = this.original[k + 2];
      const dist = Math.hypot(ox - lx, oz - lz);
      if (dist > radius) continue;
      const f = (1 - dist / radius) ** 2 * amount;
      let nx = arr[k] + dx * f;
      let nz = arr[k + 2] + dz * f;
      const ddx = nx - ox;
      const ddz = nz - oz;
      const len = Math.hypot(ddx, ddz);
      if (len > maxDisp) {
        nx = ox + (ddx / len) * maxDisp;
        nz = oz + (ddz / len) * maxDisp;
      }
      arr[k] = nx;
      arr[k + 2] = nz;
      arr[k + 1] = this.original[k + 1] - Math.min(0.06, f * 0.3);
    }
    pos.needsUpdate = true;
    this.bodyGeo.computeVertexNormals();
    this.deformed = true;
  }

  resetDeform(): void {
    if (!this.deformed) return;
    const pos = this.bodyGeo.getAttribute('position') as THREE.BufferAttribute;
    (pos.array as Float32Array).set(this.original);
    pos.needsUpdate = true;
    this.bodyGeo.computeVertexNormals();
    this.deformed = false;
  }

  dispose(): void {
    this.bodyGeo.dispose();
    for (const g of this.extraGeos) g.dispose();
  }
}
