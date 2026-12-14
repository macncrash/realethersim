import type {
  Archetype,
  ArchetypeConfig,
  ArchetypeFactory,
  NodeSpec,
  RenderHint,
  ResolvedParams,
} from '../core/archetype';
import { mulberry32 } from '../state/rng';

// Expanding Universe (Horizons) — how far can we see, and what can ever reach us? A universe of matter, radiation
// and a cosmological constant (Friedmann–Lemaître–Robertson–Walker), run from the Big Bang to 40 billion years.
//
// Left, a map with us at the centre. Matter sits at fixed comoving positions and is drawn at its proper distance
// a(t)·χ, so it streams outward (in the comoving view it stands still). Three rings:
//   cyan    the Hubble sphere, where recession is exactly the speed of light;
//   violet  the particle horizon, the edge of what we can see so far: dim dust outside it, bright galaxies inside;
//   red     the event horizon, the edge of what we will ever see of the events happening now.
// The dotted rings are light heading straight for us. Amber light is losing ground: the space between it and us
// grows faster than it can cross. It turns green where it starts to gain, which is exactly where the cyan ring
// sweeps over it, and then it arrives. Red light never arrives. Five rings are on their way from the start; three
// more are sent at today's date, from inside the Hubble sphere, from between it and the event horizon, and from
// beyond the event horizon. The rim of the map flashes at today.
// Right, the same thing as a chart: distance across, time upward, the three horizons as curves, each ring of light
// as a track (the teardrops), faint tracks for galaxies 10 to 60 Gly away today, a line rising through it for the
// present moment and a dashed line for today. Ticks are 10 Gly and 10 Gyr apart.
//
// Exact, to the accuracy of the numerical integration (the tests hold it to closed forms to better than a part
// in a million): the scale factor a(t) from the Friedmann equation, the three horizon distances, and the paths of
// the light. Assumed or approximate: the universe is perfectly smooth; radiation is photons plus three massless
// neutrino species; universes that recollapse or have no Big Bang are outside the knobs' range; in a curved
// universe the map is drawn by radial distance (like a polar map of the Earth), so circles on it are not their
// true length round; the dust and the galaxies are two separate uniform samples of the same matter.
// Sources: Davis and Lineweaver, Publ. Astron. Soc. Australia 21, 97 (2004); Planck Collaboration 2018 results VI,
// Astron. Astrophys. 641, A6 (2020).

/** 1/(1 km/s/Mpc) in Gyr (Julian years, 1 Mpc = 3.0856775814913673e19 km). With c = 1 Gly/Gyr it is also c/H0 in Gly. */
export const HUBBLE_TIME_GYR = 977.7922216807891;
/** Ωr h²: photons at 2.7255 K (2.473e-5) times 1 + 3.046 (7/8)(4/11)^(4/3) for three massless neutrino species. */
export const OMEGA_R_H2 = 4.184e-5;

const GX = [0, 0.5384693101056831, -0.5384693101056831, 0.906179845938664, -0.906179845938664];
const GW = [0.5688888888888889, 0.4786286704993665, 0.4786286704993665, 0.2369268850561891, 0.2369268850561891];

export type Fate = 'expands' | 'recollapses' | 'noBigBang';

/** A Friedmann universe. Distances in Gly, times in Gyr, c = 1. Everything is a function of the scale factor a (a = 1 today). */
export class Cosmology {
  readonly Ok: number;
  /** Hubble time 1/H0 (Gyr), which is also the Hubble radius today c/H0 (Gly) */
  readonly tH: number;
  readonly fate: Fate;
  constructor(readonly H0: number, readonly Om: number, readonly OL: number, readonly Or = 0) {
    const k = 1 - Om - OL - Or;
    this.Ok = Math.abs(k) < 1e-12 ? 0 : k;
    this.tH = HUBBLE_TIME_GYR / H0;
    this.fate = this.findFate();
  }
  /** a⁴E² = Ωr + Ωm a + Ωk a² + ΩΛ a⁴ */
  P(a: number): number { return this.Or + a * (this.Om + a * (this.Ok + a * a * this.OL)); }
  /** E = H/H0 */
  E(a: number): number { return Math.sqrt(this.P(a)) / (a * a); }
  /** curvature radius today (Gly); Infinity when flat */
  get curvatureRadius(): number { return this.Ok === 0 ? Infinity : this.tH / Math.sqrt(Math.abs(this.Ok)); }

  // E² as a function of u = 1/a is g(u) = Ωr u⁴ + Ωm u³ + Ωk u² + ΩΛ. It has at most one turning point at u > 0,
  // and only when Ωk < 0. If g reaches zero there the expansion stops: in the future (u < 1) or in the past.
  private findFate(): Fate {
    const { Or, Om, Ok, OL } = this;
    if (OL < 0) return 'recollapses';
    if (Ok >= 0) return 'expands';
    if (Om === 0 && Or === 0) return 'noBigBang';
    const u = (-4 * Ok) / (3 * Om + Math.sqrt(9 * Om * Om - 32 * Or * Ok));
    const g = OL + u * u * (Ok + u * (Om + u * Or));
    return g > 0 ? 'expands' : u < 1 ? 'recollapses' : 'noBigBang';
  }

