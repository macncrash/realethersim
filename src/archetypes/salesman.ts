import type {
  Archetype,
  ArchetypeConfig,
  ArchetypeFactory,
  NodeSpec,
  RenderHint,
  ResolvedParams,
} from '../core/archetype';
import { mulberry32 } from '../state/rng';

// Travelling Salesman — easy to check, hard to find. N cities are scattered at random in a square, and the task is
// the shortest closed tour through all of them. Checking a tour someone hands you takes N additions. Finding the
// best one is another matter: there are (N − 1)!/2 tours, and no method is known that is guaranteed to find the
// shortest quickly for every set of cities. Deciding whether a tour shorter than a given length exists is
// NP-complete (it contains the Hamiltonian circuit problem, Karp 1972), and it stays NP-hard when the cities are
// points in the plane (Papadimitriou 1977). Whether P = NP is an open problem.
//
// The picture. Left: the cities (blue-white points) and the present tour (amber particles strung along its edges,
// each edge getting particles in proportion to its length). Edges just put in flash magenta. For N ≤ 12 the true
// shortest tour, found by the Held–Karp dynamic programme, lies underneath in green. Top right is the meter: the
// tour cut open and laid out straight (amber), wrapped into rows exactly one reference length long, under a green
// line that is the reference; a finished tour is one full row and a stub, and the stub is the excess. Bottom right
// is the history: the excess over the reference against time, falling towards the green reference line. Its
// vertical scale is asinh(excess / 10%), close to linear below 10% and logarithmic above, so the early plunge and
// the last few per cent both show; the faint lines mark 10%, 100% and 1000% over. With annealing, the red curve
// is the temperature (linear, as a fraction of its start). When no improving move is left the picture holds for
// four seconds and starts again with new cities.
//
// The reference is the exact optimum for N ≤ 12, and for larger N the Beardwood–Halton–Hammersley law 0.7124·√N
// (unit area). The law is a limit: in a finite square the true optimum is longer (measured here: 1.25 × the law at
// N = 12), so for large N the green line is a floor that cannot quite be reached, and how far above it the true
// optimum lies at each N is not computed here.
//
// Exact: the tour lengths, the Held–Karp optimum, every move's change in length, and the guarantee that each run
// ends with no pair of edges that 2-opt could improve (so no crossings). Approximate or chosen: the three search
// methods are heuristics and promise nothing about how close they finish; 0.7124 is a numerical estimate (Johnson,
// McGeoch and Rothberg 1996), not a proven constant; the pace of the animation is set for the eye and is not a
// measure of computing cost.
//
// Sources: Karp 1972 (Reducibility among combinatorial problems); Papadimitriou 1977 (Theor. Comput. Sci. 4, 237);
// Held and Karp 1962 (J. SIAM 10, 196); Croes 1958 (Oper. Res. 6, 791) for 2-opt; Or 1976 (thesis, Northwestern)
// for Or-opt; Kirkpatrick, Gelatt and Vecchi 1983 (Science 220, 671) for annealing; Beardwood, Halton and
// Hammersley 1959 (Proc. Camb. Phil. Soc. 55, 299).

// SCIENCE

/** The Beardwood–Halton–Hammersley constant for the plane: the shortest tour through N random points in area A
 *  approaches β√(NA). Its value is known only numerically (0.7124, Johnson, McGeoch and Rothberg 1996). */
export const BHH = 0.7124;
/** The largest N for which the exact optimum is computed (Held–Karp). */
export const EXACT_MAX = 12;
const EPS = 1e-12;
const hyp = (dx: number, dy: number): number => Math.sqrt(dx * dx + dy * dy); // Math.hypot is much slower in some engines

/** n points, uniform in the unit square. */
export function randomCities(n: number, rng: () => number): { x: Float64Array; y: Float64Array } {
  const x = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) { x[i] = rng(); y[i] = rng(); }
  return { x, y };
}

/** The length of the closed tour, from scratch. This is the whole of "checking": N additions. */
export function tourLength(x: Float64Array, y: Float64Array, tour: ArrayLike<number>): number {
  const n = tour.length;
  let L = 0;
  for (let i = 0; i < n; i++) { const a = tour[i], b = tour[i + 1 === n ? 0 : i + 1]; L += hyp(x[a] - x[b], y[a] - y[b]); }
  return L;
}

/** Is `tour` each of 0 … n − 1 exactly once? */
export function isTour(tour: ArrayLike<number>, n: number): boolean {
  if (tour.length !== n) return false;
  const seen = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const c = tour[i]; if (!(c >= 0 && c < n) || seen[c]) return false; seen[c] = 1; }
  return true;
}

/** The number of pairs of tour edges that properly cross. A 2-optimal tour has none. */
export function crossings(x: Float64Array, y: Float64Array, tour: ArrayLike<number>): number {
  const n = tour.length;
  const side = (a: number, b: number, c: number) => (x[b] - x[a]) * (y[c] - y[a]) - (y[b] - y[a]) * (x[c] - x[a]);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const a = tour[i], b = tour[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // neighbours round the join
      const c = tour[j], d = tour[(j + 1) % n];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) count++;
    }
  }
  return count;
}

/** How many different tours there are through n cities: (n − 1)!/2. */
export function tourCount(n: number): number { let f = 0.5; for (let k = 2; k < n; k++) f *= k; return f; }

/** The inner-loop steps Held–Karp takes for n cities, exactly: (n − 1)(n − 2)·2^(n−3), which grows as n²·2ⁿ. */
export function heldKarpSteps(n: number): number { return (n - 1) * (n - 2) * 2 ** (n - 3); }

/** The exact shortest tour by the Held–Karp dynamic programme: best[S][j] is the shortest path that starts at
 *  city 0, visits exactly the set S and ends at j. Memory 2^(n−1)·(n−1), so small n only. */
