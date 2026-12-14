import type {
  Archetype,
  ArchetypeConfig,
  ArchetypeFactory,
  NodeSpec,
  RenderHint,
  ResolvedParams,
} from '../core/archetype';
import { mulberry32 } from '../state/rng';

// White Hole. The time-reverse of a black hole, and the other half of the full Schwarzschild
// solution: a horizon that everything can leave and nothing can enter. None has ever been observed.
//
// What is drawn, in units G = c = 1 with every length and time measured in M:
//  - the funnel is Flamm's paraboloid w(r) = √(8M(r − 2M)) at true scale, so lengths along the
//    surface are the real distances of the space outside the horizon. Rings sit every M/2 of
//    circumference radius r; their spacing along the surface grows toward the throat.
//  - matter leaves the horizon on exact geodesics with energy E = 1 (the reverse of falling in from
//    rest far away) and angular momentum L per unit mass:
//        (dr/dτ)² = 2M/r − L²/r² + 2ML²/r³,     dφ/dτ = L/r².
//    With L = 0 this is r^(3/2) rising linearly in τ. Below L = 4M the matter escapes; at L = 4M it
//    winds onto the circular orbit at r = 4M; above it, it turns round inside 4M and falls back
//    through the black-hole horizon of the same solution.
//  - the matter leaves in pulses, one every PULSE of its own time, so the gaps between dashes show
//    its speed. A faint steady stream on the same paths shows their shape.
//  - "arrow of time" runs the same paths backwards: a black hole.
// The timing is the matter's own clock (proper time). Schwarzschild's time coordinate breaks down at
// the horizon. One path is integrated when a knob changes and every particle reads it by age.

export const R_EDGE = 1.9; // outer edge of the drawing, scene units
export const L_CRIT = 4; // angular momentum (in M) above which E = 1 matter cannot escape
export const RATE = 2.3; // M of the matter's own time per second, at speed 1
export const PULSE = 1.5; // M of its own time between pulses
export const CAP = 100; // M: how long a path that never leaves is followed
const DUTY = 0.3; // share of each pulse interval that emits
const TRACE = 0.22; // share of the matter drawn as a faint steady stream, so the whole path shows
const STREAMS = 32;
const RINGS_PER_M = 2;
const TAU = Math.PI * 2;

/** Height of Flamm's paraboloid at circumference radius r (r and the result in M). */
export function flamm(r: number): number {
  return Math.sqrt(Math.max(0, 8 * (r - 2)));
}

/** Distance measured along a radial line from the horizon out to r, in M: ∫ dr / √(1 − 2M/r). */
export function properDistance(r: number): number {
  if (r <= 2) return 0;
  return Math.sqrt(r * (r - 2)) + 2 * Math.log(Math.sqrt(r / 2) + Math.sqrt(r / 2 - 1));
}

/** (dr/dτ)² for E = 1 at radius r with angular momentum L (both in M). */
export function radialSpeedSq(r: number, L: number): number {
  return 2 / r - (L * L) / (r * r) + (2 * L * L) / (r * r * r);
}

/** Where matter with L > 4M stops rising, in M. NaN if it escapes. */
export function turnRadius(L: number): number {
  if (L <= L_CRIT) return NaN;
  return ((L * L) / 4) * (1 - Math.sqrt(1 - 16 / (L * L)));
}

export interface Flight {
  h: number; // spacing of the samples in the matter's own time, M
  n: number; // index of the last sample
  r: Float64Array;
  phi: Float64Array;
  T: number; // own time from leaving the horizon to the end of the path, M
  fate: 'escapes' | 'falls back' | 'circles';
  rTop: number; // largest radius reached
}