  // ∫₀^a da / (a^q E) with q = 1 (time) or 2 (conformal time), by the substitution a = s², which removes the
  // square-root behaviour at the Big Bang, and Gauss–Legendre panels fine enough to resolve matter–radiation equality.
  private fromBang(a: number, q: 1 | 2): number {
    const s1 = Math.sqrt(a), sc = Math.min(s1, 0.25);
    let sum = this.panels(0, sc, 160, q);
    if (s1 > sc) sum += this.panels(sc, s1, Math.min(6000, 60 + Math.ceil(60 * (s1 - sc))), q);
    return sum;
  }
  private panels(lo: number, hi: number, n: number, q: 1 | 2): number {
    const h = (hi - lo) / n; let sum = 0;
    for (let i = 0; i < n; i++) {
      const mid = lo + (i + 0.5) * h;
      for (let g = 0; g < 5; g++) { const s = mid + 0.5 * h * GX[g], a = s * s; sum += (GW[g] * 2 * s * (q === 1 ? a : 1)) / Math.sqrt(this.P(a)); }
    }
    return sum * 0.5 * h;
  }

  /** cosmic time since the Big Bang at scale factor a (Gyr); age(1) is the age today */
  age(a: number): number {
    if (this.Om === 0 && this.Or === 0 && this.Ok <= 0) return Infinity; // de Sitter: no beginning
    return this.tH * this.fromBang(a, 1);
  }
  // ∫ da / (a^q E) from a1 to a2, in the variable ln a (for stretches that do not start at the Big Bang)
  private between(a1: number, a2: number, q: 1 | 2): number {
    const x1 = Math.log(a1), x2 = Math.log(a2), n = 100 + Math.ceil(50 * Math.abs(x2 - x1)), h = (x2 - x1) / n;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const mid = x1 + (i + 0.5) * h;
      for (let g = 0; g < 5; g++) { const a = Math.exp(mid + 0.5 * h * GX[g]); sum += (GW[g] * (q === 1 ? a * a : a)) / Math.sqrt(this.P(a)); }
    }
    return sum * 0.5 * h;
  }
  /** cosmic time taken to expand from a1 to a2 (Gyr) */
  time(a1: number, a2: number): number { return this.tH * this.between(a1, a2, 1); }
  /** comoving distance light covers while the universe expands from a1 to a2 (Gly) */
  lightTravel(a1: number, a2: number): number { return this.tH * this.between(a1, a2, 2); }
  /** conformal time η = ∫ c dt/a since the Big Bang (Gly): the comoving distance light has covered, i.e. the comoving particle horizon */
  eta(a: number): number {
    if (this.Om === 0 && this.Or === 0) return Infinity; // nothing to slow the early expansion: no particle horizon
    return this.tH * this.fromBang(a, 2);
  }
  /** η(∞) − η(a) (Gly): the comoving distance light can still cover, i.e. the comoving event horizon. Infinity when there is none. */
  etaAhead(a: number): number {
    if (this.fate !== 'expands') return NaN;
    if (this.OL <= 0) return Infinity;
    if (a < 1) return this.etaAhead(1) + this.lightTravel(a, 1);
    const n = 240, h = 1 / a / n; let sum = 0;
    for (let i = 0; i < n; i++) {
      const mid = (i + 0.5) * h;
      for (let g = 0; g < 5; g++) { const u = mid + 0.5 * h * GX[g]; sum += GW[g] / Math.sqrt(this.OL + u * u * (this.Ok + u * (this.Om + u * this.Or))); }
    }
    return this.tH * sum * 0.5 * h;
  }
  /** proper radius of the Hubble sphere c/H (Gly) */
  hubbleRadius(a: number): number { return (this.tH * a * a) / Math.sqrt(this.P(a)); }
  /** proper distance to the particle horizon (Gly) */
  particleHorizon(a: number): number { return a * this.eta(a); }
  /** proper distance to the event horizon (Gly); Infinity when there is none */
  eventHorizon(a: number): number { return a * this.etaAhead(a); }
  /** recession speed, in units of c, of a galaxy at proper distance d (Gly): v = H d */
  recession(a: number, d: number): number { return d / this.hubbleRadius(a); }
  /** scale factor at which the comoving distance from us (looking back from today) is chi (Gly) */
  scaleAtDistance(chi: number): number {
    const target = this.eta(1) - chi; let lo = -40, hi = 0;
    for (let i = 0; i < 60; i++) { const m = 0.5 * (lo + hi); if (this.eta(Math.exp(m)) < target) lo = m; else hi = m; }
    return Math.exp(0.5 * (lo + hi));
  }
  /** proper distance at scale factor a of light sent straight at us at aEmit from proper distance dEmit (negative once it has passed us) */
  photonDistance(aEmit: number, dEmit: number, a: number): number { return a * (dEmit / aEmit - (this.eta(a) - this.eta(aEmit))); }
  /** scale factor at which that light arrives; Infinity if it never does */
  arrival(aEmit: number, dEmit: number): number {
    const chi = dEmit / aEmit;
    if (chi >= this.etaAhead(aEmit)) return Infinity;
    const target = this.eta(aEmit) + chi; let lo = Math.log(aEmit), hi = lo + 1;
    while (this.eta(Math.exp(hi)) < target) { hi += 1; if (hi > 60) return Infinity; }
    for (let i = 0; i < 60; i++) { const m = 0.5 * (lo + hi); if (this.eta(Math.exp(m)) < target) lo = m; else hi = m; }
    return Math.exp(0.5 * (lo + hi));
  }
}

