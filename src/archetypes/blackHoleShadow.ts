import type {
  Archetype,
  ArchetypeConfig,
  ArchetypeFactory,
  NodeSpec,
  RenderHint,
  ResolvedParams,
} from '../core/archetype';
import { mulberry32 } from '../state/rng';

// Black Hole Shadow — what a thin disc of hot gas around a non-spinning black hole looks like from far away
// (Luminet 1979). The disc is flat and runs from the innermost stable orbit at 6 M outward, yet the picture
// is not a tilted ellipse: light from the part of the disc behind the hole is bent up and over it, so the far
// side stands up as an arch; light from the underside is bent right round and arrives as a thin ring hugging
// the shadow (the "ghost" image); and the side of the disc turning toward us is far brighter than the side
// turning away. The dark centre is the shadow, 3√3 M ≈ 5.196 M in radius, 2.6 times the horizon.
//
// Exact here: the paths of light (null geodesics of the Schwarzschild metric, integrated numerically), the
// gas on circular Keplerian orbits, the redshift (gravitational and Doppler together) and the brightness
// that goes with it, the disc's own glow with radius (Page and Thorne 1974), and which ghost rays the disc
// itself blocks. Approximate: each frame shows where the gas is now (the hours light takes to cross the
// system are ignored); particle colour follows the gas's own temperature and is not shifted by the redshift
// (brightness is); third and higher images, which pile up on the edge of the shadow, are left out; and the
// brightest 5% of the picture is clipped. Units: G = c = M = 1, so lengths are in M = GM/c².
//
// Sources: Luminet 1979, A&A 75, 228; Page and Thorne 1974, ApJ 191, 499.

export const B_CRIT = 3 * Math.sqrt(3); // impact parameter of the photon sphere: the shadow's radius
export const R_ISCO = 6; // innermost stable circular orbit
const R_MAX = 30; // largest disc the tables cover
const DEG = Math.PI / 180;
const NPSI = 720, DPSI = (2 * Math.PI) / NPSI; // ray angle grid: half a degree
const SUB = 4; // RK4 substeps per grid step
const CAP = 0.5; // u = 1/r at the horizon

/** One ray, traced back from a far observer: u = 1/r against the angle ψ swept round the hole, from
 *  u″ + u = 3u² with u(0) = 0, u′(0) = 1/b. Fills `out[k] = u(k·DPSI)`; after the ray escapes u = 0, and after
 *  it crosses the horizon u = 0.5. Returns the angle at which it escaped (or −1 if captured). */
