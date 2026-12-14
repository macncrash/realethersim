import type {
  Archetype,
  ArchetypeConfig,
  ArchetypeFactory,
  NodeSpec,
  RenderHint,
  ResolvedParams,
} from '../core/archetype';
import { mulberry32 } from '../state/rng';

// Light Rays Past a Black Hole — a beam of parallel light rays comes in from the left, each aimed a different
// distance b off-centre (its impact parameter). Far rays are bent a little: 4M/b, the bending Eddington
// measured at the Sun in 1919. Closer rays swing right round. There is one exact aim, b = 3√3 M ≈ 5.196 M,
// at which a ray spirals onto the photon sphere at r = 3 M and circles there for ever. Rays aimed inside that
// fall through the horizon at 2 M; rays aimed just outside wind round the hole and leave again, and the
// closer the aim the more turns: one more full turn for every factor of e^2π ≈ 535 closer. Narrow the beam
// around the critical aim and the turns never stop coming. That is why a black hole shows a dark shadow of
// radius 3√3 M, and why its edge holds an endless stack of ever-fainter images of everything around it.
//
// Exact: the rays are null geodesics of the Schwarzschild metric, u″ + u = 3u² with u = 1/r, integrated by
// fourth-order Runge–Kutta from far away; the dashes move in the far observer's time, dt = dψ / (b u² (1 − 2u)),
// so light is seen to slow and pile up as it nears the horizon (it never quite gets there on that clock; the
// dashes are dropped at r = 2.002 M, where in reality they would have reddened and faded from view).
// The paths are drawn in Schwarzschild's r and angle, which is a map of the space, not a picture anyone sees.
// Units: G = c = M = 1.  (Darwin 1959, Proc. R. Soc. A 249, 180; Bozza 2002, Phys. Rev. D 66, 103001.)

export const B_CRIT = 3 * Math.sqrt(3);
/** the constant in the bending near the critical aim: δ ≈ −ln(b/b_c − 1) + ln[216(7 − 4√3)] − π */
export const LOG_CONST = Math.log(216 * (7 - 4 * Math.sqrt(3))) - Math.PI;
const R_EDGE = 19; // rays are followed while inside this radius
const H = 0.0015; // RK4 step in angle (the largest; see followRay)
const SCALE = 0.105; // render units per M

export interface RayPath {
  b: number;
  /** points along the ray, equally spaced in the far observer's time: x, y pairs in M (the ray comes in along +x at height b) */
  xy: Float32Array;
  dt: number; // time between points
  /** total angle swept before leaving (the bending is this minus π), or −1 if the ray fell in */
  swept: number;
  /** closest approach, or 2 if it fell in */
  rMin: number;
}

/** Follow one ray from far away. `step` is the time between recorded points (0 = record nothing). */
export function followRay(b: number, step = 0, rEdge = R_EDGE, maxTurns = 12): RayPath {
  let u = 0, v = 1 / b, psi = 0, t = 0, next = 0, rMin = Infinity, inside = false;
  const pts: number[] = [], uEdge = 1 / rEdge;
  const acc = (x: number) => -x + 3 * x * x;
  let swept = -1;
  for (let n = 0; n < 6e6 && psi < maxTurns * 2 * Math.PI; n++) {
    // the step shrinks for rays aimed nearly at the centre (u changes fast) and close to the horizon (time runs away)
    const h = Math.min(H, 0.003 / Math.abs(v), v > 0 ? (0.05 * (1 - 2 * u)) / v : H);
    const k1u = v, k1v = acc(u);
    const k2u = v + 0.5 * h * k1v, k2v = acc(u + 0.5 * h * k1u);
    const k3u = v + 0.5 * h * k2v, k3v = acc(u + 0.5 * h * k2u);
    const k4u = v + h * k3v, k4v = acc(u + h * k3u);
    const un = u + (h / 6) * (k1u + 2 * k2u + 2 * k3u + k4u), vn = v + (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v);
    if (un <= 0) { swept = psi + (h * u) / (u - un); break; } // back out at infinity
    if (un >= 0.4995) { rMin = 2; break; } // at the horizon, on the far clock, for good
    const um = 0.5 * (u + un);
    if (um > uEdge) {
      inside = true;
      t += h / (b * um * um * (1 - 2 * um));
      if (step > 0) while (next <= t) { pts.push(-Math.cos(psi + h) / un, Math.sin(psi + h) / un); next += step; }
    } else if (inside && step > 0 && vn < 0) { u = un; v = vn; psi += h; swept = -2; break; } // left the picture
    u = un; v = vn; psi += h;
    if (1 / u < rMin) rMin = 1 / u;
  }
  if (swept === -2) { // finish the flight to infinity for the angle, without recording
    for (let n = 0; n < 4e6 && u > 0; n++) {
      const k1u = v, k1v = acc(u), k2u = v + 0.5 * H * k1v, k2v = acc(u + 0.5 * H * k1u), k3u = v + 0.5 * H * k2v, k3v = acc(u + 0.5 * H * k2u), k4u = v + H * k3v, k4v = acc(u + H * k3u);
      const un = u + (H / 6) * (k1u + 2 * k2u + 2 * k3u + k4u);
      if (un <= 0) { psi += (H * u) / (u - un); break; }
      v += (H / 6) * (k1v + 2 * k2v + 2 * k3v + k4v); u = un; psi += H;
    }
    swept = psi;
  }
  return { b, xy: Float32Array.from(pts), dt: step, swept, rMin };
}