/** Flat ΛCDM: ΩΛ = 1 − Ωm − Ωr. */
export function flatLCDM(H0: number, Om: number, Or = OMEGA_R_H2 / ((H0 / 100) * (H0 / 100))): Cosmology {
  return new Cosmology(H0, Om, 1 - Om - Or, Or);
}

/** The universe the knobs describe. Curvature is Ωk = 1 − Ωm − ΩΛ as the knobs read; the small radiation density
 *  Ωr = 4.184e-5/h² is taken out of ΩΛ (out of Ωm when there is no Λ to take it from), so that knobs adding up to 1
 *  give an exactly flat universe. A setting that would recollapse falls back to the flat universe with the same ΩΛ. */
export function cosmologyFromKnobs(H0: number, Om: number, OL: number): Cosmology {
  const h0 = Math.min(120, Math.max(30, H0)), Or = OMEGA_R_H2 / ((h0 / 100) * (h0 / 100));
  let m = Math.min(1, Math.max(0.01, Om)), l = Math.min(1, Math.max(0, OL));
  if (l >= Or) l -= Or; else m -= Or;
  const c = new Cosmology(h0, m, l, Or);
  return c.fate === 'expands' ? c : new Cosmology(h0, 1 - Or - l, l, Or);
}

/** a(t) and η(t) on a table, for a universe with a Big Bang: the Friedmann equation da/dt = a H(a) and dη/dt = c/a
 *  integrated by fourth-order Runge–Kutta in the variable u = t^(1/3), in which both are smooth through the matter era. */
export class ExpansionHistory {
  readonly a: Float64Array; readonly eta: Float64Array;
  private readonly du: number;
  cosmo!: Cosmology;
  /** age today, particle horizon today (comoving = proper), and η(∞) (Infinity with no event horizon) */
  t0 = 0; eta0 = 0; etaInf = Infinity;
  constructor(readonly tMax: number, readonly n = 2048) {
    this.a = new Float64Array(n + 1); this.eta = new Float64Array(n + 1); this.du = Math.cbrt(tMax) / n;
  }
  build(c: Cosmology): void {
    this.cosmo = c;
    const { a, eta, du, n } = this, tH = c.tH;
    a[0] = 0; eta[0] = 0;
    let lo = -60, hi = 5; const t1 = du * du * du; // the first entry by quadrature: the scale factor whose age is t1
    for (let i = 0; i < 60; i++) { const m = 0.5 * (lo + hi); if (c.age(Math.exp(m)) < t1) lo = m; else hi = m; }
    let y = Math.exp(0.5 * (lo + hi)), e = c.eta(y);
    a[1] = y; eta[1] = e;
    for (let i = 1; i < n; i++) {
      const sub = i < 48 ? 8 : 2, h = du / sub;
      for (let s = 0; s < sub; s++) {
        const u = i * du + s * h, um = u + 0.5 * h, ue = u + h;
        const k1 = (3 * u * u * Math.sqrt(c.P(y))) / (y * tH), l1 = (3 * u * u) / y;
        const y2 = y + 0.5 * h * k1, k2 = (3 * um * um * Math.sqrt(c.P(y2))) / (y2 * tH), l2 = (3 * um * um) / y2;
        const y3 = y + 0.5 * h * k2, k3 = (3 * um * um * Math.sqrt(c.P(y3))) / (y3 * tH), l3 = (3 * um * um) / y3;
        const y4 = y + h * k3, k4 = (3 * ue * ue * Math.sqrt(c.P(y4))) / (y4 * tH), l4 = (3 * ue * ue) / y4;
        y += (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4); e += (h / 6) * (l1 + 2 * l2 + 2 * l3 + l4);
      }
      a[i + 1] = y; eta[i + 1] = e;
    }
    this.t0 = c.age(1); this.eta0 = c.eta(1); this.etaInf = this.eta0 + c.etaAhead(1);
  }
  private at(table: Float64Array, t: number): number {
    const x = Math.cbrt(Math.min(this.tMax, Math.max(0, t))) / this.du, i = Math.min(this.n - 1, Math.floor(x)), f = x - i;
    return table[i] + f * (table[i + 1] - table[i]);
  }
  /** scale factor at cosmic time t (Gyr) */
  aAt(t: number): number { return this.at(this.a, t); }
  /** conformal time (Gly) at cosmic time t */
  etaAt(t: number): number { return this.at(this.eta, t); }
  /** cosmic time at which the conformal time reaches e; Infinity if that is after the end of the table */
  timeOfEta(e: number): number {
    const tab = this.eta, n = this.n;
    if (!(e < tab[n])) return Infinity;
    let lo = 0, hi = n;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tab[m] <= e) lo = m; else hi = m; }
    const u = (lo + (e - tab[lo]) / (tab[hi] - tab[lo])) * this.du;
    return u * u * u;
  }
}