export function traceRay(b: number, out?: Float32Array, nPsi = NPSI, dPsi = DPSI, sub = SUB): number {
  let u = 0, v = 1 / b;
  const h = dPsi / sub;
  if (out) out[0] = 0;
  for (let k = 1; k <= nPsi; k++) {
    for (let s = 0; s < sub; s++) {
      const k1u = v, k1v = -u + 3 * u * u;
      const u2 = u + 0.5 * h * k1u, v2 = v + 0.5 * h * k1v, k2u = v2, k2v = -u2 + 3 * u2 * u2;
      const u3 = u + 0.5 * h * k2u, v3 = v + 0.5 * h * k2v, k3u = v3, k3v = -u3 + 3 * u3 * u3;
      const u4 = u + h * k3u, v4 = v + h * k3v, k4u = v4, k4v = -u4 + 3 * u4 * u4;
      const un = u + (h / 6) * (k1u + 2 * k2u + 2 * k3u + k4u), vn = v + (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
      if (un < 0) { // escaped: the exact angle, by a straight line across this substep
        const esc = ((k - 1) * sub + s + u / (u - un)) * h;
        if (out) for (let q = k; q <= nPsi; q++) out[q] = 0;
        return esc;
      }
      if (un >= CAP) { if (out) for (let q = k; q <= nPsi; q++) out[q] = CAP; return -1; }
      u = un; v = vn;
    }
    if (out) out[k] = u;
  }
  return -1; // still circling at the end of the grid
}

/** The disc's own brightness with radius (Page and Thorne 1974, non-spinning hole), up to a constant:
 *  zero at 6 M, a peak near 9.55 M, falling as r⁻³ far out. */
export function discFlux(r: number): number {
  if (r <= R_ISCO) return 0;
  const s = Math.sqrt(r), s3 = Math.sqrt(3), s6 = Math.sqrt(6);
  return (s - s6 + (s3 / 2) * Math.log(((s + s3) * (s6 - s3)) / ((s - s3) * (s6 + s3)))) / ((r - 3) * r * r * s);
}

/** Observed over emitted frequency for gas on a circular orbit at r, for a photon whose angular momentum
 *  about the disc's axis (per unit energy) is lz. */
export function shift(r: number, lz: number): number {
  return Math.sqrt(1 - 3 / r) / (1 - lz / (r * Math.sqrt(r)));
}

const NR = 97, DR = (R_MAX - R_ISCO) / (NR - 1); // radii 6 … 30 M
const NG = NPSI / 2 + 1; // emission angle γ: 0 … π in half degrees

export interface LensTables {
  /** impact parameter of the direct image of a point at radius index i seen at angle index k from the line of sight */
  b1: Float32Array; d1: Float32Array; // d1 = ∂b1/∂r
  /** the same for the ghost image, which goes round the far side of the hole */
  b2: Float32Array; d2: Float32Array;
  /** radius at which the ghost ray passes through the disc's plane on its way out */
  rc: Float32Array;
}

let cache: LensTables | null = null;

/** Trace a fan of rays once, and turn it into "where does a point of the disc appear" tables. */
export function lensTables(): LensTables {
  if (cache) return cache;
  const bs: number[] = [];
  for (let b = 0.02; b <= 34.001; b += 0.04) bs.push(b);
  for (let k = 0; k <= 30; k++) { const e = Math.pow(10, -k / 4.5); bs.push(B_CRIT + e, B_CRIT - e); }
  bs.sort((x, y) => x - y);
  const nb = bs.length, W = NPSI + 1;
  const T = new Float32Array(nb * W);
  for (let i = 0; i < nb; i++) traceRay(bs[i], T.subarray(i * W, (i + 1) * W));
  const b1 = new Float32Array(NR * NG), b2 = new Float32Array(NR * NG), d1 = new Float32Array(NR * NG), d2 = new Float32Array(NR * NG), rc = new Float32Array(NR * NG);
  // u(Γ; b) falls as b grows, so the b that puts the ray at radius r after sweeping Γ is found by bisection.
  const solve = (uTarget: number, col: number, crossCol: number): [number, number] => {
    let lo = 0, hi = nb - 1;
    if (T[lo * W + col] <= uTarget) return [bs[0], 1e9];
    if (T[hi * W + col] > uTarget) return [bs[hi], 1e9];
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (T[mid * W + col] > uTarget) lo = mid; else hi = mid; }
    const ua = T[lo * W + col], ub = T[hi * W + col], f = ua > ub ? (ua - uTarget) / (ua - ub) : 0;
    const uc = crossCol >= 0 ? T[lo * W + crossCol] + f * (T[hi * W + crossCol] - T[lo * W + crossCol]) : 0;
    return [bs[lo] + f * (bs[hi] - bs[lo]), uc > 1e-6 ? 1 / uc : 1e9];
  };
  for (let i = 0; i < NR; i++) {
    const u = 1 / (R_ISCO + i * DR);
    for (let k = 0; k < NG; k++) {
      b1[i * NG + k] = k === 0 ? 0 : solve(u, k, -1)[0];
      const [b, cross] = solve(u, NPSI - k, NPSI / 2 - k); // the ghost sweeps 2π − γ, and is in the disc's plane again π earlier
      b2[i * NG + k] = b; rc[i * NG + k] = cross;
    }
  }
  for (let i = 0; i < NR; i++) for (let k = 0; k < NG; k++) {
    const a = Math.max(0, i - 1), c = Math.min(NR - 1, i + 1), q = i * NG + k;
    d1[q] = (b1[c * NG + k] - b1[a * NG + k]) / ((c - a) * DR);
    d2[q] = (b2[c * NG + k] - b2[a * NG + k]) / ((c - a) * DR);
  }
  cache = { b1, d1, b2, d2, rc };
  return cache;
}