export function heldKarp(x: Float64Array, y: Float64Array): { length: number; tour: Int32Array; steps: number } {
  const n = x.length, m = n - 1, full = (1 << m) - 1;
  const d = new Float64Array(n * n);
  for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) d[a * n + b] = hyp(x[a] - x[b], y[a] - y[b]);
  const best = new Float64Array((full + 1) * m).fill(Infinity), from = new Int8Array((full + 1) * m).fill(-1);
  let steps = 0;
  for (let j = 0; j < m; j++) best[(1 << j) * m + j] = d[j + 1]; // 0 → j+1
  for (let S = 1; S <= full; S++) {
    if ((S & (S - 1)) === 0) continue; // single cities are the base case
    for (let j = 0; j < m; j++) {
      if (!(S & (1 << j))) continue;
      const R = S ^ (1 << j);
      let b = Infinity, bk = -1;
      for (let k = 0; k < m; k++) {
        if (!(R & (1 << k))) continue;
        steps++;
        const v = best[R * m + k] + d[(k + 1) * n + j + 1];
        if (v < b) { b = v; bk = k; }
      }
      best[S * m + j] = b; from[S * m + j] = bk;
    }
  }
  let length = Infinity, end = -1;
  for (let j = 0; j < m; j++) { const v = best[full * m + j] + d[(j + 1) * n]; if (v < length) { length = v; end = j; } }
  const tour = new Int32Array(n);
  let S = full, j = end;
  for (let i = m; i >= 1; i--) { tour[i] = j + 1; const k = from[S * m + j]; S ^= 1 << j; j = k; }
  return { length, tour, steps };
}

/** The exact shortest tour by trying every order of cities 1 … n − 1. For checking Held–Karp; n ≤ 10 or so. */
export function bruteForce(x: Float64Array, y: Float64Array): { length: number; tour: Int32Array; tried: number } {
  const n = x.length, cur = new Int32Array(n), used = new Uint8Array(n), tour = new Int32Array(n);
  let length = Infinity, tried = 0;
  const go = (depth: number, sofar: number): void => {
    const last = cur[depth - 1];
    if (depth === n) { tried++; const L = sofar + hyp(x[last] - x[0], y[last] - y[0]); if (L < length) { length = L; tour.set(cur); } return; }
    for (let c = 1; c < n; c++) {
      if (used[c]) continue;
      used[c] = 1; cur[depth] = c;
      go(depth + 1, sofar + hyp(x[last] - x[c], y[last] - y[c]));
      used[c] = 0;
    }
  };
  go(1, 0);
  return { length, tour, tried };
}

/** Each city's K nearest other cities, nearest first (exact, found through a grid of cells). */
export function neighbourLists(x: Float64Array, y: Float64Array, K: number): { K: number; list: Int32Array; dist: Float64Array } {
  const n = x.length;
  K = Math.max(1, Math.min(K, n - 1));
  const G = Math.max(1, Math.floor(Math.sqrt(n / 2))), cell = 1 / G;
  const cellOf = (v: number) => Math.min(G - 1, Math.max(0, Math.floor(v * G)));
  const start = new Int32Array(G * G + 1), items = new Int32Array(n);
  for (let i = 0; i < n; i++) start[cellOf(y[i]) * G + cellOf(x[i]) + 1]++;
  for (let q = 0; q < G * G; q++) start[q + 1] += start[q];
  const fill = start.slice(0, G * G);
  for (let i = 0; i < n; i++) items[fill[cellOf(y[i]) * G + cellOf(x[i])]++] = i;
  const list = new Int32Array(n * K), dist = new Float64Array(n * K);
  for (let i = 0; i < n; i++) {
    const cx = cellOf(x[i]), cy = cellOf(y[i]), o = i * K;
    let have = 0;
    for (let r = 0; r <= G; r++) {
      for (let gy = cy - r; gy <= cy + r; gy++) {
        if (gy < 0 || gy >= G) continue;
        const edgeRow = gy === cy - r || gy === cy + r;
        for (let gx = cx - r; gx <= cx + r; gx += edgeRow ? 1 : 2 * r) { // the ring at distance r only
          if (gx >= 0 && gx < G) {
            for (let q = start[gy * G + gx]; q < start[gy * G + gx + 1]; q++) {
              const j = items[q];
              if (j === i) continue;
              const dj = hyp(x[i] - x[j], y[i] - y[j]);
              if (have === K && dj >= dist[o + K - 1]) continue;
              let s = have < K ? have++ : K - 1;
              while (s > 0 && dist[o + s - 1] > dj) { dist[o + s] = dist[o + s - 1]; list[o + s] = list[o + s - 1]; s--; }
              dist[o + s] = dj; list[o + s] = j;
            }
          }
          if (r === 0) break;
        }
      }
      if (have === K && dist[o + K - 1] <= r * cell) break; // nothing in a further ring can be nearer
    }
  }
  return { K, list, dist };
}

export const BUILD = 0, FULL = 1, NEAR = 2, OR = 3, ANNEAL = 4, DONE = 5;
export const SWEEP = 30; // annealing: proposals per city between temperature drops
export const T_FLOOR = 0.03; // annealing stops at this temperature (in units of BHH/√N) and only improvements are taken
const LOG = 512;

/** One search for a short tour. `order` is always a permutation of the cities and `pos` its inverse; `length` is
 *  kept up to date move by move. `advance` does a bounded amount of work, so a run can be spread over frames.
 *
 *  method 0: a random tour, then 2-opt (Croes 1958): look at every pair of edges, and whenever swapping them for
 *            the other two that reconnect the tour is shorter, do it. Stops when no pair helps.
 *  method 1: start by always going to the nearest unvisited city, then 2-opt looking only at each city's K nearest
 *            neighbours, then Or-opt (move a run of 1 to 3 cities elsewhere, either way round), in turn until
 *            neither helps; a final scan of every pair makes sure the tour is fully 2-optimal.
 *  method 2: simulated annealing (Kirkpatrick, Gelatt and Vecchi 1983) with the same 2-opt move: a longer tour is
 *            accepted with probability exp(−Δ/T), and T falls by a fixed fraction after every SWEEP·N proposals.
 *            Below T_FLOOR it finishes as 2-opt. */
export class TspSearch {
  readonly n: number;
  readonly order: Int32Array;
  readonly pos: Int32Array;
  readonly K: number;
  readonly neigh: Int32Array;
  readonly nd: Float64Array;
  /** tour length (during the nearest-neighbour build, the length of the open path so far) */
  length = 0;
  best = Infinity;
  phase: number;
  /** annealing temperature, in tour-length units */
  temperature = 0;
  /** cities placed so far (n once the tour is closed) */
  built: number;
  moves = 0; work = 0; sweeps = 0;
  /** the edges most recently added, as city pairs in a ring: entry k is at 2(k mod size) */
  readonly changed = new Int32Array(2 * LOG);
  changedCount = 0;
  private readonly dlb: Uint8Array; // "don't look" bits: a city whose neighbourhood was searched in vain
  private cursor = 0; private idle = 0; private orMoved = false;
  private fi = 0; private fj = 2; private clean = 0;
  private sweepLeft = 0;
  private readonly scratch: Int32Array; private readonly inSeg: Uint8Array; private readonly seg = new Int32Array(3);
  private readonly unit: number;