/** One path out of the horizon: RK4 on r″ = −M/r² + L²/r³ − 3ML²/r⁴, φ′ = L/r², from r = 2M, r′ = 1. */
export function flight(L: number, rEdge: number, cap = CAP, h = 0.01): Flight {
  const max = Math.ceil(cap / h) + 2;
  const rs = new Float64Array(max + 1), ps = new Float64Array(max + 1);
  const critical = Math.abs(L - L_CRIT) < 1e-9;
  const acc = (r: number) => -1 / (r * r) + (L * L) / (r * r * r) - (3 * L * L) / (r * r * r * r);
  const crit = (r: number) => (Math.SQRT2 * (4 - r)) / Math.pow(r, 1.5); // r′ at L = 4M: never negative
  let r = 2, v = 1, phi = 0, n = 0, rTop = 2;
  let fate: Flight['fate'] = 'circles';
  let T = cap;
  rs[0] = 2; ps[0] = 0;
  while (n < max) {
    let r1: number, v1 = v, p1: number;
    if (critical) {
      const k1 = crit(r), k2 = crit(r + 0.5 * h * k1), k3 = crit(r + 0.5 * h * k2), k4 = crit(r + h * k3);
      r1 = r + (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4);
      const rm = 0.5 * (r + r1);
      p1 = phi + (h / 6) * (L / (r * r) + (4 * L) / (rm * rm) + L / (r1 * r1));
    } else {
      const a1 = acc(r), w1 = L / (r * r);
      const rb = r + 0.5 * h * v, vb = v + 0.5 * h * a1, a2 = acc(rb), w2 = L / (rb * rb);
      const rc = r + 0.5 * h * vb, vc = v + 0.5 * h * a2, a3 = acc(rc), w3 = L / (rc * rc);
      const rd = r + h * vc, vd = v + h * a3, a4 = acc(rd), w4 = L / (rd * rd);
      r1 = r + (h / 6) * (v + 2 * vb + 2 * vc + vd);
      v1 = v + (h / 6) * (a1 + 2 * a2 + 2 * a3 + a4);
      p1 = phi + (h / 6) * (w1 + 2 * w2 + 2 * w3 + w4);
    }
    n++;
    rs[n] = r1; ps[n] = p1;
    if (r1 > rTop) rTop = r1;
    if (r1 >= rEdge) { fate = 'escapes'; T = (n - 1 + (rEdge - r) / (r1 - r)) * h; rTop = rEdge; break; }
    if (r1 <= 2) { fate = 'falls back'; T = (n - 1 + (r - 2) / (r - r1)) * h; break; }
    if (n * h >= cap) { T = cap; break; }
    r = r1; v = v1; phi = p1;
  }
  return { h, n, r: rs.subarray(0, n + 1), phi: ps.subarray(0, n + 1), T, fate, rTop };
}

/** How N particles are shared out, in buffer order: grid lines, surface dusting, horizon ring, matter. */
export function shares(N: number): { lines: number; fill: number; ring: number; matter: number } {
  const ring = Math.floor(N * 0.06), matter = Math.floor(N * 0.34), lines = Math.floor(N * 0.42);
  return { lines, fill: N - ring - matter - lines, ring, matter };
}

class WhiteHoleArchetype implements Archetype {
  readonly id = 'whiteHole';
  readonly kind = 'flow' as const;
  readonly particleCount: number;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private nStatic = 0; // funnel lines, fill and horizon ring: placed once
  private nEject = 0;
  private ejStream: Uint16Array = new Uint16Array(0);
  private ejU: Float64Array = new Float64Array(0); // which pulse, and where in it
  private ejSteady: Uint8Array = new Uint8Array(0); // 1 = part of the faint steady stream
  private ejSide: Float64Array = new Float64Array(0); // sideways offset within the stream, radians
  private ejLift: Float64Array = new Float64Array(0); // height above the surface, scene units
  private mass = 0.22;
  private spin = 2; // L, in M
  private arrow = 0; // 0 = white hole (matter leaves), 1 = black hole (the same paths reversed)
  private tau = 0; // the matter's own time, M
  private path: Flight = flight(2, R_EDGE / 0.22);
  private pathKey = '';
  private buildKey = '';
  private readonly seed: number;

  constructor(config: ArchetypeConfig) {
    const N = Math.max(64, config.particleCount);
    this.particleCount = N;
    this.positions = new Float32Array(N * 3);
    this.colors = new Float32Array(N * 3);
    this.seed = config.seed;
    this.rebuild(config.params);
  }

  private keyOf(p: ResolvedParams): string {
    return `${Math.round((p.mass ?? 0.22) * 200)}|${Math.round(p.arrow ?? 0)}`;
  }

