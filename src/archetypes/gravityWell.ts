import type {
  Archetype,
  ArchetypeConfig,
  ArchetypeFactory,
  NodeSpec,
  RenderHint,
  ResolvedParams,
} from '../core/archetype';
import { mulberry32 } from '../state/rng';

// Gravity Well: the rubber sheet, with the real inner solar system on it.
//
// The sheet is an analogy with well-known limits (it explains gravity with gravity, and real orbits
// owe more to curved time than to curved space); the Learn notes say so. What it can show honestly,
// it shows with real numbers:
//  - the sheet's height is the Newtonian potential −Σ GM/d of the Sun, the planets and the Moon,
//    exactly, outside a small core round each body. Inside a core it is the potential of a ball of
//    even density, which keeps the depth finite.
//  - Mercury, Venus, Earth and Mars move on their real ellipses (JPL's mean elements for J2000, with
//    the orbits laid flat), starting where they were on 1 January 2000. One length unit is one
//    astronomical unit, so Kepler's third law gives each its real year.
//  - the Moon keeps its real month.
//  - a made-up comet with a one-year orbit shows Kepler's laws: dots mark its place at equal times.
// Not to scale, and stated in the notes: the planets' dents (their real mass ratios, all multiplied
// by DENT_GAIN), the sizes of the balls, and the Moon's distance.

export const HALF = 1.7; // half-width of the sheet, AU
export const YEAR_SECONDS = 10; // seconds per year at speed 1
export const DENT_GAIN = 50_000; // how much deeper the planets' dents are drawn than their masses dig
export const SUN_CORE = 0.25; // AU: inside this the Sun's dent is rounded off
export const HEIGHT_PER_UNIT = 0.28; // sheet height per unit of potential (GM_sun/AU), times the depth knob
export const GRID = 0.2; // AU between grid lines
export const MARKS = 36; // equal-time marks along the comet's orbit
const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

export interface Planet {
  name: string;
  a: number; // semi-major axis, AU
  e: number; // eccentricity
  L: number; // mean longitude at J2000, degrees
  peri: number; // longitude of perihelion, degrees
  mass: number; // in Sun masses
  radius: number; // in Earth radii
  col: [number, number, number];
}
// a, e, L and longitude of perihelion: JPL "Approximate Positions of the Planets", Table 1 (J2000).
// Earth's row is the Earth-Moon barycentre. Masses are 1 / (Sun-to-planet mass ratio).
export const PLANETS: Planet[] = [
  { name: 'Mercury', a: 0.38709927, e: 0.20563593, L: 252.2503235, peri: 77.45779628, mass: 1 / 6_023_600, radius: 0.383, col: [0.78, 0.74, 0.7] },
  { name: 'Venus', a: 0.72333566, e: 0.00677672, L: 181.9790995, peri: 131.60246718, mass: 1 / 408_524, radius: 0.95, col: [1.0, 0.85, 0.55] },
  { name: 'Earth', a: 1.00000261, e: 0.01671123, L: 100.46457166, peri: 102.93768193, mass: 1 / 332_946, radius: 1, col: [0.4, 0.65, 1.0] },
  { name: 'Mars', a: 1.52371034, e: 0.0933941, L: -4.55343205, peri: -23.94362959, mass: 1 / 3_098_700, radius: 0.532, col: [1.0, 0.5, 0.32] },
];
export const MOON = {
  month: 27.321661 / 365.2568983, // sidereal month in years (the year here is the Gaussian year, 365.2569 days)
  L: 218.316, // mean longitude at J2000, degrees
  drawnAt: 0.14, // AU from Earth in the picture; really 0.00257 AU
  mass: 1 / 332_946 / 81.3006,
  radius: 0.273,
};
export const COMET = { a: 1, peri: 28, L: 208 }; // made up: a one-year orbit that starts at its far point
const BALL = 0.04; // drawn radius of Earth, AU
const SUN_BALL = 0.09;

/** Solve Kepler's equation M = E − e·sin E for E (radians). */
export function kepler(M: number, e: number): number {
  let m = M % TAU;
  if (m > Math.PI) m -= TAU; else if (m < -Math.PI) m += TAU;
  let E = m + e * Math.sin(m);
  for (let k = 0; k < 12; k++) {
    const d = (E - e * Math.sin(E) - m) / (1 - e * Math.cos(E));
    E -= d;
    if (Math.abs(d) < 1e-14) break;
  }
  return E;
}