  constructor(readonly x: Float64Array, readonly y: Float64Array, readonly method: number, private readonly rng: () => number,
    startTemp = 1, readonly cooling = 0.01, K = 10) {
    const n = this.n = x.length;
    const nb = neighbourLists(x, y, K);
    this.K = nb.K; this.neigh = nb.list; this.nd = nb.dist;
    this.order = new Int32Array(n); this.pos = new Int32Array(n);
    this.dlb = new Uint8Array(n); this.scratch = new Int32Array(n); this.inSeg = new Uint8Array(n);
    this.unit = BHH / Math.sqrt(n);
    for (let i = 0; i < n; i++) this.order[i] = i;
    if (method === 1) { // the build starts from a random city
      const s = Math.floor(rng() * n); this.order[0] = s; this.order[s] = 0;
      this.built = 1; this.phase = BUILD;
    } else {
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t; }
      this.built = n;
      this.length = this.best = tourLength(x, y, this.order);
      this.phase = FULL;
      if (method === 2) {
        this.temperature = startTemp * this.unit;
        this.phase = startTemp > T_FLOOR ? ANNEAL : NEAR;
        this.sweepLeft = SWEEP * n;
      }
    }
    for (let i = 0; i < n; i++) this.pos[this.order[i]] = i;
  }

  get done(): boolean { return this.phase === DONE; }
  dist(a: number, b: number): number { return hyp(this.x[a] - this.x[b], this.y[a] - this.y[b]); }
  next(c: number): number { const p = this.pos[c] + 1; return this.order[p === this.n ? 0 : p]; }
  prev(c: number): number { const p = this.pos[c]; return this.order[p === 0 ? this.n - 1 : p - 1]; }
  /** the length again, from scratch */
  recount(): number { return tourLength(this.x, this.y, this.order); }

  /** Replace the order (a permutation) and restart the present phase's search from it. `built` < n resumes a
   *  nearest-neighbour build with that many cities already joined. */
  setOrder(order: ArrayLike<number>, phase: number, temperature = 0, built = this.n): void {
    const n = this.n;
    if (!isTour(order, n)) return;
    for (let i = 0; i < n; i++) { this.order[i] = order[i]; this.pos[order[i]] = i; }
    this.dlb.fill(0); this.cursor = 0; this.idle = 0; this.orMoved = false; this.fi = 0; this.fj = 2; this.clean = 0;
    this.temperature = temperature; this.sweepLeft = SWEEP * n;
    if (phase === BUILD && this.method === 1 && built >= 1 && built < n) {
      this.built = Math.floor(built); this.phase = BUILD; this.length = 0;
      for (let i = 1; i < this.built; i++) this.length += this.dist(this.order[i - 1], this.order[i]);
      this.best = Infinity;
      return;
    }
    this.built = n; this.length = this.best = this.recount();
    this.phase = phase === BUILD ? NEAR : phase;
    if (this.phase === ANNEAL && !(this.method === 2 && temperature >= T_FLOOR * this.unit)) this.phase = NEAR;
    if (this.phase === OR && this.method !== 1) this.phase = NEAR;
    if (this.method === 0 && this.phase !== DONE) this.phase = FULL;
  }

  private log(a: number, b: number): void { const k = (this.changedCount++ % LOG) * 2; this.changed[k] = a; this.changed[k + 1] = b; }

  /** Reverse the stretch of the tour from position i forward to position j (wrapping), or, where that is
   *  shorter, the rest of the tour, which gives the same cycle. Returns the number of swaps. */
  private reverse(i: number, j: number): number {
    const n = this.n, order = this.order, pos = this.pos;
    let len = j - i; if (len < 0) len += n; len++;
    if (2 * len > n) { const t = i; i = j + 1 === n ? 0 : j + 1; j = t === 0 ? n - 1 : t - 1; len = n - len; }
    const swaps = len >> 1;
    for (let s = 0; s < swaps; s++) {
      const a = order[i], b = order[j];
      order[i] = b; pos[b] = i; order[j] = a; pos[a] = j;
      if (++i === n) i = 0;
      if (--j < 0) j = n - 1;
    }
    return swaps;
  }

  /** The 2-opt move: with b after a and d after c, drop edges a–b and c–d and join a–c and b–d. */
  private twoOpt(a: number, b: number, c: number, d: number, delta: number, flash: boolean): void {
    this.work += this.reverse(this.pos[b], this.pos[c]) >> 2;
    this.length += delta; this.moves++;
    if (flash) { this.log(a, c); this.log(b, d); }
  }

  /** 2-opt over every pair of edges, first improvement, carrying on from where it left off. True if it moved. */
  private stepFull(limit: number): boolean {
    const n = this.n, order = this.order, x = this.x, y = this.y, pairs = (n * (n - 3)) / 2;
    let i = this.fi, j = this.fj;
    while (this.clean < pairs && this.work < limit) {
      const a = order[i], b = order[i + 1], ax = x[a], ay = y[a], bx = x[b], by = y[b];
      const dab = hyp(ax - bx, ay - by), jEnd = i === 0 ? n - 2 : n - 1;
      let moved = false;
      for (; j <= jEnd; j++) {
        const c = order[j], d = order[j + 1 === n ? 0 : j + 1], cx = x[c], cy = y[c], dx = x[d], dy = y[d];
        const delta = hyp(ax - cx, ay - cy) + hyp(bx - dx, by - dy) - dab - hyp(cx - dx, cy - dy);
        this.work++;
        if (delta < -EPS) { this.twoOpt(a, b, c, d, delta, true); this.dlb[a] = this.dlb[b] = this.dlb[c] = this.dlb[d] = 0; this.clean = 0; moved = true; j++; break; }
        this.clean++;
        if (this.work >= limit) { j++; break; }
      }
      if (j > jEnd) { if (++i > n - 3) i = 0; j = i + 2; }
      if (moved) { this.fi = i; this.fj = j; return true; }
    }
    this.fi = i; this.fj = j;
    return false;
  }

  /** 2-opt around city a, looking only at its nearest neighbours. True if it moved. */
  private nearAt(a: number): boolean {
    const K = this.K, neigh = this.neigh, nd = this.nd, o = a * K;
    for (let dir = 0; dir < 2; dir++) {
      const b = dir === 0 ? this.next(a) : this.prev(a), dab = this.dist(a, b);
      for (let k = 0; k < K; k++) {
        const dac = nd[o + k];
        if (dac >= dab) break; // the new edge a–c must be shorter than a–b for the move to pay
        const c = neigh[o + k], d = dir === 0 ? this.next(c) : this.prev(c);
        this.work++;
        if (c === b || d === a) continue;
        const delta = dac + this.dist(b, d) - dab - this.dist(c, d);
        if (delta < -EPS) {
          if (dir === 0) this.twoOpt(a, b, c, d, delta, true); else this.twoOpt(b, a, d, c, delta, true);
          this.dlb[a] = this.dlb[b] = this.dlb[c] = this.dlb[d] = 0;
          return true;
        }
      }
    }
    return false;
  }

  /** Or-opt around city s: lift the run of 1, 2 or 3 cities that starts at s (either way along the tour) and
   *  put it between two neighbouring cities elsewhere, whichever way round is shorter. True if it moved. */
  private orAt(s: number): boolean {
    const K = this.K, neigh = this.neigh, nd = this.nd, seg = this.seg, inSeg = this.inSeg;
    for (let dir = 0; dir < 2; dir++) {
      const p = dir === 0 ? this.prev(s) : this.next(s);
      let last = s;
      for (let k = 1; k <= 3; k++) {
        if (k > 1) last = dir === 0 ? this.next(last) : this.prev(last);
        seg[k - 1] = last;
        const after = dir === 0 ? this.next(last) : this.prev(last);
        const gain = this.dist(p, s) + this.dist(last, after) - this.dist(p, after); // saved by closing the gap
        if (gain <= EPS) continue;
        for (let q = 0; q < k; q++) inSeg[seg[q]] = 1;
        let found = false;
        for (let end = 0; end < (k === 1 ? 1 : 2) && !found; end++) {
          const e = end === 0 ? s : last, f = end === 0 ? last : s, o = e * K; // e goes next to c, f next to d
          for (let j = 0; j < K && !found; j++) {
            const dec = nd[o + j];
            if (dec >= gain) break;
            const c = neigh[o + j];
            if (inSeg[c]) continue;
            for (let side = 0; side < 2; side++) {
              const d = side === 0 ? this.next(c) : this.prev(c);
              this.work++;
              if (inSeg[d]) continue;
              const delta = dec + this.dist(f, d) - this.dist(c, d) - gain;
              if (delta < -EPS) { this.orMove(k, e, c, d, side === 0, delta); this.log(p, after); this.log(c, e); this.log(f, d); this.dlb[p] = this.dlb[after] = this.dlb[c] = this.dlb[d] = this.dlb[e] = this.dlb[f] = 0; found = true; break; }
            }
          }
        }
        for (let q = 0; q < k; q++) inSeg[seg[q]] = 0;
        if (found) return true;
      }
    }
    return false;
  }

  /** Rewrite the tour with the marked run (k cities, held in seg) taken out and put between c and d, the end e
   *  next to c. `forward` says d follows c in the present order. */
  private orMove(k: number, e: number, c: number, d: number, forward: boolean, delta: number): void {
    const n = this.n, order = this.order, pos = this.pos, out = this.scratch, seg = this.seg, inSeg = this.inSeg;
    let w = 0;
    out[w++] = c;
    if (seg[0] === e) for (let q = 0; q < k; q++) out[w++] = seg[q]; else for (let q = k - 1; q >= 0; q--) out[w++] = seg[q];
    let p = pos[d];
    while (w < n) {
      const city = order[p];
      if (!inSeg[city]) out[w++] = city;
      if (forward) { if (++p === n) p = 0; } else if (--p < 0) p = n - 1;
    }
    for (let i = 0; i < n; i++) { order[i] = out[i]; pos[out[i]] = i; }
    this.length += delta; this.moves++; this.work += n >> 2;
  }

  /** Do up to `work` units of work and up to `steps` visible steps (a city added, an improving move, an annealing
   *  sweep) in the present phase; returns at a change of phase. Returns the steps taken. */
  advance(work: number, steps: number): number {
    const n = this.n, limit = this.work + work, phase = this.phase;
    let used = 0;
    if (phase === BUILD) {
      const order = this.order, x = this.x, y = this.y;
      while (used < steps && this.work < limit && this.built < n) {
        const last = order[this.built - 1];
        let bd = Infinity, bi = -1;
        for (let i = this.built; i < n; i++) { const c = order[i], dc = hyp(x[last] - x[c], y[last] - y[c]); if (dc < bd) { bd = dc; bi = i; } }
        const t = order[this.built]; order[this.built] = order[bi]; order[bi] = t;
        this.log(last, order[this.built]);
        this.built++; this.length += bd; this.work += (n - this.built) >> 2; used++;
      }
      if (this.built === n) {
        for (let i = 0; i < n; i++) this.pos[order[i]] = i;
        this.length += this.dist(order[n - 1], order[0]); this.best = this.length;
        this.log(order[n - 1], order[0]);
        this.phase = NEAR;
      }
    } else if (phase === FULL) {
      const pairs = (n * (n - 3)) / 2;
      while (used < steps && this.work < limit && this.clean < pairs) if (this.stepFull(limit)) { used++; if (this.method !== 0) break; }
      if (this.length < this.best) this.best = this.length;
      if (this.clean >= pairs) this.phase = DONE;
      else if (used > 0 && this.method !== 0) { this.phase = NEAR; this.idle = 0; } // back to the quick searches first
    } else if (phase === NEAR || phase === OR) {
      while (used < steps && this.work < limit && this.idle < n) {
        const c = this.cursor;
        if (this.dlb[c]) { this.idle++; this.cursor = c + 1 === n ? 0 : c + 1; this.work += 0.125; continue; }
        if (phase === NEAR ? this.nearAt(c) : this.orAt(c)) { this.idle = 0; used++; if (phase === OR) this.orMoved = true; }
        else { this.dlb[c] = 1; this.idle++; this.cursor = c + 1 === n ? 0 : c + 1; }
      }
      if (this.length < this.best) this.best = this.length;
      if (this.idle >= n) { // every city searched in vain
        this.idle = 0; this.dlb.fill(0);
        if (phase === NEAR) { if (this.method === 1) { this.phase = OR; this.orMoved = false; } else { this.phase = FULL; this.clean = 0; } }
        else if (this.orMoved) this.phase = NEAR;
        else { this.phase = FULL; this.clean = 0; }
      }
    } else if (phase === ANNEAL) {
      const order = this.order, pos = this.pos, K = this.K, neigh = this.neigh, nd = this.nd, rng = this.rng, x = this.x, y = this.y;
      while (used < steps && this.work < limit && this.phase === ANNEAL) {
        const T = this.temperature;
        while (this.sweepLeft > 0 && this.work < limit) {
          this.sweepLeft--; this.work++;
          const a = Math.floor(rng() * n), r = rng() * 2 * K, k = Math.floor(r) >> 1, fwd = (Math.floor(r) & 1) === 0, c = neigh[a * K + k];
          const pa = pos[a], pc = pos[c];
          const b = order[fwd ? (pa + 1 === n ? 0 : pa + 1) : (pa === 0 ? n - 1 : pa - 1)];
          const d = order[fwd ? (pc + 1 === n ? 0 : pc + 1) : (pc === 0 ? n - 1 : pc - 1)];
          if (b === c || d === a) continue;
          const delta = nd[a * K + k] + hyp(x[b] - x[d], y[b] - y[d]) - hyp(x[a] - x[b], y[a] - y[b]) - hyp(x[c] - x[d], y[c] - y[d]);
          if (delta < 0 || rng() < Math.exp(-delta / T)) {
            const fresh = this.length + delta < this.best - EPS;
            if (fwd) this.twoOpt(a, b, c, d, delta, fresh); else this.twoOpt(b, a, d, c, delta, fresh);
            if (fresh) this.best = this.length;
          }
        }
        if (this.sweepLeft === 0) {
          this.sweepLeft = SWEEP * n; this.sweeps++; used++;
          this.temperature *= 1 - this.cooling;
          if (this.temperature < T_FLOOR * this.unit) { this.phase = NEAR; this.idle = 0; this.dlb.fill(0); }
        }
      }
    }
    return used;
  }

  /** Run to the end (for tests and measurements). */
  finish(): this { while (!this.done) this.advance(1e7, 1e9); return this; }
}