/** how far a ray is turned from a straight line, in radians (NaN if it fell in) */
export function bending(b: number): number { const s = followRay(b, 0).swept; return s < 0 ? NaN : s - Math.PI; }

const RING = 1400; // particles in each of the two guide rings
const DASH = 3.2; // spacing of the moving dashes along a ray, in M of the far observer's time
const TRACE = 0.4; // share of a ray's particles that stay put and mark its path

class PhotonSphereArchetype implements Archetype {
  readonly id = 'photonSphere';
  readonly kind = 'flow' as const;
  readonly particleCount: number;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly rays: RayPath[] = [];
  private readonly ray: Uint16Array; private readonly phase: Float32Array; private readonly flip: Int8Array; private readonly jitter: Float32Array; private readonly still: Uint8Array;
  private readonly span: Float32Array; // each ray's loop time
  private readonly aim: number; private readonly width: number;
  private turns = 0; private caught = 0;
  private t = 0;

  constructor(config: ArchetypeConfig) {
    const p = config.params, n = config.particleCount;
    this.particleCount = n;
    this.positions = new Float32Array(n * 3); this.colors = new Float32Array(n * 3);
    this.ray = new Uint16Array(n); this.phase = new Float32Array(n); this.flip = new Int8Array(n); this.jitter = new Float32Array(n); this.still = new Uint8Array(n);
    const rng = mulberry32((config.seed ^ 0x2545f491) >>> 0);
    const count = Math.max(2, 2 * Math.round((p.rays ?? 40) / 2)); // even, so the rays straddle the aim and none sits exactly on it
    this.aim = p.aim ?? B_CRIT; this.width = Math.pow(10, p.spread ?? 0.6);
    const both = Math.round(p.sides ?? 0) === 1;
    this.span = new Float32Array(count);
    let longest = 0;
    for (let k = 0; k < count; k++) {
      const b = Math.max(0.05, this.aim + this.width * ((2 * k) / (count - 1) - 1));
      const path = followRay(b, 0.12);
      this.rays.push(path);
      const flight = (path.xy.length / 2) * path.dt;
      longest = Math.max(longest, flight);
      if (path.swept >= 0) this.turns = Math.max(this.turns, path.swept / (2 * Math.PI)); else this.caught++;
    }
    const dashes = Math.max(4, Math.round(longest / DASH));
    for (let k = 0; k < count; k++) this.span[k] = longest; // one loop time for all, so the dashes cross the picture as wavefronts
    const col = this.colors, paint = (i: number, r: number, g: number, b: number) => { col[i * 3] = r; col[i * 3 + 1] = g; col[i * 3 + 2] = b; };
    // guide rings: the horizon (r = 2M, dull red) and the photon sphere (r = 3M, faint gold, dashed)
    const rings = Math.min(RING * 2, Math.floor(n / 5));
    for (let i = 0; i < rings; i++) {
      const horizon = i < rings / 2, a = (2 * Math.PI * (horizon ? i : i - rings / 2)) / (rings / 2), r = horizon ? 2 : 3;
      const hide = !horizon && Math.floor((a / (2 * Math.PI)) * 60) % 2 === 1;
      this.positions[i * 3] = hide ? 0 : r * Math.cos(a) * SCALE; this.positions[i * 3 + 1] = hide ? -46 : r * Math.sin(a) * SCALE;
      if (horizon) paint(i, 1.5, 0.22, 0.12); else paint(i, 0.7, 0.55, 0.2);
      this.ray[i] = 65535;
    }
    // the rays: gold for rays that fall in, blue-white for rays that leave, brighter the more they wind. Some of each
    // ray's particles stay put and mark its path (dim); the rest move along it as dashes.
    for (let i = rings; i < n; i++) {
      const k = Math.floor(rng() * count), path = this.rays[k];
      this.ray[i] = k; this.flip[i] = both && rng() < 0.5 ? -1 : 1;
      const still = rng() < TRACE, d = Math.floor(rng() * dashes), lum = still ? 0.16 : 1;
      this.still[i] = still ? 1 : 0;
      this.phase[i] = still ? rng() * (path.xy.length / 2) * path.dt : ((d + 0.3 * rng()) / dashes) * longest; this.jitter[i] = (rng() - 0.5) * 0.04;
      if (path.swept < 0) paint(i, 2.6 * lum, 1.25 * lum, 0.25 * lum);
      else { const w = Math.min(1, (path.swept - Math.PI) / (2 * Math.PI)); paint(i, (0.55 + 2.0 * w) * lum, (1.0 + 1.5 * w) * lum, (2.4 + 0.6 * w) * lum); }
    }
    this.sync();
  }