  private rebuild(p: ResolvedParams): void {
    this.mass = Math.max(0.05, p.mass ?? 0.22);
    this.arrow = Math.round(p.arrow ?? 0) === 1 ? 1 : 0;
    this.spin = Math.max(0, p.spin ?? 2);
    this.buildKey = this.keyOf(p);
    this.pathKey = '';
    const M = this.mass, edge = R_EDGE / M; // edge of the drawing in M
    const y0 = -0.5 * M * flamm(edge); // the funnel is centred on the origin
    const rng = mulberry32((this.seed ^ 0x77a1ce11) >>> 0);
    const N = this.particleCount;
    const { lines: nLines, fill: nFill, ring: nRing, matter } = shares(N);
    this.nEject = matter;
    this.nStatic = nLines + nFill + nRing;
    const pos = this.positions, col = this.colors;
    let o = 0;
    const put = (r: number, th: number, lift: number, cr: number, cg: number, cb: number) => {
      pos[o * 3] = M * r * Math.cos(th);
      pos[o * 3 + 1] = y0 + M * flamm(r) + lift;
      pos[o * 3 + 2] = -M * r * Math.sin(th);
      col[o * 3] = cr; col[o * 3 + 1] = cg; col[o * 3 + 2] = cb;
      o++;
    };
    // radius at a given distance along the surface from the throat: w is arc-length friendly
    // (dℓ = √(1 + w²/16) dw), so tabulate ℓ(w) once and invert it
    const wEdge = flamm(edge), TAB = 512;
    const ell = new Float64Array(TAB + 1);
    for (let k = 0; k <= TAB; k++) { const w = (wEdge * k) / TAB; ell[k] = properDistance(2 + (w * w) / 8); }
    const rAtLength = (len: number): number => {
      let lo = 0, hi = TAB;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ell[mid] <= len) lo = mid; else hi = mid; }
      const w = (wEdge * (lo + (len - ell[lo]) / (ell[hi] - ell[lo]))) / TAB;
      return 2 + (w * w) / 8;
    };
    // ── the grid: rings every M/2 of r, and straight spokes. Points are shared out by length. ──
    const ringR: number[] = [];
    for (let k = 1; 2 + k / RINGS_PER_M < edge; k++) ringR.push(2 + k / RINGS_PER_M);
    ringR.push(edge);
    const SPOKES = STREAMS;
    let ringLen = 0;
    for (const r of ringR) ringLen += TAU * r;
    const spokeLen = SPOKES * ell[TAB];
    const nSpoke = Math.floor((nLines * spokeLen) / (ringLen + spokeLen));
    const nRings = nLines - nSpoke;
    for (let i = 0; i < nRings; i++) {
      let pick = rng() * ringLen, k = 0;
      while (k < ringR.length - 1 && pick > TAU * ringR[k]) { pick -= TAU * ringR[k]; k++; }
      const whole = Math.abs(ringR[k] - Math.round(ringR[k])) < 1e-9; // a ring at a whole number of M
      const v = (whole ? 0.34 : 0.17) + 0.06 * rng();
      put(ringR[k], rng() * TAU, 0, v * 0.55, v * 0.78, v * 0.95);
    }
    for (let i = 0; i < nSpoke; i++) {
      const s = Math.floor(rng() * SPOKES);
      const v = 0.15 + 0.05 * rng();
      put(rAtLength(rng() * ell[TAB]), ((s + 0.5) * TAU) / SPOKES, 0, v * 0.55, v * 0.78, v * 0.95);
    }
    // ── a faint even dusting of the surface itself (even by true area) ──
    for (let i = 0; i < nFill; i++) {
      let w = 0;
      for (let tries = 0; tries < 40; tries++) {
        w = rng() * wEdge;
        const weight = ((2 + (w * w) / 8) * Math.sqrt(1 + (w * w) / 16)) / (edge * Math.sqrt(1 + (wEdge * wEdge) / 16));
        if (rng() < weight) break;
      }
      const v = 0.035 + 0.035 * rng();
      put(2 + (w * w) / 8, rng() * TAU, 0, v * 0.55, v * 0.75, v * 0.9);
    }
    // ── the horizon, r = 2M: molten for the white hole, a cold rim for the black hole ──
    for (let i = 0; i < nRing; i++) {
      const v = 0.9 + 0.6 * rng();
      const r = 2 + 0.06 * rng() * rng();
      if (this.arrow === 0) put(r, rng() * TAU, (rng() - 0.5) * 0.012, v * 1.15, v * 0.52, v * 0.12);
      else put(r, rng() * TAU, (rng() - 0.5) * 0.012, v * 0.3, v * 0.24, v * 0.75);
    }
    // ── the matter: streams of pulses, every particle reading the one path by its age ──
    const n = this.nEject;
    this.ejStream = new Uint16Array(n);
    this.ejU = new Float64Array(n);
    this.ejSteady = new Uint8Array(n);
    this.ejSide = new Float64Array(n);
    this.ejLift = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      this.ejStream[i] = Math.floor(rng() * STREAMS);
      this.ejU[i] = rng();
      this.ejSide[i] = (rng() + rng() - 1) * 0.012;
      this.ejLift[i] = 0.006 + 0.014 * rng() * rng();
      this.ejSteady[i] = rng() < TRACE ? 1 : 0;
      const v = this.ejSteady[i] ? 0.2 + 0.1 * rng() : 0.85 + 0.65 * rng();
      if (this.arrow === 0) { col[o * 3] = v; col[o * 3 + 1] = v * 0.9; col[o * 3 + 2] = v * 0.72; }
      else { col[o * 3] = v * 0.7; col[o * 3 + 1] = v * 0.88; col[o * 3 + 2] = v; }
      o++;
    }
    this.syncEjecta();
  }

  private syncEjecta(): void {
    const M = this.mass, edge = R_EDGE / M;
    const L = this.spin;
    const key = `${L.toFixed(4)}|${edge.toFixed(4)}`;
    if (key !== this.pathKey) { this.path = flight(L, edge); this.pathKey = key; }
    const { h, n, r: rs, phi: ps, T } = this.path;
    const pulses = Math.max(1, Math.round(T / PULSE));
    const now = this.arrow === 0 ? this.tau : -this.tau; // a black hole is the same film run backwards
    const y0 = -0.5 * M * flamm(edge);
    const pos = this.positions;
    let o = this.nStatic;
    for (let i = 0; i < this.nEject; i++, o++) {
      const k = this.ejU[i] * pulses, whole = Math.floor(k);
      const left = this.ejSteady[i] ? this.ejU[i] * T : ((whole + DUTY * (k - whole)) * T) / pulses; // when it left the horizon
      let age = (now - left) % T;
      if (age < 0) age += T;
      const f = age / h, j = Math.min(n - 1, Math.floor(f)), frac = f - j;
      const r = Math.min(edge, rs[j] + (rs[j + 1] - rs[j]) * frac);
      const th = ((this.ejStream[i] * TAU) / STREAMS) + this.ejSide[i] + ps[j] + (ps[j + 1] - ps[j]) * frac;
      pos[o * 3] = M * r * Math.cos(th);
      pos[o * 3 + 1] = y0 + M * flamm(r) + this.ejLift[i];
      pos[o * 3 + 2] = -M * r * Math.sin(th);
    }
  }

  step(dt: number, p: ResolvedParams): void {
    if (this.keyOf(p) !== this.buildKey) { this.rebuild(p); return; }
    this.spin = Math.max(0, p.spin ?? 2);
    this.tau += dt * (p.speed ?? 1) * RATE;
    this.syncEjecta();
  }

  readPositions(): Float32Array { return this.positions; }
  readColors(): Float32Array { return this.colors; }
  readState(): Float64Array { return new Float64Array([this.tau]); }
  loadState(s: Float64Array): void {
    if (s.length !== 1 || !Number.isFinite(s[0])) return;
    this.tau = s[0];
    this.syncEjecta();
  }
  getHierarchy(): NodeSpec[] {
    return [{ id: 'root', parentId: null, label: 'White hole (time-reversed Schwarzschild)', stateOffset: 0, stateLength: 1 }];
  }
  renderHint(): RenderHint { return { geometry: 'points', pointSize: 0.008 }; }
  dispose(): void { /* buffers GC with the instance */ }
}

export const whiteHoleFactory: ArchetypeFactory = {
  id: 'whiteHole',
  label: 'White Hole',
  category: 'Spacetime',
  kind: 'flow',
  params: [
    { key: 'mass', label: 'mass (size of the hole in the picture)', min: 0.12, max: 0.4, step: 0.01, default: 0.22, rebuild: true },
    { key: 'spin', label: 'sideways motion L (in M)', min: 0, max: 6, step: 0.05, default: 2 },
    { key: 'arrow', label: 'arrow of time', min: 0, max: 1, step: 1, default: 0, rebuild: true, options: { 'white hole: everything leaves': 0, 'black hole: the same paths reversed': 1 } },
    { key: 'speed', label: 'speed', min: 0.2, max: 3, step: 0.05, default: 1 },
  ],
  defaultParticleCount: 90_000,
  particleCountOptions: [40_000, 90_000, 160_000],
  defaultDt: 0.016,
  defaultTrail: 0,
  bloom: 0.5,
  clock: { scale: RATE, unit: 'M' },
  create: (config) => new WhiteHoleArchetype(config),
};