// PICTURE

const SQ_X = -0.72, SQ = 1.8; // the unit square of cities: centre x and side, in scene units
const PX0 = 0.45, PX1 = 1.65, PW = PX1 - PX0; // the right-hand panel
const ROPE_TOP = 0.8, ROPE_H = 0.5, ROPE_REF = ROPE_TOP + 0.045; // the meter: the tour laid out straight, in rows one reference long
const CH_Y0 = -0.9, CH_Y1 = 0.14, CH_REF = CH_Y0 + 0.09, CH_S = 0.1; // the history chart; height = asinh(excess / CH_S)
const HIST = 512;
const HOLD = 240; // frames to show a finished tour before new cities
const WORK = 60_000; // work units per frame at speed 1
const LIFE = 36; // frames a changed edge stays lit
const PARK_Y = -46;
const N_CITY = 6000, N_OPT = 3000, N_FLASH = 4096, N_ROPE = 6000, N_REF = 900, N_CURVE = 2400, N_TEMP = 1200, N_REFLINE = 700, N_GRID = 720, N_FRAME = 1400, N_AXIS = 900;
const FIXED = N_CITY + N_OPT + N_FLASH + N_ROPE + N_REF + N_CURVE + N_TEMP + N_REFLINE + N_GRID + N_FRAME + N_AXIS;
const METHOD_NAMES = ['2-opt from a random tour', 'nearest neighbour, 2-opt, Or-opt', 'simulated annealing'];
const PHASE_NAMES = ['building', '2-opt', '2-opt', 'Or-opt', 'annealing', 'no move left'];