const lookup = (t: Float32Array, r: number, gamma: number): number => {
  const x = Math.min(NR - 1.001, Math.max(0, (r - R_ISCO) / DR)), y = Math.min(NG - 1.001, Math.max(0, gamma / DPSI));
  const i = Math.floor(x), k = Math.floor(y), fx = x - i, fy = y - k, q = i * NG + k;
  return (t[q] * (1 - fy) + t[q + 1] * fy) * (1 - fx) + (t[q + NG] * (1 - fy) + t[q + NG + 1] * fy) * fx;
};

export interface ImagePoint { x: number; y: number; b: number; g: number; area: number; blocked: boolean }

/** Where a point of the disc (radius r, azimuth φ measured from the direction toward the observer) appears
 *  on the sky of an observer at `tilt` radians above the disc's plane: x to the right, y up, in M.
 *  `ghost` picks the image that went round the far side. g is observed/emitted frequency; `area` is how much
 *  picture a patch of disc makes, relative to the same patch face on in flat space. */
export function imageOf(r: number, phi: number, tilt: number, ghost: boolean, outer = R_MAX): ImagePoint {
  const L = lensTables(), st = Math.cos(tilt), ct = Math.sin(tilt); // sin and cos of the angle from the axis
  const c = Math.cos(phi), s = Math.sin(phi), mu = st * c, gamma = Math.acos(mu), sg = Math.sqrt(Math.max(1e-12, 1 - mu * mu));
  const b = lookup(ghost ? L.b2 : L.b1, r, gamma), dbdr = lookup(ghost ? L.d2 : L.d1, r, gamma), sign = ghost ? -1 : 1;
  const cross = ghost ? lookup(L.rc, r, gamma) : 0;
  return {
    x: (sign * b * s) / sg, y: (sign * b * -ct * c) / sg, b,
    g: shift(r, (-sign * b * st * s) / sg),
    area: Math.abs(b * dbdr * ct) / (r * sg * sg),
    blocked: ghost && cross > R_ISCO && cross < outer,
  };
}

// acos to 5e-5 rad (Abramowitz and Stegun 4.4.45), without the cost of the real thing in the per-particle loop
const facos = (x: number): number => {
  const a = x < 0 ? -x : x, v = Math.sqrt(1 - a) * (1.5707288 + a * (-0.2121144 + a * (0.074261 - 0.0187293 * a)));
  return x < 0 ? Math.PI - v : v;
};

const BINS = 1024; // radius levels; gas in a level turns together
const CLIP = 0.95; // the picture's brightness scale is this quantile of what the particles would show

class BlackHoleShadowArchetype implements Archetype {
  readonly id = 'blackHoleShadow';
  readonly kind = 'flow' as const;
  readonly particleCount: number;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly tables = lensTables();
  private readonly tilt: number; private readonly outer: number; private readonly physics: number;
  private readonly nDirect: number;
  private readonly rad: Float32Array; private readonly bin: Uint16Array; private readonly c0: Float32Array; private readonly s0: Float32Array;
  private readonly rank: Float32Array; private readonly root: Float32Array; // root = √(1 − 3/r)
  private readonly row: Uint16Array; private readonly frac: Float32Array; private readonly omega: Float32Array; // table row, and r^−1.5
  private readonly binOmega = new Float64Array(BINS); private readonly binC = new Float64Array(BINS); private readonly binS = new Float64Array(BINS);
  private g1 = 1; private g2 = 1; // brightness scales of the direct and the ghost image
  private readonly scale: number; // render units per M: the picture is fitted to the frame
  private t = 0; private shown = 0;