/** Place on a Kepler ellipse t years after J2000: [x, y] in AU, x toward longitude 0, y toward 90°. */
export function orbit(a: number, e: number, periDeg: number, LDeg: number, t: number): [number, number] {
  const E = kepler((LDeg - periDeg) * DEG + (TAU * t) / Math.pow(a, 1.5), e);
  const u = a * (Math.cos(E) - e), v = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const c = Math.cos(periDeg * DEG), s = Math.sin(periDeg * DEG);
  return [u * c - v * s, u * s + v * c];
}
export const planetAt = (k: number, t: number): [number, number] => orbit(PLANETS[k].a, PLANETS[k].e, PLANETS[k].peri, PLANETS[k].L, t);
export const cometAt = (e: number, t: number): [number, number] => orbit(COMET.a, e, COMET.peri, COMET.L, t);
/** The Moon's place relative to Earth in the picture, t years after J2000. */
export function moonOffset(t: number): [number, number] {
  const ang = MOON.L * DEG + (TAU * t) / MOON.month;
  return [MOON.drawnAt * Math.cos(ang), MOON.drawnAt * Math.sin(ang)];
}

/** Potential at distance² d2 from a body of strength mu (GM, Sun = 1) with a core of radius core. */
export function dent(mu: number, core: number, d2: number): number {
  return d2 >= core * core ? -mu / Math.sqrt(d2) : (-mu * (3 * core * core - d2)) / (2 * core * core * core);
}

export interface Body { x: number; y: number; mu: number; core: number }
/** Every body that dents the sheet, t years after J2000, in the plane of the orbits. */
export function bodies(planets: number, t: number): Body[] {
  const n = Math.max(2, Math.min(PLANETS.length, Math.round(planets)));
  const out: Body[] = [{ x: 0, y: 0, mu: 1, core: SUN_CORE }];
  for (let k = 0; k < n; k++) {
    const [x, y] = planetAt(k, t);
    out.push({ x, y, mu: PLANETS[k].mass * DENT_GAIN, core: 2 * BALL * PLANETS[k].radius });
  }
  if (n >= 3) {
    const [ex, ey] = planetAt(2, t), [mx, my] = moonOffset(t);
    out.push({ x: ex + mx, y: ey + my, mu: MOON.mass * DENT_GAIN, core: 2 * BALL * MOON.radius });
  }
  return out;
}
/** The potential the sheet draws at (x, y), in units of GM_sun/AU. */
export function potential(x: number, y: number, list: Body[]): number {
  let p = 0;
  for (const b of list) p += dent(b.mu, b.core, (x - b.x) * (x - b.x) + (y - b.y) * (y - b.y));
  return p;
}

/** How N particles are shared out, in buffer order. */
export function shares(N: number, planets: number): { grid: number; sun: number; planet: number; moon: number; comet: number; marks: number } {
  const n = Math.max(2, Math.min(PLANETS.length, Math.round(planets)));
  const sun = Math.floor(N * 0.05), moon = Math.floor(N * 0.008), planet = Math.floor((N * 0.1) / n);
  const comet = Math.floor(N * 0.008), marks = Math.floor((N * 0.027) / MARKS) * MARKS;
  return { grid: N - sun - moon - planet * n - comet - marks, sun, planet, moon, comet, marks };
}

class GravityWellArchetype implements Archetype {
  readonly id = 'gravityWell';
  readonly kind = 'flow' as const;
  readonly particleCount: number;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private planetCount = 4;
  private share = shares(256, 4);
  private gridXZ: Float64Array = new Float64Array(0);
  private sunL: Float64Array = new Float64Array(0);
  private bodyL: Float64Array = new Float64Array(0); // one unit ball, reused for every planet and the comet
  private moonL: Float64Array = new Float64Array(0);
  private markL: Float64Array = new Float64Array(0);
  private markXY: Float64Array = new Float64Array(MARKS * 2);
  private markE = -1;
  private depth = 0.55;
  private ecc = 0.6;
  private t = 0; // years since 1 January 2000
  private buildKey = '';
  private readonly seed: number;

  constructor(config: ArchetypeConfig) {
    const N = Math.max(256, config.particleCount);
    this.particleCount = N;
    this.positions = new Float32Array(N * 3);
    this.colors = new Float32Array(N * 3);
    this.seed = config.seed;
    this.rebuild(config.params);
  }

  private keyOf(p: ResolvedParams): string {
    return `${Math.round(p.planets ?? 4)}`;
  }