const CYCLE = 40; // Gyr: the Big Bang to 40 billion years, then again
const T_START = 0.5;
const MX = -0.72, MR = 0.95; // the map: centre and radius
/** where the map is drawn (render units), for anything that wants to read distances back off the picture */
export const MAP = { x: MX, y: 0, radius: MR };
const CX0 = 0.56, CX1 = 1.66, CY0 = -0.86, CY1 = 0.86; // the chart
// Matter is drawn twice, each uniform in comoving area. Dim dust, single particles out to the area of a flat disc
// 500 Gly in radius, is shown where the particle horizon has not yet reached: the universe we cannot see so far.
// Bright galaxies, small clusters out to the area of a 125 Gly disc (beyond the edge of the largest map), are
// shown where it has. So the violet ring is the edge of the lit region. The sample of dust is finite, and at the
// very start its edge would be inside the map, looking like a ball bursting into empty space, which is exactly
// the wrong idea; so in proper distance the dust is left out until the sample fills the map (0.25 Gyr by default).
const NEAR = 125, FAR = 500, LIT = 6, GALAXY_SHARE = 0.4; // share of the matter particles spent on galaxies
const PRIMORDIAL = [0.5, 0.75, 1, 1.25, 1.5]; // light on its way from the start: arrival conformal time, in units of today's
const NF = PRIMORDIAL.length + 3; // plus three rings sent today
const WORLD = [10, 20, 30, 40, 50, 60]; // comoving distances (Gly) of the galaxies whose worldlines the chart shows
const NR = 2400; // particles per horizon ring
const DOTS = 48, PER_DOT = 8, FRONT = DOTS * PER_DOT; // a ring of light is 48 photons
const NC = 1200, NL = 420, NW = 150, NMARK = 20, NS = 640; // chart: per horizon curve, per light track, per worldline, per marker; samples per curve
const N_RIM = 900, N_FLASH = 2400, N_US = 40, N_AXIS = 300, N_TICK = 24, T_TICKS = 3, D_TICKS = 12, N_NOW = 400, N_TODAY = 160;
const FIXED = N_RIM + N_FLASH + N_US + 3 * NR + NF * 3 * FRONT + 2 * N_AXIS + (T_TICKS + D_TICKS) * N_TICK + 3 * NC + NF * 3 * NL + NF * 3 * NMARK + WORLD.length * NW + N_NOW + N_TODAY;
const GOLDEN = 0.6180339887498949;
/** The fixed colours: light on the map (amber losing ground, green gaining, red never arriving), the three rings, and the unseen dust. */
export const COLOURS = {
  amber: [2.6, 1.6, 0.2], green: [0.35, 2.4, 0.7], red: [2.6, 0.25, 0.3],
  hubble: [0.12, 1.25, 1.7], event: [2.0, 0.16, 0.22], particle: [1.15, 0.5, 2.4], dust: [0.42, 0.5, 1.05], flash: [1.6, 1.6, 1.6],
};

class ExpandingUniverseArchetype implements Archetype {
  readonly id = 'expandingUniverse';
  readonly kind = 'flow' as const;
  readonly particleCount: number;
  readonly history = new ExpansionHistory(CYCLE);
  cosmo!: Cosmology;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private t = T_START;
  private h0 = NaN; private om = NaN; private ol = NaN; private view = 0; private scale = 30; private speed = 1.5;
  private chartDirty = true;
  // galaxies, then dust: a fixed share of comoving area and a direction each; χ follows from the curvature
  private readonly near: number; private readonly ng: number;
  private readonly gArea: Float64Array; private readonly gCos: Float32Array; private readonly gSin: Float32Array; private readonly gChi: Float32Array;
  private chiMax = Infinity; // the antipode, in a closed universe
  private dustEdge = FAR; // how far out the dust goes (Infinity when it covers a whole closed universe)
  // light: conformal time of arrival C (so comoving distance is C − η), time of emission, and whether it ever arrives
  private readonly fC = new Float64Array(NF); private readonly fEmit = new Float64Array(NF); private readonly fNever = new Uint8Array(NF);
  // fixed shapes
  private readonly ringCos = new Float32Array(NR); private readonly ringSin = new Float32Array(NR); private readonly ringJit = new Float32Array(NR);
  private readonly dotX = new Float32Array(FRONT); private readonly dotY = new Float32Array(FRONT);
  private readonly sx = new Float64Array(NS); private readonly sy = new Float64Array(NS); private readonly st = new Float64Array(NS); private readonly sl = new Float64Array(NS); private readonly sok = new Uint8Array(NS);
  // where each block of particles starts
  private readonly oFar: number; private readonly oRim: number; private readonly oFlash: number; private readonly oUs: number; private readonly oRing: number;
  private readonly oFront: number; private readonly oAxis: number; private readonly oTick: number; private readonly oCurve: number; private readonly oTrack: number;
  private readonly oMark: number; private readonly oWorld: number; private readonly oNow: number; private readonly oToday: number;