class SalesmanArchetype implements Archetype {
  readonly id = 'salesman';
  readonly kind = 'flow' as const;
  readonly particleCount: number;
  search!: TspSearch;
  /** the length the tour is measured against: the optimum (N ≤ EXACT_MAX) or the BHH law */
  reference = 1;
  optimum: Int32Array | null = null;
  run = -1;
  private readonly n: number; private readonly method: number; private readonly startTemp: number; private readonly cooling: number;
  private readonly seed: number;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly jx: Float32Array; private readonly jy: Float32Array;
  private readonly iOpt: number; private readonly iFlash: number; private readonly iRope: number; private readonly iRef: number;
  private readonly iCurve: number; private readonly iTemp: number; private readonly iRefLine: number; private readonly iGrid: number;
  private readonly iFrame: number; private readonly iAxis: number; private readonly iTour: number; private readonly nTour: number;
  private readonly perCity: number;
  private readonly slots: number; private readonly perSlot: number;
  private readonly slotA: Int32Array; private readonly slotB: Int32Array; private readonly slotBorn: Int32Array;
  private slotNext = 0; private seen = 0;
  private readonly hist = new Float64Array(HIST); private readonly histT = new Float64Array(HIST);
  private readonly arc = new Float64Array(HIST);
  private hCount = 0; private hStride = 1; private hTick = 0;
  private eMax = 0.3;
  private speed = 1; private credit = 0; private held = 0; private frame = 0; private flow = 0;