  private rebuild(p: ResolvedParams): void {
    this.planetCount = Math.max(2, Math.min(PLANETS.length, Math.round(p.planets ?? 4)));
    this.depth = p.depth ?? 0.55;
    this.ecc = Math.max(0, Math.min(0.65, p.comet ?? 0.6));
    this.buildKey = this.keyOf(p);
    const rng = mulberry32((this.seed ^ 0x6a09e667) >>> 0);
    const N = this.particleCount;
    const s = (this.share = shares(N, this.planetCount));
    this.gridXZ = new Float64Array(s.grid * 2);
    this.sunL = new Float64Array(s.sun * 3);
    this.bodyL = new Float64Array(Math.max(s.planet, s.comet) * 3);
    this.moonL = new Float64Array(s.moon * 3);
    this.markL = new Float64Array(s.marks * 3);
    const col = this.colors;
    let o = 0;
    const ball = (out: Float64Array, i: number, radius: number) => {
      const u = rng() * 2 - 1, az = rng() * TAU, sr = Math.sqrt(Math.max(0, 1 - u * u)), r = radius * Math.cbrt(rng());
      out[i * 3] = r * sr * Math.cos(az); out[i * 3 + 1] = r * u; out[i * 3 + 2] = r * sr * Math.sin(az);
    };
    // ── the sheet: scattered points, brighter along grid lines GRID apart ──
    for (let i = 0; i < s.grid; i++) {
      const x = (rng() * 2 - 1) * HALF, z = (rng() * 2 - 1) * HALF;
      this.gridXZ[i * 2] = x; this.gridXZ[i * 2 + 1] = z;
      const lines = Math.pow(Math.abs(Math.cos((Math.PI * x) / GRID)), 8) + Math.pow(Math.abs(Math.cos((Math.PI * z) / GRID)), 8);
      const v = 0.07 + 0.38 * Math.min(1, lines) + 0.04 * rng();
      col[o * 3] = v * 0.78; col[o * 3 + 1] = v * 0.6; col[o * 3 + 2] = v; // lavender weave
      o++;
    }
    // ── the Sun ──
    for (let i = 0; i < s.sun; i++) {
      ball(this.sunL, i, SUN_BALL);
      const v = 1.15 + 0.5 * rng();
      col[o * 3] = v * 1.05; col[o * 3 + 1] = v * 0.8; col[o * 3 + 2] = v * 0.42;
      o++;
    }
    // ── the planets: one unit ball, scaled per planet when drawn ──
    for (let i = 0; i < this.bodyL.length / 3; i++) ball(this.bodyL, i, 1);
    for (let k = 0; k < this.planetCount; k++) {
      const c = PLANETS[k].col;
      for (let i = 0; i < s.planet; i++) {
        const shade = 0.75 + 0.45 * rng();
        col[o * 3] = c[0] * shade; col[o * 3 + 1] = c[1] * shade; col[o * 3 + 2] = c[2] * shade;
        o++;
      }
    }
    // ── the Moon ──
    for (let i = 0; i < s.moon; i++) {
      ball(this.moonL, i, BALL * MOON.radius);
      const v = 0.55 + 0.3 * rng();
      col[o * 3] = v; col[o * 3 + 1] = v; col[o * 3 + 2] = v * 1.05;
      o++;
    }
    // ── the comet, and the marks of its place at equal times ──
    for (let i = 0; i < s.comet; i++) {
      const v = 1.3 + 0.6 * rng();
      col[o * 3] = v * 0.6; col[o * 3 + 1] = v * 1.0; col[o * 3 + 2] = v * 0.95;
      o++;
    }
    for (let i = 0; i < s.marks; i++) {
      ball(this.markL, i, 0.006);
      const v = 0.95 + 0.4 * rng();
      col[o * 3] = v * 0.55; col[o * 3 + 1] = v * 0.95; col[o * 3 + 2] = v * 0.9;
      o++;
    }
    this.markE = -1;
    this.syncPositions();
  }