  constructor(config: ArchetypeConfig) {
    const count = Math.max(FIXED + 20_000, config.particleCount);
    this.particleCount = count;
    this.positions = new Float32Array(count * 3); this.colors = new Float32Array(count * 3);
    const near = this.near = Math.floor((GALAXY_SHARE * (count - FIXED)) / LIT), far = count - FIXED - near * LIT, ng = this.ng = near + far;
    this.oFar = near * LIT;
    let o = count - FIXED;
    this.oRim = o; o += N_RIM; this.oFlash = o; o += N_FLASH; this.oUs = o; o += N_US; this.oRing = o; o += 3 * NR;
    this.oFront = o; o += NF * 3 * FRONT; this.oAxis = o; o += 2 * N_AXIS; this.oTick = o; o += (T_TICKS + D_TICKS) * N_TICK;
    this.oCurve = o; o += 3 * NC; this.oTrack = o; o += NF * 3 * NL; this.oMark = o; o += NF * 3 * NMARK;
    this.oWorld = o; o += WORLD.length * NW; this.oNow = o; o += N_NOW; this.oToday = o;

    const rng = mulberry32((config.seed ^ 0x51ed270b) >>> 0);
    this.gArea = new Float64Array(ng); this.gCos = new Float32Array(ng); this.gSin = new Float32Array(ng); this.gChi = new Float32Array(ng);
    const aNear = Math.PI * NEAR * NEAR, aFar = Math.PI * FAR * FAR;
    for (let i = 0; i < ng; i++) { this.gArea[i] = (i < near ? aNear : aFar) * rng(); const ph = 2 * Math.PI * rng(); this.gCos[i] = Math.cos(ph); this.gSin[i] = Math.sin(ph); }
    for (let k = 0; k < NR; k++) { const th = 2 * Math.PI * ((k * GOLDEN) % 1); this.ringCos[k] = Math.cos(th); this.ringSin[k] = Math.sin(th); this.ringJit[k] = (rng() - 0.5) * 0.006; }
    for (let k = 0; k < FRONT; k++) { const r = 0.008 * Math.sqrt(rng()), th = 2 * Math.PI * rng(); this.dotX[k] = r * Math.cos(th); this.dotY[k] = r * Math.sin(th); }

    // colours, once
    const col = this.colors;
    const paint = (from: number, n: number, r: number, g: number, b: number) => { for (let k = from; k < from + n; k++) { col[k * 3] = r; col[k * 3 + 1] = g; col[k * 3 + 2] = b; } };
    const light = [COLOURS.amber, COLOURS.green, COLOURS.red], rings = [COLOURS.hubble, COLOURS.event, COLOURS.particle], dust = COLOURS.dust;
    for (let i = 0; i < near; i++) { const v = 0.7 + 0.6 * rng(); paint(i * LIT, LIT, 1.3 * v, 1.4 * v, 1.8 * v); }
    paint(this.oFar, far, dust[0], dust[1], dust[2]);
    paint(this.oRim, N_RIM, 0.3, 0.35, 0.55); paint(this.oFlash, N_FLASH, COLOURS.flash[0], COLOURS.flash[1], COLOURS.flash[2]); paint(this.oUs, N_US, 2.4, 2.4, 2.4);
    for (let r = 0; r < 3; r++) { paint(this.oRing + r * NR, NR, rings[r][0], rings[r][1], rings[r][2]); paint(this.oCurve + r * NC, NC, rings[r][0], rings[r][1], rings[r][2]); }
    for (let j = 0; j < NF; j++) for (let s = 0; s < 3; s++) {
      paint(this.oFront + (j * 3 + s) * FRONT, FRONT, light[s][0], light[s][1], light[s][2]);
      paint(this.oTrack + (j * 3 + s) * NL, NL, 0.8 * light[s][0], 0.8 * light[s][1], 0.8 * light[s][2]);
      paint(this.oMark + (j * 3 + s) * NMARK, NMARK, 1.3 * light[s][0], 1.3 * light[s][1], 1.3 * light[s][2]);
    }
    paint(this.oAxis, 2 * N_AXIS, 0.3, 0.33, 0.42); paint(this.oTick, (T_TICKS + D_TICKS) * N_TICK, 0.3, 0.33, 0.42);
    paint(this.oWorld, WORLD.length * NW, 0.5, 0.58, 1.0); paint(this.oNow, N_NOW, 0.55, 0.55, 0.6); paint(this.oToday, N_TODAY, 0.9, 0.9, 0.9);

    for (let k = 0; k < count; k++) this.park(k);
    this.readParams(config.params);
    this.sync();
  }

  private put(k: number, x: number, y: number): void { const p = this.positions; p[k * 3] = x; p[k * 3 + 1] = y; p[k * 3 + 2] = 0; }
  private park(k: number): void { const p = this.positions; p[k * 3] = 0; p[k * 3 + 1] = -46; p[k * 3 + 2] = 0; }