  private sync(): void {
    const pos = this.positions, n = this.particleCount;
    for (let i = 0; i < n; i++) {
      const k = this.ray[i]; if (k === 65535) continue;
      const path = this.rays[k], xy = path.xy, m = xy.length / 2;
      let s = this.still[i] ? this.phase[i] : (this.t + this.phase[i]) % this.span[k]; if (s < 0) s += this.span[k];
      const f = s / path.dt, j = Math.floor(f), o = i * 3;
      if (j >= m - 1) { pos[o] = 0; pos[o + 1] = -46; pos[o + 2] = 0; continue; } // past the end of this ray: out of the picture, or faded at the horizon
      const a = f - j, x = xy[2 * j] + a * (xy[2 * j + 2] - xy[2 * j]), y = xy[2 * j + 1] + a * (xy[2 * j + 3] - xy[2 * j + 1]);
      pos[o] = x * SCALE; pos[o + 1] = (y + this.jitter[i]) * this.flip[i] * SCALE; pos[o + 2] = 0;
    }
  }

  step(dt: number, p: ResolvedParams): void {
    this.t += dt * (p.speed ?? 1) * 9; // 9 M of the far observer's time a second at speed 1
    this.sync();
  }

  readPositions(): Float32Array { return this.positions; }
  readColors(): Float32Array { return this.colors; }
  readState(): Float64Array { return new Float64Array([this.t]); }
  loadState(s: Float64Array): void { if (s.length !== 1 || !Number.isFinite(s[0])) return; this.t = s[0]; this.sync(); }
  /** for tests: rays that fell in, and the most turns any escaping ray made */
  stats(): { rays: number; caught: number; turns: number } { return { rays: this.rays.length, caught: this.caught, turns: this.turns }; }
  getHierarchy(): NodeSpec[] {
    const lo = Math.max(0.05, this.aim - this.width), hi = this.aim + this.width, fmt = (x: number) => (this.width < 0.01 ? x.toFixed(6) : x.toFixed(2));
    return [{ id: 'root', parentId: null, label: `${this.rays.length} rays aimed ${fmt(lo)}–${fmt(hi)} M off-centre · ${this.caught} fall in · most turns ${this.turns.toFixed(2)}`, stateOffset: 0, stateLength: 1 }];
  }
  renderHint(): RenderHint { return { geometry: 'points', pointSize: 0.011 }; }
  dispose(): void { /* buffers GC with the instance */ }
}

export const photonSphereFactory: ArchetypeFactory = {
  id: 'photonSphere',
  label: 'Light Rays Past a Black Hole',
  category: 'Spacetime',
  kind: 'flow',
  params: [
    { key: 'aim', label: 'aim of the middle ray (M off-centre)', min: 0, max: 12, step: 0.001, default: B_CRIT, rebuild: true },
    { key: 'spread', label: 'beam half-width (power of ten, in M)', min: -6, max: 0.8, step: 0.1, default: 0.6, rebuild: true },
    { key: 'rays', label: 'rays', min: 6, max: 120, step: 2, default: 40, rebuild: true },
    { key: 'sides', label: 'beam', min: 0, max: 1, step: 1, default: 0, rebuild: true, options: { 'above the hole only': 0, 'both sides': 1 } },
    { key: 'speed', label: 'speed', min: 0, max: 4, step: 0.25, default: 1 },
  ],
  defaultParticleCount: 60_000,
  particleCountOptions: [30_000, 60_000, 120_000],
  defaultDt: 0.016,
  defaultTrail: 0,
  bloom: 0.55,
  create: (config) => new PhotonSphereArchetype(config),
};