  private syncPositions(): void {
    const pos = this.positions, s = this.share, n = this.planetCount, t = this.t;
    const scale = this.depth * HEIGHT_PER_UNIT;
    const list = bodies(n, t), nb = list.length;
    // the same potential as potential(), unrolled for the hundred thousand grid points
    const bx = new Float64Array(nb), bz = new Float64Array(nb), bmu = new Float64Array(nb), bc2 = new Float64Array(nb), bin = new Float64Array(nb);
    for (let k = 0; k < nb; k++) {
      const b = list[k];
      bx[k] = b.x; bz[k] = -b.y; bmu[k] = b.mu; bc2[k] = b.core * b.core; bin[k] = b.mu / (2 * b.core * b.core * b.core);
    }
    const height = (x: number, z: number): number => {
      let p = 0;
      for (let k = 0; k < nb; k++) {
        const dx = x - bx[k], dz = z - bz[k], d2 = dx * dx + dz * dz;
        p -= d2 >= bc2[k] ? bmu[k] / Math.sqrt(d2) : bin[k] * (3 * bc2[k] - d2);
      }
      return p * scale;
    };
    let o = 0;
    for (let i = 0; i < s.grid; i++, o++) {
      const x = this.gridXZ[i * 2], z = this.gridXZ[i * 2 + 1];
      pos[o * 3] = x; pos[o * 3 + 1] = height(x, z); pos[o * 3 + 2] = z;
    }
    const ySun = height(0, 0) + SUN_BALL * 1.1;
    for (let i = 0; i < s.sun; i++, o++) {
      pos[o * 3] = this.sunL[i * 3]; pos[o * 3 + 1] = ySun + this.sunL[i * 3 + 1]; pos[o * 3 + 2] = this.sunL[i * 3 + 2];
    }
    for (let k = 0; k < n; k++) {
      const size = BALL * PLANETS[k].radius, x = bx[k + 1], z = bz[k + 1], y = height(x, z) + size * 1.3;
      for (let i = 0; i < s.planet; i++, o++) {
        pos[o * 3] = x + this.bodyL[i * 3] * size; pos[o * 3 + 1] = y + this.bodyL[i * 3 + 1] * size; pos[o * 3 + 2] = z + this.bodyL[i * 3 + 2] * size;
      }
    }
    if (n >= 3) {
      const x = bx[nb - 1], z = bz[nb - 1], y = height(x, z) + BALL * MOON.radius * 1.3;
      for (let i = 0; i < s.moon; i++, o++) {
        pos[o * 3] = x + this.moonL[i * 3]; pos[o * 3 + 1] = y + this.moonL[i * 3 + 1]; pos[o * 3 + 2] = z + this.moonL[i * 3 + 2];
      }
    } else {
      for (let i = 0; i < s.moon; i++, o++) { pos[o * 3] = 0; pos[o * 3 + 1] = -46; pos[o * 3 + 2] = 0; } // no Earth, no Moon
    }
    const e = this.ecc;
    {
      const [cx, cy] = cometAt(e, t), size = 0.02, y = height(cx, -cy) + 0.03;
      for (let i = 0; i < s.comet; i++, o++) {
        pos[o * 3] = cx + this.bodyL[i * 3] * size; pos[o * 3 + 1] = y + this.bodyL[i * 3 + 1] * size; pos[o * 3 + 2] = -cy + this.bodyL[i * 3 + 2] * size;
      }
    }
    if (e !== this.markE) {
      for (let j = 0; j < MARKS; j++) { const [mx, my] = cometAt(e, (j + 0.5) / MARKS); this.markXY[j * 2] = mx; this.markXY[j * 2 + 1] = -my; }
      this.markE = e;
    }
    const per = s.marks / MARKS;
    for (let j = 0; j < MARKS; j++) {
      const x = this.markXY[j * 2], z = this.markXY[j * 2 + 1], y = height(x, z) + 0.014;
      for (let q = 0; q < per; q++, o++) {
        const i = j * per + q;
        pos[o * 3] = x + this.markL[i * 3]; pos[o * 3 + 1] = y + this.markL[i * 3 + 1]; pos[o * 3 + 2] = z + this.markL[i * 3 + 2];
      }
    }
  }

  step(dt: number, p: ResolvedParams): void {
    if (this.keyOf(p) !== this.buildKey) { this.rebuild(p); return; }
    this.depth = p.depth ?? 0.55;
    this.ecc = Math.max(0, Math.min(0.65, p.comet ?? 0.6));
    this.t += (dt * (p.speed ?? 1)) / YEAR_SECONDS;
    this.syncPositions();
  }

  readPositions(): Float32Array { return this.positions; }
  readColors(): Float32Array { return this.colors; }
  readState(): Float64Array { return new Float64Array([this.t]); }
  loadState(s: Float64Array): void {
    if (s.length !== 1 || !Number.isFinite(s[0])) return;
    this.t = s[0];
    this.syncPositions();
  }
  getHierarchy(): NodeSpec[] {
    return [{ id: 'root', parentId: null, label: 'Gravity well (the inner solar system on a rubber sheet)', stateOffset: 0, stateLength: 1 }];
  }
  renderHint(): RenderHint { return { geometry: 'points', pointSize: 0.0085 }; }
  dispose(): void { /* buffers GC with the instance */ }
}

export const gravityWellFactory: ArchetypeFactory = {
  id: 'gravityWell',
  label: 'Gravity Well',
  category: 'Orbital',
  kind: 'flow',
  params: [
    { key: 'depth', label: 'sheet depth (drawing only)', min: 0.2, max: 1.2, step: 0.02, default: 0.55 },
    { key: 'speed', label: 'speed', min: 0.1, max: 3, step: 0.05, default: 1 },
    { key: 'planets', label: 'planets', min: 2, max: 4, step: 1, default: 4, rebuild: true },
    { key: 'comet', label: "comet's orbit (0 = circle)", min: 0, max: 0.65, step: 0.01, default: 0.6 },
  ],
  defaultParticleCount: 120_000,
  particleCountOptions: [60_000, 120_000, 200_000],
  defaultDt: 0.016,
  defaultTrail: 0,
  clock: { scale: 1 / YEAR_SECONDS, unit: 'yr' },
  create: (config) => new GravityWellArchetype(config),
};