  private readParams(p: ResolvedParams): void {
    const h0 = p.h0 ?? 67.4, om = p.omegaM ?? 0.315, ol = p.omegaL ?? 0.685;
    if (h0 !== this.h0 || om !== this.om || ol !== this.ol) { this.h0 = h0; this.om = om; this.ol = ol; this.newUniverse(); }
    const view = Math.round(p.view ?? 0) === 1 ? 1 : 0, scale = Math.min(200, Math.max(5, p.scale ?? 30));
    if (view !== this.view || scale !== this.scale) { this.view = view; this.scale = scale; this.chartDirty = true; }
    this.speed = p.speed ?? 1.5;
  }

  private newUniverse(): void {
    const c = this.cosmo = cosmologyFromKnobs(this.h0, this.om, this.ol), h = this.history;
    h.build(c);
    // galaxies: uniform in comoving area. The area inside comoving radius χ is πχ² when flat, 4πR² sin²(χ/2R) when
    // closed and 4πR² sinh²(χ/2R) when open, with R the curvature radius.
    const R = c.curvatureRadius, flat = c.Ok === 0, closed = c.Ok < 0;
    this.chiMax = closed ? Math.PI * R : Infinity;
    this.dustEdge = flat ? FAR : closed ? (FAR < 2 * R ? 2 * R * Math.asin(FAR / (2 * R)) : Infinity) : 2 * R * Math.asinh(FAR / (2 * R));
    for (let i = 0; i < this.ng; i++) {
      const A = this.gArea[i];
      if (flat) this.gChi[i] = Math.sqrt(A / Math.PI);
      else { const q = Math.sqrt(A / (4 * Math.PI)) / R; this.gChi[i] = closed ? (q < 1 ? 2 * R * Math.asin(q) : Infinity) : 2 * R * Math.asinh(q); }
    }
    // light. Five rings on their way from the start, which arrive when the particle horizon is ½, ¾, 1, 1¼ and 1½
    // of today's (the third is everything we see today); three sent today.
    for (let j = 0; j < PRIMORDIAL.length; j++) { this.fC[j] = PRIMORDIAL[j] * h.eta0; this.fEmit[j] = 0; }
    const dH = c.hubbleRadius(1), dE = h.etaInf - h.eta0, b = PRIMORDIAL.length;
    const sent = Number.isFinite(dE) && dE > dH ? [0.6 * dH, 0.5 * (dH + dE), 1.3 * dE] : [0.6 * dH, 1.5 * dH, 2.5 * dH];
    for (let j = 0; j < 3; j++) { this.fC[b + j] = h.eta0 + sent[j]; this.fEmit[b + j] = h.t0; }
    for (let j = 0; j < NF; j++) this.fNever[j] = this.fC[j] >= h.etaInf ? 1 : 0;
    this.chartDirty = true;
  }

  /** comoving distance (Gly) at time t of: 0 the Hubble sphere, 1 the event horizon, 2 the particle horizon, 3 light ring j, 4 galaxy j */
  private comoving(kind: number, j: number, t: number): number {
    const h = this.history, c = this.cosmo;
    if (kind === 0) { const a = h.aAt(t); return (c.tH * a) / Math.sqrt(c.P(a)); }
    if (kind === 1) return h.etaInf - h.etaAt(t);
    if (kind === 2) return h.etaAt(t);
    if (kind === 3) return t >= this.fEmit[j] ? this.fC[j] - h.etaAt(t) : NaN;
    return WORLD[j];
  }