  constructor(config: ArchetypeConfig) {
    const p = config.params;
    this.n = Math.max(8, Math.min(2000, Math.round(p.cities ?? 200)));
    this.method = Math.max(0, Math.min(2, Math.round(p.method ?? 1)));
    this.startTemp = Math.max(0, p.temperature ?? 1);
    this.cooling = Math.max(0.0005, Math.min(0.9, p.cooling ?? 0.01));
    this.seed = config.seed >>> 0;
    const count = this.particleCount = Math.max(FIXED + 16_000, config.particleCount);
    this.positions = new Float32Array(count * 3); this.colors = new Float32Array(count * 3);
    this.iOpt = N_CITY; this.iFlash = this.iOpt + N_OPT; this.iRope = this.iFlash + N_FLASH; this.iRef = this.iRope + N_ROPE;
    this.iCurve = this.iRef + N_REF; this.iTemp = this.iCurve + N_CURVE; this.iRefLine = this.iTemp + N_TEMP; this.iGrid = this.iRefLine + N_REFLINE;
    this.iFrame = this.iGrid + N_GRID; this.iAxis = this.iFrame + N_FRAME; this.iTour = this.iAxis + N_AXIS; this.nTour = count - this.iTour;
    this.perCity = Math.max(1, Math.min(48, Math.floor(N_CITY / this.n)));
    this.slots = Math.max(6, Math.min(256, Math.round(this.n / 4)));
    this.perSlot = Math.floor(N_FLASH / this.slots);
    this.slotA = new Int32Array(this.slots); this.slotB = new Int32Array(this.slots); this.slotBorn = new Int32Array(this.slots).fill(-10_000);
    const rng = mulberry32((this.seed ^ 0x51ed270b) >>> 0);
    this.jx = new Float32Array(count); this.jy = new Float32Array(count);
    for (let i = 0; i < count; i++) { const r = Math.sqrt(rng()), a = rng() * 2 * Math.PI; this.jx[i] = r * Math.cos(a); this.jy[i] = r * Math.sin(a); }
    const col = this.colors, paint = (from: number, to: number, r: number, g: number, b: number) => { for (let k = from; k < to; k++) { col[k * 3] = r; col[k * 3 + 1] = g; col[k * 3 + 2] = b; } };
    paint(0, this.iOpt, 1.7, 2.1, 3.0); // cities: blue-white
    paint(this.iOpt, this.iFlash, 0.12, 1.0, 0.4); // the optimal tour: green
    paint(this.iFlash, this.iRope, 3.4, 0.5, 2.6); // edges just changed: magenta
    paint(this.iRope, this.iRef, 2.2, 1.15, 0.25); // the tour laid straight: amber
    paint(this.iRef, this.iCurve, 0.25, 2.0, 0.7); // the reference length: green
    paint(this.iCurve, this.iTemp, 2.4, 1.3, 0.3); // history of the length: amber
    paint(this.iTemp, this.iRefLine, 2.6, 0.35, 0.2); // history of the temperature: red
    paint(this.iRefLine, this.iGrid, 0.25, 2.0, 0.7);
    paint(this.iGrid, this.iTour, 0.3, 0.36, 0.55); // grid lines, the square's border, axes: dim
    paint(this.iTour, count, 1.9, 1.0, 0.22); // the tour: amber
    this.speed = p.speed ?? 1;
    for (let k = 0; k < count; k++) this.positions[k * 3 + 1] = PARK_Y; // everything starts parked
    this.layStatic();
    this.newRun();
    this.sync();
  }

  private put(k: number, x: number, y: number): void { const pos = this.positions; pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = 0; }
  private line(from: number, count: number, x0: number, y0: number, x1: number, y1: number): void {
    for (let q = 0; q < count; q++) { const t = (q + 0.5) / count; this.put(from + q, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t); }
  }

  private layStatic(): void {
    const h = SQ / 2 + 0.03, q = N_FRAME / 4; // the unit square's border
    this.line(this.iFrame, q, SQ_X - h, -h, SQ_X + h, -h); this.line(this.iFrame + q, q, SQ_X + h, -h, SQ_X + h, h);
    this.line(this.iFrame + 2 * q, q, SQ_X + h, h, SQ_X - h, h); this.line(this.iFrame + 3 * q, q, SQ_X - h, h, SQ_X - h, -h);
    this.line(this.iRef, N_REF, PX0, ROPE_REF, PX1, ROPE_REF); // one reference length
    this.line(this.iRefLine, N_REFLINE, PX0, CH_REF, PX1, CH_REF); // the reference on the chart
    const a = N_AXIS / 3;
    this.line(this.iAxis, a, PX0 - 0.02, CH_Y0, PX0 - 0.02, CH_Y1); // the chart's axis
    this.line(this.iAxis + a, a, PX0, ROPE_REF + 0.03, PX0, ROPE_TOP - ROPE_H); // the two ends of a reference length
    this.line(this.iAxis + 2 * a, a, PX1, ROPE_REF + 0.03, PX1, ROPE_TOP - ROPE_H);
  }

  private newRun(): void {
    const n = this.n, run = ++this.run;
    const { x, y } = randomCities(n, mulberry32((this.seed ^ 0x9e3779b9) + Math.imul(run, 0x85ebca6b) >>> 0));
    this.search = new TspSearch(x, y, this.method, mulberry32((this.seed ^ 0x27d4eb2f) + Math.imul(run, 0xc2b2ae35) >>> 0), this.startTemp, this.cooling);
    if (n <= EXACT_MAX) { const hk = heldKarp(x, y); this.reference = hk.length; this.optimum = hk.tour; }
    else { this.reference = BHH * Math.sqrt(n); this.optimum = null; }
    this.resetView();
  }

  private resetView(): void {
    const n = this.n, s = this.search, r = Math.min(0.012, (0.1 * SQ) / Math.sqrt(n));
    this.hCount = 0; this.hStride = 1; this.hTick = 0; this.eMax = 0.3;
    this.credit = 0; this.held = 0; this.seen = s.changedCount; this.slotBorn.fill(-10_000);
    for (let i = 0; i < n; i++) for (let q = 0; q < this.perCity; q++) { const k = i * this.perCity + q; this.put(k, this.sx(s.x[i]) + this.jx[k] * r, this.sy(s.y[i]) + this.jy[k] * r); }
    for (let k = n * this.perCity; k < N_CITY; k++) this.put(k, 0, PARK_Y);
    if (this.optimum) this.layPath(this.iOpt, N_OPT, this.optimum, n, true, this.reference, 620, 0.011, 0);
    else for (let k = this.iOpt; k < this.iFlash; k++) this.put(k, 0, PARK_Y);
  }

  private sx(u: number): number { return SQ_X + (u - 0.5) * SQ; }
  private sy(v: number): number { return (v - 0.5) * SQ; }