  constructor(config: ArchetypeConfig) {
    const p = config.params, n = config.particleCount;
    this.particleCount = n;
    this.tilt = Math.min(87, Math.max(3, p.tilt ?? 10)) * DEG;
    this.outer = Math.min(R_MAX, Math.max(10, p.outer ?? 20));
    this.physics = Math.round(p.physics ?? 0);
    const top = this.physics === 2 ? this.outer * Math.sin(this.tilt) : Math.max(9.6, imageOf(this.outer, Math.PI, this.tilt, false).y);
    this.scale = Math.min(1.55 / (this.outer + 1.3), 0.9 / top);
    this.positions = new Float32Array(n * 3); this.colors = new Float32Array(n * 3);
    this.rad = new Float32Array(n); this.bin = new Uint16Array(n); this.c0 = new Float32Array(n); this.s0 = new Float32Array(n);
    this.rank = new Float32Array(n); this.root = new Float32Array(n);
    this.row = new Uint16Array(n); this.frac = new Float32Array(n); this.omega = new Float32Array(n);
    const rng = mulberry32((config.seed ^ 0x51ed270b) >>> 0);

    // Radii are drawn with density r·√F, and each particle glows as √F, so the picture's brightness goes as F.
    const cdf = new Float64Array(BINS + 1), edge = (j: number) => R_ISCO + ((this.outer - R_ISCO) * j) / BINS;
    for (let j = 0; j < BINS; j++) { const r = 0.5 * (edge(j) + edge(j + 1)); cdf[j + 1] = cdf[j] + r * Math.sqrt(discFlux(r)); this.binOmega[j] = Math.pow(r, -1.5); }
    // streaks: in each level most of the gas sits in a few arcs, so the turning shows
    const arcs = new Float32Array(BINS * 4), widths = new Float32Array(BINS * 4);
    for (let q = 0; q < BINS * 4; q++) { arcs[q] = rng() * 2 * Math.PI; widths[q] = 0.15 + 0.7 * rng(); }
    let peak = 0; for (let r = R_ISCO; r <= this.outer; r += 0.05) peak = Math.max(peak, discFlux(r));
    const draw = (i: number) => {
      const target = rng() * cdf[BINS]; let lo = 0, hi = BINS;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (cdf[mid] <= target) lo = mid; else hi = mid; }
      const r = edge(lo) + rng() * (edge(lo + 1) - edge(lo));
      const a = rng() < 0.7 ? arcs[lo * 4 + Math.floor(rng() * 4)] + (rng() - 0.5) * widths[lo * 4 + Math.floor(rng() * 4)] : rng() * 2 * Math.PI;
      this.rad[i] = r; this.bin[i] = lo; this.c0[i] = Math.cos(a); this.s0[i] = Math.sin(a); this.rank[i] = rng(); this.root[i] = Math.sqrt(1 - 3 / r);
      const x = Math.min(NR - 1.001, (r - R_ISCO) / DR); this.row[i] = Math.floor(x); this.frac[i] = x - Math.floor(x); this.omega[i] = Math.pow(r, -1.5);
      // colour by the gas's own temperature, T ∝ F^¼: white-gold where it is hottest, deep orange at the rim
      const f = discFlux(r) / peak, heat = Math.pow(f, 0.25), glow = 0.6 + 3.6 * Math.sqrt(f);
      this.colors[i * 3] = glow * 1.0; this.colors[i * 3 + 1] = glow * (0.3 + 0.5 * heat); this.colors[i * 3 + 2] = glow * (0.06 + 0.5 * heat * heat * heat);
    };
    for (let i = 0; i < n; i++) draw(i);