  // The chart's fixed parts: a curve is sampled finely in time, then its particles are spread evenly along its length.
  private sample(kind: number, j: number, ta: number, tb: number): number {
    const { sx, sy, st, sl, sok } = this, h = this.history, ua = Math.cbrt(ta), ub = Math.cbrt(tb);
    let len = 0;
    for (let i = 0; i < NS; i++) {
      const u = ua + ((ub - ua) * i) / (NS - 1), t = Math.min(tb, u * u * u), chi = this.comoving(kind, j, t), d = this.view ? chi : chi * h.aAt(t);
      st[i] = t; sx[i] = CX0 + (d / this.scale) * (CX1 - CX0); sy[i] = CY0 + (t / CYCLE) * (CY1 - CY0);
      sok[i] = chi >= 0 && chi < this.chiMax && d <= this.scale ? 1 : 0;
      if (i > 0 && sok[i] && sok[i - 1]) len += Math.hypot(sx[i] - sx[i - 1], sy[i] - sy[i - 1]);
      sl[i] = len;
    }
    return len;
  }
  private lay(from: number, n: number, len: number, kind: number, j: number): void {
    const { sx, sy, st, sl, sok } = this, h = this.history, c = this.cosmo;
    let i = 1;
    for (let k = 0; k < n; k++) {
      if (!(len > 0)) { if (kind === 3) for (let s = 0; s < 3; s++) this.park(from + s * n + k); else this.park(from + k); continue; }
      const target = (len * (k + 0.5)) / n;
      while (i < NS - 1 && (sl[i] < target || !(sok[i] && sok[i - 1]))) i++;
      const seg = sl[i] - sl[i - 1], f = seg > 0 ? (target - sl[i - 1]) / seg : 0;
      const x = sx[i - 1] + f * (sx[i] - sx[i - 1]), y = sy[i - 1] + f * (sy[i] - sy[i - 1]);
      if (kind !== 3) { this.put(from + k, x, y); continue; }
      const t = st[i - 1] + f * (st[i] - st[i - 1]), a = h.aAt(t);
      const state = this.fNever[j] ? 2 : a * (this.fC[j] - h.etaAt(t)) > c.hubbleRadius(a) ? 0 : 1;
      for (let s = 0; s < 3; s++) if (s === state) this.put(from + s * n + k, x, y); else this.park(from + s * n + k);
    }
  }
  private drawChart(): void {
    const h = this.history;
    for (let k = 0; k < N_AXIS; k++) { const f = k / (N_AXIS - 1); this.put(this.oAxis + k, CX0, CY0 + f * (CY1 - CY0)); this.put(this.oAxis + N_AXIS + k, CX0 + f * (CX1 - CX0), CY0); }
    for (let q = 0; q < T_TICKS + D_TICKS; q++) for (let k = 0; k < N_TICK; k++) { // a tick every 10 Gyr up the side and every 10 Gly along the bottom
      const i = this.oTick + q * N_TICK + k, f = k / (N_TICK - 1), v = 10 * (q < T_TICKS ? q + 1 : q - T_TICKS + 1);
      if (q < T_TICKS) this.put(i, CX0 - 0.035 * f, CY0 + (v / CYCLE) * (CY1 - CY0));
      else if (v < this.scale) this.put(i, CX0 + (v / this.scale) * (CX1 - CX0), CY0 - 0.035 * f); else this.park(i);
    }
    for (let r = 0; r < 3; r++) this.lay(this.oCurve + r * NC, NC, this.sample(r, 0, 0, CYCLE), r, 0);
    for (let j = 0; j < NF; j++) {
      const end = Math.min(CYCLE, h.timeOfEta(this.fC[j])), from = Math.min(this.fEmit[j], CYCLE);
      this.lay(this.oTrack + j * 3 * NL, NL, end > from ? this.sample(3, j, from, end) : 0, 3, j);
    }
    for (let j = 0; j < WORLD.length; j++) this.lay(this.oWorld + j * NW, NW, this.sample(4, j, 0, CYCLE), 4, j);
    const yT = CY0 + (h.t0 / CYCLE) * (CY1 - CY0);
    for (let k = 0; k < N_TODAY; k++) { // today: sixteen dashes
      const dash = Math.floor(k / 10), f = (dash + 0.55 * ((k % 10) / 9)) / 16;
      if (h.t0 < CYCLE) this.put(this.oToday + k, CX0 + f * (CX1 - CX0), yT); else this.park(this.oToday + k);
    }
    this.chartDirty = false;
  }

  private sync(): void {
    if (this.chartDirty) this.drawChart();
    const h = this.history, c = this.cosmo, t = this.t, a = h.aAt(t), eta = h.etaAt(t);
    const draw = (this.view ? 1 : a) * (MR / this.scale); // render units per comoving Gly
    const hubble = c.hubbleRadius(a); // proper

    // bright galaxies inside the particle horizon, dim dust outside it
    const lim = Math.min(MR / draw, this.chiMax), { gChi, gCos, gSin, near, ng, oFar, dotX, dotY } = this;
    for (let i = 0; i < near; i++) {
      const chi = gChi[i], on = chi < lim && chi < eta, r = chi * draw, x = MX + r * gCos[i], y = r * gSin[i];
      for (let q = 0; q < LIT; q++) { const k = i * LIT + q, d = (i * 7 + q) % FRONT; if (on) this.put(k, x + 0.75 * dotX[d], y + 0.75 * dotY[d]); else this.park(k); }
    }
    const dusty = this.view === 1 || this.dustEdge * draw >= MR;
    for (let i = near; i < ng; i++) {
      const chi = gChi[i], k = oFar + i - near;
      if (dusty && chi < lim && chi >= eta) { const r = chi * draw; this.put(k, MX + r * gCos[i], r * gSin[i]); } else this.park(k);
    }
    // the rim of the map, which flashes at today; us
    const flash = Math.abs(t - h.t0) < 0.3;
    for (let k = 0; k < N_RIM; k++) { const th = (2 * Math.PI * k) / N_RIM; this.put(this.oRim + k, MX + MR * Math.cos(th), MR * Math.sin(th)); }
    for (let k = 0; k < N_FLASH; k++) {
      if (flash) { const th = (4 * Math.PI * (k >> 1)) / N_FLASH, q = MR + 0.014 + 0.014 * (k & 1); this.put(this.oFlash + k, MX + q * Math.cos(th), q * Math.sin(th)); } else this.park(this.oFlash + k);
    }
    for (let k = 0; k < N_US; k++) this.put(this.oUs + k, MX + 0.6 * this.dotX[k], 0.6 * this.dotY[k]);
    // the three horizons
    for (let r = 0; r < 3; r++) {
      const chi = r === 0 ? (a > 0 ? hubble / a : 0) : r === 1 ? h.etaInf - eta : eta, rad = chi * draw, from = this.oRing + r * NR;
      const shown = rad > 0 && rad <= MR && chi < this.chiMax ? Math.min(NR, 60 + Math.ceil((NR * rad) / (0.8 * MR))) : 0;
      for (let k = 0; k < NR; k++) {
        if (k < shown) { const q = rad + this.ringJit[k]; this.put(from + k, MX + q * this.ringCos[k], q * this.ringSin[k]); } else this.park(from + k);
      }
    }
    // light, on the map and as a marker on the chart
    const yNow = CY0 + (t / CYCLE) * (CY1 - CY0);
    for (let j = 0; j < NF; j++) {
      const chi = this.fC[j] - eta, rad = chi * draw, live = t >= this.fEmit[j] && chi > 0 && chi < this.chiMax;
      const state = this.fNever[j] ? 2 : a * chi > hubble ? 0 : 1, turn = j * 0.37;
      for (let s = 0; s < 3; s++) {
        const from = this.oFront + (j * 3 + s) * FRONT, mark = this.oMark + (j * 3 + s) * NMARK;
        if (s === state && live && rad <= MR) {
          for (let d = 0; d < DOTS; d++) {
            const th = (2 * Math.PI * (d + turn)) / DOTS, x = MX + rad * Math.cos(th), y = rad * Math.sin(th);
            for (let q = 0; q < PER_DOT; q++) { const k = d * PER_DOT + q; this.put(from + k, x + this.dotX[k], y + this.dotY[k]); }
          }
        } else for (let k = 0; k < FRONT; k++) this.park(from + k);
        const d = this.view ? chi : chi * a;
        if (s === state && live && d <= this.scale) { for (let k = 0; k < NMARK; k++) this.put(mark + k, CX0 + (d / this.scale) * (CX1 - CX0) + 1.4 * this.dotX[k], yNow + 1.4 * this.dotY[k]); }
        else for (let k = 0; k < NMARK; k++) this.park(mark + k);
      }
    }
    for (let k = 0; k < N_NOW; k++) this.put(this.oNow + k, CX0 + (k / (N_NOW - 1)) * (CX1 - CX0), yNow);
  }