  /** String `count` particles evenly along the path through the first m cities of `order` (closed or open), so
   *  each edge gets particles in proportion to its length; at most `density` per scene unit, the rest parked. */
  private layPath(from: number, count: number, order: ArrayLike<number>, m: number, closed: boolean, total: number, density: number, width: number, wave: number): void {
    const x = this.search.x, y = this.search.y, edges = closed ? m : m - 1;
    const used = edges > 0 && total > 0 ? Math.min(count, Math.ceil(density * total * SQ)) : 0;
    if (used > 0) {
      const ds = total / used, lambda = 0.1 / SQ, amp = wave > 0 ? (0.55 * lambda) / (2 * Math.PI) : 0, k2 = (2 * Math.PI) / lambda;
      let e = 0, a = order[0], b = order[1 % m], el = hyp(x[a] - x[b], y[a] - y[b]), acc = 0;
      for (let q = 0; q < used; q++) {
        const u = (q + 0.5) * ds;
        let s = amp > 0 ? u + amp * Math.sin(k2 * u - wave) : u; // a gentle bunching that drifts along the tour
        if (s < 0) s = 0;
        while (s > acc + el && e < edges - 1) { acc += el; e++; a = b; b = order[e + 1 === m ? 0 : e + 1]; el = hyp(x[a] - x[b], y[a] - y[b]); }
        let t = el > 0 ? (s - acc) / el : 0; if (t > 1) t = 1;
        const k = from + q;
        this.put(k, this.sx(x[a] + (x[b] - x[a]) * t) + this.jx[k] * width, this.sy(y[a] + (y[b] - y[a]) * t) + this.jy[k] * width);
      }
    }
    for (let q = used; q < count; q++) this.put(from + q, 0, PARK_Y);
  }

  private excessY(e: number, top: number): number { return CH_REF + (Math.asinh(e / CH_S) / top) * (CH_Y1 - CH_REF); }

  /** `count` particles spread evenly along the polyline through the first hCount samples of `v` (already y values). */
  private layCurve(from: number, count: number, v: Float64Array): void {
    const m = this.hCount, arc = this.arc, dx = PW / (HIST - 1);
    if (m < 2) { for (let q = 0; q < count; q++) this.put(from + q, 0, PARK_Y); return; }
    arc[0] = 0;
    for (let i = 1; i < m; i++) arc[i] = arc[i - 1] + hyp(dx, v[i] - v[i - 1]);
    const total = arc[m - 1], used = Math.min(count, Math.ceil(total * 900));
    let i = 1;
    for (let q = 0; q < used; q++) {
      const s = ((q + 0.5) / used) * total;
      while (i < m - 1 && arc[i] < s) i++;
      const t = (s - arc[i - 1]) / (arc[i] - arc[i - 1] || 1), k = from + q;
      this.put(k, PX0 + (i - 1 + t) * dx + this.jx[k] * 0.003, v[i - 1] + (v[i] - v[i - 1]) * t + this.jy[k] * 0.003);
    }
    for (let q = used; q < count; q++) this.put(from + q, 0, PARK_Y);
  }

  private record(): void { // one more point of history; when the buffer fills, keep every other point
    const s = this.search;
    if (s.built < this.n) return;
    if (++this.hTick < this.hStride) return;
    this.hTick = 0;
    if (this.hCount === HIST) {
      for (let i = 0; i < HIST / 2; i++) { this.hist[i] = this.hist[2 * i]; this.histT[i] = this.histT[2 * i]; }
      this.hCount = HIST / 2; this.hStride *= 2;
    }
    this.hist[this.hCount] = s.length / this.reference - 1;
    this.histT[this.hCount] = s.phase === ANNEAL ? s.temperature : 0;
    this.hCount++;
  }

  private sync(): void {
    const s = this.search, n = this.n, closed = s.built === n;
    // the tour
    this.layPath(this.iTour, this.nTour, s.order, s.built, closed, s.length, 420, 0, this.flow);
    // edges that have just changed
    const fresh = Math.min(s.changedCount - this.seen, this.slots);
    for (let f = fresh; f > 0; f--) {
      const k = ((s.changedCount - f) % (s.changed.length / 2)) * 2, slot = this.slotNext; this.slotNext = (slot + 1) % this.slots;
      this.slotA[slot] = s.changed[k]; this.slotB[slot] = s.changed[k + 1]; this.slotBorn[slot] = this.frame;
    }
    this.seen = s.changedCount;
    for (let slot = 0; slot < this.slots; slot++) {
      const age = this.frame - this.slotBorn[slot], from = this.iFlash + slot * this.perSlot;
      let vis = 0;
      const a = this.slotA[slot], b = this.slotB[slot];
      if (age < LIFE && (!closed || s.next(a) === b || s.prev(a) === b)) { // still lit, and still part of the tour
        const ax = this.sx(s.x[a]), ay = this.sy(s.y[a]), bx = this.sx(s.x[b]), by = this.sy(s.y[b]);
        vis = Math.min(this.perSlot, Math.ceil(Math.min(this.perSlot, 40 + 700 * hyp(bx - ax, by - ay)) * (1 - age / LIFE)));
        for (let q = 0; q < vis; q++) { const t = (q + 0.5) / vis, k = from + q; this.put(k, ax + (bx - ax) * t + this.jx[k] * 0.006, ay + (by - ay) * t + this.jy[k] * 0.006); }
      }
      for (let q = vis; q < this.perSlot; q++) this.put(from + q, 0, PARK_Y);
    }
    // the meter: the tour laid out straight and wrapped into rows one reference long
    const rows = s.length / this.reference;
    const nRows = Math.max(2, Math.ceil(rows)), dy = Math.min(0.05, ROPE_H / nRows), perRow = Math.min(1000, Math.floor(N_ROPE / nRows)), thick = Math.min(0.007, dy * 0.22);
    for (let q = 0; q < N_ROPE; q++) {
      const u = (q + 0.5) / perRow, k = this.iRope + q;
      if (u < rows) { const row = Math.floor(u); this.put(k, PX0 + (u - row) * PW, ROPE_TOP - row * dy + this.jy[k] * thick); } else this.put(k, 0, PARK_Y);
    }
    // the chart: excess over the reference against time, on a scale that stretches the last few per cent
    for (let i = 0; i < this.hCount; i++) if (this.hist[i] > this.eMax) this.eMax = this.hist[i];
    const top = Math.asinh(this.eMax / CH_S) * 1.04;
    const g = N_GRID / 3;
    for (let line = 0; line < 3; line++) { // faint lines at 10%, 100% and 1000% over the reference
      const e = 0.1 * 10 ** line, yy = this.excessY(e, top), from = this.iGrid + line * g;
      for (let q = 0; q < g; q++) { if (yy <= CH_Y1 && q % 3 !== 2) this.put(from + q, PX0 + ((q + 0.5) / g) * PW, yy); else this.put(from + q, 0, PARK_Y); }
    }
    const span = CH_Y1 - CH_REF, t0 = this.startTemp * (BHH / Math.sqrt(n));
    for (let i = 0; i < this.hCount; i++) this.curveY[i] = this.excessY(this.hist[i], top);
    this.layCurve(this.iCurve, N_CURVE, this.curveY);
    if (this.method === 2 && t0 > 0) {
      let m = 0; // the temperature is drawn while annealing lasts
      while (m < this.hCount && this.histT[m] > 0) { this.curveY[m] = CH_REF + (this.histT[m] / t0) * span; m++; }
      const keep = this.hCount; this.hCount = m; this.layCurve(this.iTemp, N_TEMP, this.curveY); this.hCount = keep;
    } else for (let q = 0; q < N_TEMP; q++) this.put(this.iTemp + q, 0, PARK_Y);
  }
  private readonly curveY = new Float64Array(HIST);