    // Brightness scales: the 98th centile of (shift⁴ × picture area) over each image, from the particles themselves.
    this.spin(0);
    const sample = Math.min(n, 20000), q1 = new Float32Array(sample), q2 = new Float32Array(sample);
    for (let i = 0; i < sample; i++) { q1[i] = this.weigh(i, false); q2[i] = this.weigh(i, true); }
    q1.sort(); q2.sort();
    this.g1 = Math.max(1e-9, q1[Math.floor(CLIP * (sample - 1))]);
    this.g2 = Math.max(1e-9, q2[Math.floor(CLIP * (sample - 1))]);
    // Give each image particles in proportion to its scale, so that one particle means the same light in both.
    this.nDirect = this.physics === 2 ? n : Math.round((n * this.g1) / (this.g1 + this.g2));
    this.sync(Math.round(p.image ?? 0));
  }

  private spin(t: number): void { for (let j = 0; j < BINS; j++) { const a = this.binOmega[j] * t; this.binC[j] = Math.cos(a); this.binS[j] = Math.sin(a); } }

  /** shift⁴ × picture area for particle i (0 if the ray is blocked); used once, to set the brightness scales */
  private weigh(i: number, ghost: boolean): number {
    const j = this.bin[i], c = this.c0[i] * this.binC[j] - this.s0[i] * this.binS[j], s = this.s0[i] * this.binC[j] + this.c0[i] * this.binS[j];
    const st = Math.cos(this.tilt), ct = Math.sin(this.tilt), r = this.rad[i];
    const mu = st * c, sg2 = Math.max(1e-9, 1 - mu * mu), sg = Math.sqrt(sg2);
    if (this.physics === 2) { // no gravity: a plain tilted disc
      return ghost ? 0 : ct;
    }
    const L = this.tables, gamma = facos(mu);
    const y = Math.min(NG - 1.001, gamma / DPSI), k = Math.floor(y), fx = this.frac[i], fy = y - k, q = this.row[i] * NG + k;
    const tb = ghost ? L.b2 : L.b1, td = ghost ? L.d2 : L.d1;
    const b = (tb[q] * (1 - fy) + tb[q + 1] * fy) * (1 - fx) + (tb[q + NG] * (1 - fy) + tb[q + NG + 1] * fy) * fx;
    const dbdr = td[q] * (1 - fy) + td[q + 1] * fy;
    const sign = ghost ? -1 : 1;
    if (ghost) {
      const cross = (L.rc[q] * (1 - fy) + L.rc[q + 1] * fy) * (1 - fx) + (L.rc[q + NG] * (1 - fy) + L.rc[q + NG + 1] * fy) * fx;
      if (cross > R_ISCO && cross < this.outer) return 0; // the disc is in the way
    }
    let w = Math.abs(b * dbdr * ct) / (r * sg2);
    if (this.physics === 0) { const g = this.root[i] / (1 + (sign * b * st * s * this.omega[i]) / sg); w *= g * g * g * g; }
    return w;
  }

  // The per-frame loop: the same arithmetic as weigh(), written out flat because it runs for every particle.
  private sync(image: number): void {
    const pos = this.positions, n = this.particleCount, L = this.tables, nd = this.nDirect, k0 = this.scale;
    const st = Math.cos(this.tilt), ct = Math.sin(this.tilt), flat = this.physics === 2, beam = this.physics === 0, outer = this.outer;
    const bin = this.bin, c0 = this.c0, s0 = this.s0, bc = this.binC, bs = this.binS, rad = this.rad, row = this.row, frac = this.frac, rank = this.rank, root = this.root, om = this.omega, rc = L.rc;
    let shown = 0;
    for (let i = 0; i < n; i++) {
      const ghost = i >= nd, o = i * 3;
      let w = 0, x = 0, y = 0;
      if (!(ghost ? image === 1 || flat : image === 2)) {
        const j = bin[i], c = c0[i] * bc[j] - s0[i] * bs[j], s = s0[i] * bc[j] + c0[i] * bs[j], r = rad[i];
        if (flat) { x = r * s; y = -r * ct * c; w = ct; }
        else {
          const mu = st * c, sg2 = Math.max(1e-9, 1 - mu * mu), sg = Math.sqrt(sg2);
          const a = mu < 0 ? -mu : mu, v = Math.sqrt(1 - a) * (1.5707288 + a * (-0.2121144 + a * (0.074261 - 0.0187293 * a)));
          const gy = Math.min(NG - 1.001, (mu < 0 ? Math.PI - v : v) / DPSI), k = gy | 0, fy = gy - k, fx = frac[i], q = row[i] * NG + k;
          const tb = ghost ? L.b2 : L.b1, td = ghost ? L.d2 : L.d1, sign = ghost ? -1 : 1;
          const b = (tb[q] * (1 - fy) + tb[q + 1] * fy) * (1 - fx) + (tb[q + NG] * (1 - fy) + tb[q + NG + 1] * fy) * fx;
          const cross = ghost ? (rc[q] * (1 - fy) + rc[q + 1] * fy) * (1 - fx) + (rc[q + NG] * (1 - fy) + rc[q + NG + 1] * fy) * fx : 0;
          if (!(cross > R_ISCO && cross < outer)) {
            w = Math.abs(b * (td[q] * (1 - fy) + td[q + 1] * fy) * ct) / (r * sg2);
            if (beam) { const g = root[i] / (1 + (sign * b * st * s * om[i]) / sg), g2 = g * g; w *= g2 * g2; }
            x = (sign * b * s) / sg; y = (sign * b * -ct * c) / sg;
          }
        }
      }
      if (rank[i] * (ghost ? this.g2 : this.g1) < w) { pos[o] = x * k0; pos[o + 1] = y * k0; pos[o + 2] = 0; shown++; }
      else { pos[o] = 0; pos[o + 1] = -46; pos[o + 2] = 0; }
    }
    this.shown = shown;
  }

  step(dt: number, p: ResolvedParams): void {
    this.t += dt * (p.speed ?? 1) * 16; // 16 M of time a second at speed 1: the innermost orbit takes about six seconds
    this.spin(this.t);
    this.sync(Math.round(p.image ?? 0));
  }

  readPositions(): Float32Array { return this.positions; }
  readColors(): Float32Array { return this.colors; }
  readState(): Float64Array { return new Float64Array([this.t]); }
  loadState(s: Float64Array): void { if (s.length !== 1 || !Number.isFinite(s[0])) return; this.t = s[0]; this.spin(this.t); this.sync(0); }
  /** share of particles on screen, and the two brightness scales (for tests) */
  stats(): { shown: number; direct: number; g1: number; g2: number; scale: number } { return { shown: this.shown, direct: this.nDirect, g1: this.g1, g2: this.g2, scale: this.scale }; }
  getHierarchy(): NodeSpec[] {
    const what = this.physics === 2 ? 'no gravity: a plain tilted disc' : `shadow radius ${B_CRIT.toFixed(3)} M${this.physics === 1 ? ' · bending only' : ''}`;
    return [{ id: 'root', parentId: null, label: `Disc ${R_ISCO}–${this.outer} M seen from ${Math.round(this.tilt / DEG)}° above · ${what}`, stateOffset: 0, stateLength: 1 }];
  }
  renderHint(): RenderHint { return { geometry: 'points', pointSize: 0.011 }; }
  dispose(): void { /* buffers GC with the instance; the ray tables are shared */ }
}

export const blackHoleShadowFactory: ArchetypeFactory = {
  id: 'blackHoleShadow',
  label: 'Black Hole Shadow (Lensed Disc)',
  category: 'Spacetime',
  kind: 'flow',
  params: [
    { key: 'tilt', label: 'view above the disc (°)', min: 3, max: 87, step: 1, default: 10, rebuild: true },
    { key: 'outer', label: 'disc outer edge (M)', min: 10, max: 30, step: 1, default: 20, rebuild: true },
    { key: 'physics', label: 'physics', min: 0, max: 2, step: 1, default: 0, rebuild: true, options: { 'bending, redshift and beaming': 0, 'bending of light only': 1, 'no gravity (flat space)': 2 } },
    { key: 'image', label: 'images shown', min: 0, max: 2, step: 1, default: 0, options: { 'direct and ghost': 0, 'direct only': 1, 'ghost only': 2 } },
    { key: 'speed', label: 'speed', min: 0, max: 4, step: 0.25, default: 1 },
  ],
  defaultParticleCount: 90_000,
  particleCountOptions: [45_000, 90_000, 180_000],
  defaultDt: 0.016,
  defaultTrail: 0,
  bloom: 0.6,
  create: (config) => new BlackHoleShadowArchetype(config),
};