  step(dt: number, p: ResolvedParams): void {
    this.readParams(p);
    this.t += dt * this.speed;
    if (this.t >= CYCLE) this.t -= CYCLE;
    if (!(this.t >= 0)) this.t = 0;
    this.sync();
  }

  readPositions(): Float32Array { return this.positions; }
  readColors(): Float32Array { return this.colors; }
  readState(): Float64Array { return new Float64Array([this.t]); }
  loadState(s: Float64Array): void {
    if (s.length !== 1 || !Number.isFinite(s[0])) return;
    this.t = Math.min(CYCLE, Math.max(0, s[0])); this.sync();
  }
  getHierarchy(): NodeSpec[] {
    const h = this.history, c = this.cosmo, a = h.aAt(this.t), eta = h.etaAt(this.t), ev = a * (h.etaInf - eta);
    const label = `Expanding universe · ${this.t.toFixed(1)} Gyr (today ${h.t0.toFixed(1)}) · a = ${a.toFixed(2)} · Hubble ${c.hubbleRadius(a).toFixed(1)}, event ${Number.isFinite(ev) ? ev.toFixed(1) : 'none'}, particle ${(a * eta).toFixed(1)} Gly`;
    return [{ id: 'root', parentId: null, label, stateOffset: 0, stateLength: 1 }];
  }
  renderHint(): RenderHint { return { geometry: 'points', pointSize: 0.009 }; }
  dispose(): void { /* buffers GC with the instance */ }
}

export const expandingUniverseFactory: ArchetypeFactory = {
  id: 'expandingUniverse',
  label: 'Expanding Universe (Horizons)',
  category: 'Cosmology',
  kind: 'flow',
  params: [
    { key: 'omegaM', label: 'matter Ωm', min: 0.05, max: 1, step: 0.005, default: 0.315 },
    { key: 'omegaL', label: 'dark energy ΩΛ', min: 0, max: 1, step: 0.005, default: 0.685 },
    { key: 'h0', label: 'hubble constant (km/s/Mpc)', min: 50, max: 90, step: 0.1, default: 67.4 },
    { key: 'view', label: 'distances', min: 0, max: 1, step: 1, default: 0, options: { 'proper distance': 0, 'comoving distance': 1 } },
    { key: 'scale', label: 'map radius (Gly)', min: 20, max: 120, step: 5, default: 30 },
    { key: 'speed', label: 'speed (Gyr per second)', min: 0.25, max: 6, step: 0.25, default: 1.5 },
  ],
  defaultParticleCount: 165_000,
  particleCountOptions: [100_000, 165_000, 260_000],
  defaultDt: 0.016,
  defaultTrail: 0,
  bloom: 0.5,
  // Model time is cosmic time in Gyr since the Big Bang: "T + 13.8 Gyr" is today for the default universe.
  clock: { scale: 1, unit: 'Gyr', cycle: CYCLE, offset: T_START },
  create: (config) => new ExpandingUniverseArchetype(config),
};