  step(_dt: number, p: ResolvedParams): void {
    const s = this.search, n = this.n;
    this.speed = Math.max(0, Math.min(8, p.speed ?? 1));
    this.frame++; this.flow += 0.12 * this.speed;
    if (s.done) { this.held += this.speed; if (this.held >= HOLD) this.newRun(); }
    else {
      const ph = s.phase;
      const rate = ph === BUILD ? Math.max(1 / 8, n / 120) : ph === ANNEAL ? 1 : this.method === 0 ? Math.max(1 / 24, n / 220)
        : this.method === 1 ? Math.max(1 / 24, n / 1500) : Math.max(1 / 12, n / 200);
      this.credit = Math.min(this.credit + rate * this.speed, Math.max(1, 3 * rate * this.speed));
      const checking = ph === FULL && this.method !== 0; // the last scan of every pair is not paced
      const steps = checking ? 1 : Math.floor(this.credit);
      if (steps > 0) { const used = this.search.advance(WORK * Math.min(this.speed, 2.5), steps); if (!checking) this.credit -= used; }
      this.record();
    }
    this.sync();
  }

  readPositions(): Float32Array { return this.positions; }
  readColors(): Float32Array { return this.colors; }
  readState(): Float64Array {
    const n = this.n, s = this.search, out = new Float64Array(n + 4); // which set of cities, where the search is, the tour
    out[0] = this.run; out[1] = s.phase; out[2] = s.temperature; out[3] = s.built;
    for (let i = 0; i < n; i++) out[4 + i] = s.order[i];
    return out;
  }
  loadState(st: Float64Array): void {
    const n = this.n;
    if (st.length !== n + 4) return;
    const order = new Int32Array(n);
    for (let i = 0; i < n; i++) order[i] = Math.round(st[4 + i]);
    if (!isTour(order, n) || !(st[0] >= 0)) return;
    this.run = Math.round(st[0]) - 1;
    this.newRun(); // the same cities again: they depend only on the seed and the run number
    this.search.setOrder(order, Math.max(0, Math.min(DONE, Math.round(st[1]))), st[2], st[3]);
    this.sync();
  }
  getHierarchy(): NodeSpec[] {
    const s = this.search, n = this.n, L = s.length;
    let facts: string;
    if (s.built < n) facts = `${s.built} of ${n} cities joined`;
    else if (this.optimum) {
      const over = L / this.reference - 1;
      facts = `length ${L.toFixed(3)}, ${over < 1e-9 ? 'the optimum' : `${(100 * over).toFixed(1)}% over the optimum ${this.reference.toFixed(3)}`} · ${Math.round(tourCount(n)).toLocaleString('en-GB')} tours, Held–Karp took ${heldKarpSteps(n).toLocaleString('en-GB')} steps`;
    } else facts = `length ${L.toFixed(2)} = ${(L / this.reference).toFixed(3)} × 0.7124√N`;
    return [{ id: 'root', parentId: null, label: `Travelling salesman · ${n} cities · ${METHOD_NAMES[this.method]} (${PHASE_NAMES[s.phase]}${s.phase === ANNEAL ? `, T = ${(s.temperature / (BHH / Math.sqrt(n))).toFixed(2)}` : ''}) · ${facts}`, stateOffset: 0, stateLength: n + 4 }];
  }
  renderHint(): RenderHint { return { geometry: 'points', pointSize: 0.009 }; }
  dispose(): void { /* buffers GC with the instance */ }
}

export const salesmanFactory: ArchetypeFactory = {
  id: 'salesman',
  label: 'Travelling Salesman (Easy to Check, Hard to Find)',
  category: 'Computation',
  kind: 'flow',
  params: [
    { key: 'cities', label: 'cities', min: 8, max: 2000, step: 1, default: 200, rebuild: true, options: { '8': 8, '10': 10, '12': 12, '25': 25, '50': 50, '100': 100, '200': 200, '500': 500, '1000': 1000, '2000': 2000 } },
    { key: 'method', label: 'method', min: 0, max: 2, step: 1, default: 1, rebuild: true, options: { 'random tour, then 2-opt': 0, 'nearest neighbour, 2-opt, Or-opt': 1, 'simulated annealing': 2 } },
    { key: 'temperature', label: 'annealing start temperature', min: 0, max: 2, step: 0.05, default: 1, rebuild: true },
    { key: 'cooling', label: 'annealing cooling per sweep', min: 0.003, max: 0.3, step: 0.001, default: 0.01, rebuild: true, options: { '30%': 0.3, '10%': 0.1, '3%': 0.03, '1%': 0.01, '0.3%': 0.003 } },
    { key: 'speed', label: 'speed', min: 0.25, max: 4, step: 0.25, default: 1 },
  ],
  defaultParticleCount: 54_000,
  particleCountOptions: [54_000],
  defaultDt: 0.016,
  defaultTrail: 0,
  bloom: 0.5,
  create: (config) => new SalesmanArchetype(config),
};
