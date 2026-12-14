import type {
  Archetype,
  ArchetypeConfig,
  ArchetypeFactory,
  NodeSpec,
  RenderHint,
  ResolvedParams,
} from '../core/archetype';
import { mulberry32 } from '../state/rng';

// Hypergraph Rewriting — a network of relations grown by one rule, after the models of Wolfram and collaborators
// (2020). The state is a list of relations, each an ordered pair or triple of node numbers. A rule is a small
// pattern and its replacement, for example {{x,y},{x,z}} → {{x,z},{x,w},{y,w},{z,w}}: wherever two relations
// share their first node, remove them and put four in their place, one of them through a new node w. Start
// from one node with two self-loops and apply the rule everywhere it fits, step after step. Nothing in the rule
// mentions a shape, yet a large structure grows, and different rules grow different ones: a loop, a branching
// tree, a nested triangle, a sheet, a lump.
//
// The picture is the network laid out in 3D by springs along the relations and repulsion between nodes. Each
// relation is a string of particles (a pair is one line; a triple of three different nodes is a triangle; a
// repeated node is a small loop), nodes are bright points, and colour is the relation's place in the order of
// creation: the oldest sixth amber, through magenta and violet, to the newest sixth cyan. (A rule such as the
// loop's rewrites every relation at every step, so there all relations are equally new and the colour only
// shows the order they were written in.) The structure grows to the chosen size, holds while its growth
// dimension is measured, then starts again. It turns slowly about a leaning axis.
//
// What is exact: the rewriting itself (integers, no rounding), under the updating order stated at `plan` below;
// the counts of nodes and relations; the ball volumes the dimension is fitted to. What is not: the layout is
// only a drawing (positions carry no meaning, and the same network can be drawn folded or flat), and the fitted
// dimension is a finite-size estimate that depends on the range fitted and on the updating order, and for some
// rules is still drifting at the sizes that fit here. The idea that physical space is such a network is a speculative
// research programme, not established physics; this sim shows what the rules do, nothing more.
// (S. Wolfram, "A Class of Models with the Potential to Represent Fundamental Physics", Complex Systems 29
// (2020) 107, arXiv:2004.08210.)

/** A rewriting rule: pattern relations `lhs`, replacement `rhs`, and the starting state `init`. Pattern variables
 *  are 0, 1, 2, …; a variable that appears only in `rhs` makes a new node. */
export interface RewriteRule { key: string; name: string; text: string; lhs: number[][]; rhs: number[][]; init: number[][] }

export const RULES: RewriteRule[] = [
  { key: 'lump', name: 'lump', text: '{{x,y},{x,z}} → {{x,z},{x,w},{y,w},{z,w}}', lhs: [[0, 1], [0, 2]], rhs: [[0, 2], [0, 3], [1, 3], [2, 3]], init: [[0, 0], [0, 0]] },
  { key: 'loop', name: 'loop', text: '{{x,y}} → {{x,z},{z,y}}', lhs: [[0, 1]], rhs: [[0, 2], [2, 1]], init: [[0, 0]] },
  { key: 'tree', name: 'tree', text: '{{x,y}} → {{x,y},{y,z}}', lhs: [[0, 1]], rhs: [[0, 1], [1, 2]], init: [[0, 0]] },
  { key: 'nested', name: 'nested triangle', text: '{{x,y,z}} → {{x,u,w},{y,v,u},{z,w,v}}', lhs: [[0, 1, 2]], rhs: [[0, 3, 5], [1, 4, 3], [2, 5, 4]], init: [[0, 1, 2]] },
  { key: 'sheet', name: 'sheet', text: '{{x,y,y},{z,x,u}} → {{y,v,y},{y,z,v},{u,v,v}}', lhs: [[0, 1, 1], [2, 0, 3]], rhs: [[1, 4, 1], [1, 2, 4], [3, 4, 4]], init: [[0, 0, 0], [0, 0, 0]] },
];

/** The hypergraph and its rewriting. Relations live in slots in order of creation (older = lower slot). */
export class Hypergraph {
  readonly arity: Uint8Array; readonly ends: Int32Array; readonly alive: Uint8Array; readonly born: Int32Array;
  readonly deg: Int32Array; // how many relation places each node fills; 0 = the node is gone
  slots = 0; relations = 0; nodeIds = 0; nodes = 0; step = 0; events = 0;
  readonly matches: Int32Array; planned = 0; cursor = 0;
  firstNewNode = 0; firstNewRel = 0; // what the last event made: nodes firstNewNode… and relations firstNewRel…
  readonly addsNodes: number; readonly addsRelations: number;
  private stepStart = 0; private planStart = 0; private planId = 0;
  private readonly stamp: Int32Array; private readonly head: Int32Array; private readonly tail: Int32Array; private readonly next: Int32Array;
  private readonly bind: Int32Array; private readonly nVars: number; private readonly lhsVars: number;
  private readonly shared: number[]; // for each pattern relation, a place in it holding a variable the other one also has (−1: none)

  constructor(readonly rule: RewriteRule, readonly relCap = 1 << 16, readonly nodeCap = 1 << 15) {
    if (rule.lhs.length < 1 || rule.lhs.length > 2) throw new Error('a rule pattern has one or two relations');
    for (const r of [...rule.lhs, ...rule.rhs, ...rule.init]) if (r.length < 2 || r.length > 3) throw new Error('a relation has two or three nodes');
    this.arity = new Uint8Array(relCap); this.ends = new Int32Array(relCap * 3); this.alive = new Uint8Array(relCap); this.born = new Int32Array(relCap);
    this.stamp = new Int32Array(relCap); this.next = new Int32Array(relCap * 3); this.matches = new Int32Array(relCap * 2);
    this.deg = new Int32Array(nodeCap); this.head = new Int32Array(nodeCap); this.tail = new Int32Array(nodeCap);
    let lv = -1, av = -1;
    for (const r of rule.lhs) for (const v of r) lv = Math.max(lv, v);
    for (const r of rule.rhs) for (const v of r) av = Math.max(av, v);
    this.lhsVars = lv + 1; this.nVars = Math.max(av, lv) + 1; this.bind = new Int32Array(this.nVars);
    this.addsNodes = this.nVars - this.lhsVars; this.addsRelations = rule.rhs.length - rule.lhs.length;
    this.shared = rule.lhs.map((p, q) => (rule.lhs.length < 2 ? -1 : p.findIndex((v) => rule.lhs[1 - q].includes(v))));
    this.reset();
  }

  /** back to the starting state */
  reset(): void {
    this.slots = 0; this.relations = 0; this.nodes = 0; this.step = 0; this.events = 0; this.planned = 0; this.cursor = 0;
    this.stepStart = 0; this.planStart = 0; this.planId = 0; this.firstNewNode = 0; this.firstNewRel = 0;
    this.deg.fill(0); this.head.fill(-1); this.tail.fill(-1); this.stamp.fill(0); this.alive.fill(0);
    let top = -1;
    for (const r of this.rule.init) for (const v of r) top = Math.max(top, v);
    this.nodeIds = top + 1;
    for (const r of this.rule.init) this.push(r.length, r[0], r[1], r.length > 2 ? r[2] : -1, 0);
  }

  private link(s: number): void { // add relation s to the list of each node it touches (a node's list stays oldest first)
    const e = this.ends, a = e[s * 3], b = e[s * 3 + 1], c = this.arity[s] > 2 ? e[s * 3 + 2] : -1;
    for (let k = 0; k < this.arity[s]; k++) {
      const v = e[s * 3 + k];
      if ((k === 1 && b === a) || (k === 2 && (c === a || c === b))) continue;
      const cell = s * 3 + k; this.next[cell] = -1;
      if (this.tail[v] < 0) this.head[v] = cell; else this.next[this.tail[v]] = cell;
      this.tail[v] = cell;
    }
  }
  private push(ar: number, a: number, b: number, c: number, born: number): void {
    const s = this.slots++;
    this.arity[s] = ar; this.ends[s * 3] = a; this.ends[s * 3 + 1] = b; this.ends[s * 3 + 2] = c; this.alive[s] = 1; this.born[s] = born; this.stamp[s] = 0;
    this.relations++;
    for (let k = 0; k < ar; k++) { const v = this.ends[s * 3 + k]; if (this.deg[v]++ === 0) this.nodes++; }
    this.link(s);
  }
  private kill(s: number): void {
    this.alive[s] = 0; this.relations--;
    for (let k = 0; k < this.arity[s]; k++) { const v = this.ends[s * 3 + k]; if (--this.deg[v] === 0) this.nodes--; }
  }
  private compact(): void { // close the gaps left by removed relations, keeping the order
    let w = 0, start = -1;
    for (let s = 0; s < this.slots; s++) {
      if (s === this.stepStart) start = w;
      if (!this.alive[s]) continue;
      if (w !== s) { this.arity[w] = this.arity[s]; this.born[w] = this.born[s]; this.ends[w * 3] = this.ends[s * 3]; this.ends[w * 3 + 1] = this.ends[s * 3 + 1]; this.ends[w * 3 + 2] = this.ends[s * 3 + 2]; this.alive[w] = 1; }
      this.stamp[w] = 0; w++;
    }
    for (let s = w; s < this.slots; s++) this.alive[s] = 0;
    this.stepStart = start < 0 ? w : start; this.slots = w; this.planId = 0;
    this.head.fill(-1, 0, this.nodeIds); this.tail.fill(-1, 0, this.nodeIds);
    for (let s = 0; s < w; s++) this.link(s);
  }

  /** does relation s fit pattern relation p under the current bindings? (binds nothing) */
  private fits(p: number[], s: number): boolean {
    if (!this.alive[s] || this.arity[s] !== p.length) return false;
    const e = this.ends, o = s * 3;
    for (let k = 0; k < p.length; k++) { const b = this.bind[p[k]]; if (b >= 0 && b !== e[o + k]) return false; }
    if (p[0] === p[1] && e[o] !== e[o + 1]) return false;
    if (p.length > 2 && ((p[0] === p[2] && e[o] !== e[o + 2]) || (p[1] === p[2] && e[o + 1] !== e[o + 2]))) return false;
    return true;
  }
  private take(p: number[], s: number): void { for (let k = 0; k < p.length; k++) this.bind[p[k]] = this.ends[s * 3 + k]; }

  /** the oldest unused relation, older than j, that completes a match with j in the pattern's place `role` */
  private partner(j: number, role: number): number {
    const lhs = this.rule.lhs, po = lhs[1 - role];
    this.bind.fill(-1);
    if (!this.fits(lhs[role], j)) return -1;
    this.take(lhs[role], j);
    const sh = this.shared[1 - role];
    if (sh < 0) { for (let i = 0; i < j; i++) if (this.stamp[i] !== this.planId && this.fits(po, i)) return i; return -1; }
    const v = this.bind[po[sh]];
    let prev = -1, c = this.head[v];
    while (c >= 0) {
      const i = (c / 3) | 0, nx = this.next[c];
      if (!this.alive[i]) { // a removed relation still on the list: drop it
        if (prev < 0) this.head[v] = nx; else this.next[prev] = nx;
        if (this.tail[v] === c) this.tail[v] = prev;
        c = nx; continue;
      }
      if (i >= j) return -1;
      if (this.stamp[i] !== this.planId && this.fits(po, i)) return i;
      prev = c; c = nx;
    }
    return -1;
  }

  /** Find this step's events. THE UPDATING ORDER: a step uses only relations present when it starts. Of all the
   *  ways the pattern fits, take first the one whose newest relation is oldest; among those, the one whose other
   *  relation is oldest; if the same two relations fit both ways round, the way that gives the pattern's first
   *  relation the older one. Apply it, and go on down the list, skipping any fit that reuses a relation already
   *  used in this step. Events are applied in that order, each appending its new relations (in the order the
   *  rule writes them) to the end of the list. Because a step leaves no fit unused among the relations it did
   *  not touch, every fit in the next step contains a relation made in this one, so only those are scanned. */
  plan(): number {
    if (this.slots > 2 * this.relations + 64) this.compact();
    const lhs = this.rule.lhs; let m = 0;
    this.planId++;
    if (lhs.length === 1) {
      this.bind.fill(-1);
      for (let s = this.stepStart; s < this.slots; s++) if (this.fits(lhs[0], s)) { this.matches[m * 2] = s; this.matches[m * 2 + 1] = -1; m++; }
    } else {
      for (let j = Math.max(1, this.stepStart); j < this.slots; j++) {
        if (!this.alive[j]) continue;
        const a = this.partner(j, 1), b = this.partner(j, 0); // a: j is the pattern's second relation; b: its first
        if (a < 0 && b < 0) continue;
        if (a >= 0 && (b < 0 || a <= b)) { this.matches[m * 2] = a; this.matches[m * 2 + 1] = j; this.stamp[a] = this.planId; }
        else { this.matches[m * 2] = j; this.matches[m * 2 + 1] = b; this.stamp[b] = this.planId; }
        this.stamp[j] = this.planId; m++;
      }
    }
    this.planned = m; this.cursor = 0; this.planStart = this.slots;
    return m;
  }
  /** is there room to apply all the planned events? */
  room(): boolean { return this.slots + this.planned * this.rule.rhs.length <= this.relCap && this.nodeIds + this.planned * this.addsNodes <= this.nodeCap; }

  /** apply the next planned event; false when there is none left. The step number goes up when its last event is applied. */
  applyNext(): boolean {
    if (this.cursor >= this.planned) return false;
    const { lhs, rhs } = this.rule, a = this.matches[this.cursor * 2], b = this.matches[this.cursor * 2 + 1];
    this.cursor++;
    this.bind.fill(-1);
    this.take(lhs[0], a); if (b >= 0) this.take(lhs[1], b);
    this.firstNewNode = this.nodeIds;
    for (let v = this.lhsVars; v < this.nVars; v++) this.bind[v] = this.nodeIds++;
    this.kill(a); if (b >= 0) this.kill(b);
    this.firstNewRel = this.slots;
    for (const r of rhs) this.push(r.length, this.bind[r[0]], this.bind[r[1]], r.length > 2 ? this.bind[r[2]] : -1, this.step + 1);
    this.events++;
    if (this.cursor >= this.planned) { this.step++; this.stepStart = this.planStart; }
    return true;
  }
  /** one whole step; returns the number of events (0: the rule no longer fits anywhere) */
  runStep(): number { const m = this.plan(); if (!this.room()) throw new Error("hypergraph is full"); while (this.applyNext()) { /* all of them */ } return m; }
  /** the relations, oldest first */
  list(): number[][] { const out: number[][] = []; for (let s = 0; s < this.slots; s++) if (this.alive[s]) out.push(Array.from(this.ends.subarray(s * 3, s * 3 + this.arity[s]))); return out; }
}

/** Ball volumes by breadth-first search, a few sources at a time. Two nodes are neighbours when some relation
 *  contains both (direction ignored). `volumes()` is the mean number of nodes within distance r of a node. */
export class BallCounter {
  private readonly off: Int32Array; private readonly inc: Int32Array; private readonly dist: Int32Array; private readonly queue: Int32Array;
  private readonly counts: Float64Array; private src = 0; sources = 0; reach = 0;
  constructor(private readonly h: Hypergraph) {
    const n = h.nodeIds, off = new Int32Array(n + 1);
    this.visit((_s, v) => { off[v + 1]++; });
    for (let v = 0; v < n; v++) off[v + 1] += off[v];
    const fill = off.slice(0, n), inc = new Int32Array(off[n]);
    this.visit((s, v) => { inc[fill[v]++] = s; });
    this.off = off; this.inc = inc; this.dist = new Int32Array(n); this.queue = new Int32Array(n); this.counts = new Float64Array(n + 1);
  }
  private visit(f: (s: number, v: number) => void): void {
    const h = this.h;
    for (let s = 0; s < h.slots; s++) if (h.alive[s]) { const a = h.ends[s * 3], b = h.ends[s * 3 + 1], c = h.arity[s] > 2 ? h.ends[s * 3 + 2] : -1; f(s, a); if (b !== a) f(s, b); if (c >= 0 && c !== a && c !== b) f(s, c); }
  }
  get done(): boolean { return this.src >= this.h.nodeIds; }
  /** search from the next `k` nodes; returns true when every node has been a source */
  advance(k: number): boolean {
    const h = this.h, n = h.nodeIds, { off, inc, dist, queue, counts } = this;
    for (let did = 0; did < k && this.src < n; this.src++) {
      const src = this.src;
      if (h.deg[src] === 0) continue;
      did++; this.sources++; dist.fill(-1); dist[src] = 0; queue[0] = src;
      let headQ = 0, tailQ = 1;
      while (headQ < tailQ) {
        const u = queue[headQ++], d = dist[u];
        counts[d]++; if (d > this.reach) this.reach = d;
        for (let q = off[u]; q < off[u + 1]; q++) {
          const s = inc[q], o = s * 3, ar = h.arity[s];
          for (let m = 0; m < ar; m++) { const w = h.ends[o + m]; if (dist[w] < 0) { dist[w] = d + 1; queue[tailQ++] = w; } }
        }
      }
    }
    return this.done;
  }
  /** V[r], r = 0 … the largest distance found, over the sources searched so far */
  volumes(): Float64Array {
    const V = new Float64Array(this.reach + 1); let acc = 0;
    for (let r = 0; r <= this.reach; r++) { acc += this.counts[r]; V[r] = acc / Math.max(1, this.sources); }
    return V;
  }
}

/** mean number of nodes within graph distance r of a node, averaged over every node; index r = 0, 1, 2, … */
export function ballVolumes(h: Hypergraph): Float64Array { const b = new BallCounter(h); b.advance(h.nodeIds); return b.volumes(); }

/** least-squares slope of log V against log r over r1 ≤ r ≤ r2 */
export function fitDimension(V: ArrayLike<number>, r1: number, r2: number): number {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let r = Math.max(1, r1); r <= r2 && r < V.length; r++) { const x = Math.log(r), y = Math.log(V[r]); n++; sx += x; sy += y; sxx += x * x; sxy += x * y; }
  return n < 2 ? NaN : (n * sxy - sx * sy) / (n * sxx - sx * sx);
}

/** The range the dimension is fitted over: from r = 2 up to the largest r whose ball still holds, on average,
 *  no more than a quarter of the nodes (beyond that the balls feel the edge of the structure). */
export function fitRange(V: ArrayLike<number>): [number, number] {
  const total = V[V.length - 1]; let r2 = 2;
  while (r2 + 1 < V.length && V[r2 + 1] <= total / 4) r2++;
  return [2, r2];
}

/** the growth dimension of the structure as it stands: the fitted slope and the range it was fitted over */
export function growthDimension(h: Hypergraph): { d: number; r1: number; r2: number } {
  const V = ballVolumes(h), [r1, r2] = fitRange(V);
  return { d: fitDimension(V, r1, r2), r1, r2 };
}

// ── the picture ──────────────────────────────────────────────────────────────────────────────────────────────
const BINS = 6; // age colours, oldest to newest
const AGE: Array<[number, number, number]> = [[1.0, 0.42, 0.08], [1.0, 0.2, 0.2], [0.85, 0.16, 0.62], [0.5, 0.22, 1.0], [0.16, 0.42, 1.15], [0.1, 0.85, 0.95]];
const PER_MAX = 640; // most particles on one relation
const NODE_PER_MAX = 24; // most particles on one node
const PACE = 250; // a rule that fits in one place at a time adds nodes/PACE events a frame
const STEP_FRAMES = 90; // a step with many events is spread over this many frames
const HOLD = 600; // frames the finished structure is held
// layout: spring stiffness and its cubic stiffening; repulsion REPEL2/d² + REPEL3/d³; the mean spring length the
// layout is swollen to, and the most it may swell in a frame; softening; relaxation factor and floor weight;
// the furthest a node may move in a frame; Barnes–Hut opening angle squared and depth limit
const K_SPRING = 1, STIFFEN = 0.5, REPEL2 = 0.25, REPEL3 = 0.4, SLACK = 1.5, SWELL = 1.5, SOFT = 0.02, OMEGA = 0.4, W0 = 0.6, MAX_MOVE = 0.35, THETA2 = 1.0, MAX_DEPTH = 18;
const TILT_C = Math.cos(0.55), TILT_S = Math.sin(0.55); // the turn's axis leans toward the viewer, so no flat structure stays edge-on
const LOOP_R = 0.28; // radius of a self-loop, in spring lengths
// directions for self-loops (unit vectors, and a perpendicular for each)
const LOOP_U: Array<[number, number, number]> = [[1, 0, 0], [-0.5, 0.866, 0], [-0.5, -0.866, 0], [0, 0, 1], [0.5, 0.866, 0], [0.5, -0.866, 0]];
const LOOP_V: Array<[number, number, number]> = [[0, 1, 0], [-0.866, -0.5, 0], [0.866, -0.5, 0], [0, 1, 0], [-0.866, 0.5, 0], [0.866, 0.5, 0]];

/** Force-directed layout in 3D: a spring of rest length 1 between nodes that share a relation, and a repulsion
 *  between all nodes, part inverse-square and part inverse-cube (summed with a Barnes–Hut octree): enough long
 *  range to open folds, not so much that a large structure balloons. One damped Jacobi step per frame. On a
 *  large graph the repulsion on each node is refreshed every second, third or fourth frame, in turn. */
class Layout {
  readonly x: Float64Array; readonly y: Float64Array; readonly z: Float64Array;
  private readonly fx: Float64Array; private readonly fy: Float64Array; private readonly fz: Float64Array; private readonly w: Float64Array;
  private readonly rx: Float64Array; private readonly ry: Float64Array; private readonly rz: Float64Array; private tick = 0; // repulsion, kept between refreshes
  private readonly child: Int32Array; private readonly cn: Float64Array; private readonly mx: Float64Array; private readonly my: Float64Array; private readonly mz: Float64Array;
  private readonly ccx: Float64Array; private readonly ccy: Float64Array; private readonly ccz: Float64Array; private readonly half: Float64Array; private readonly cp: Int32Array;
  private readonly stack = new Int32Array(1024); private cells = 0; private readonly cellCap: number;
  private springs = 0; private length = 0; // how many springs, and their total length
  cx = 0; cy = 0; cz = 0; radius = 1; // centroid and reach of the live nodes, from the last step

  constructor(nodeCap: number) {
    this.x = new Float64Array(nodeCap); this.y = new Float64Array(nodeCap); this.z = new Float64Array(nodeCap);
    this.fx = new Float64Array(nodeCap); this.fy = new Float64Array(nodeCap); this.fz = new Float64Array(nodeCap); this.w = new Float64Array(nodeCap);
    this.rx = new Float64Array(nodeCap); this.ry = new Float64Array(nodeCap); this.rz = new Float64Array(nodeCap);
    const cap = this.cellCap = nodeCap * 6 + 64;
    this.child = new Int32Array(cap * 8); this.cn = new Float64Array(cap); this.mx = new Float64Array(cap); this.my = new Float64Array(cap); this.mz = new Float64Array(cap);
    this.ccx = new Float64Array(cap); this.ccy = new Float64Array(cap); this.ccz = new Float64Array(cap); this.half = new Float64Array(cap); this.cp = new Int32Array(cap);
  }

  /** put node i at a point */
  place(i: number, x: number, y: number, z: number): void { this.x[i] = x; this.y[i] = y; this.z[i] = z; this.rx[i] = 0; this.ry[i] = 0; this.rz[i] = 0; }

  private cell(x: number, y: number, z: number, half: number): number {
    const c = this.cells++;
    this.child.fill(0, c * 8, c * 8 + 8); this.cn[c] = 0; this.mx[c] = 0; this.my[c] = 0; this.mz[c] = 0;
    this.ccx[c] = x; this.ccy[c] = y; this.ccz[c] = z; this.half[c] = half; this.cp[c] = -1;
    return c;
  }
  private sub(c: number, x: number, y: number, z: number): number { // the child of c that holds (x, y, z), made if need be
    const o = (x > this.ccx[c] ? 1 : 0) | (y > this.ccy[c] ? 2 : 0) | (z > this.ccz[c] ? 4 : 0);
    let k = this.child[c * 8 + o];
    if (k === 0) { const q = this.half[c] / 2; k = this.cell(this.ccx[c] + (o & 1 ? q : -q), this.ccy[c] + (o & 2 ? q : -q), this.ccz[c] + (o & 4 ? q : -q), q); this.child[c * 8 + o] = k; }
    return k;
  }
  private insert(i: number): void {
    const { x, y, z, cn, mx, my, mz, cp } = this;
    let c = 0;
    for (let depth = 0; ; depth++) {
      const n = cn[c];
      cn[c] = n + 1; mx[c] += x[i]; my[c] += y[i]; mz[c] += z[i];
      if (n === 0) { cp[c] = i; return; }
      if (depth >= MAX_DEPTH || this.cells + 2 >= this.cellCap) { cp[c] = -2; return; } // too deep: keep the cell as one lump
      const p = cp[c];
      if (p === -2) return;
      if (p >= 0) { cp[c] = -1; const k = this.sub(c, x[p], y[p], z[p]); cn[k] = 1; mx[k] = x[p]; my[k] = y[p]; mz[k] = z[p]; cp[k] = p; }
      c = this.sub(c, x[i], y[i], z[i]);
    }
  }

  /** one relaxation step over the live nodes of h */
  relax(h: Hypergraph): void {
    const { x, y, z, fx, fy, fz, w } = this, n = h.nodeIds, deg = h.deg;
    let lox = Infinity, loy = Infinity, loz = Infinity, hix = -Infinity, hiy = -Infinity, hiz = -Infinity, sx = 0, sy = 0, sz = 0, live = 0;
    for (let i = 0; i < n; i++) {
      fx[i] = 0; fy[i] = 0; fz[i] = 0; w[i] = W0;
      if (deg[i] === 0) continue;
      live++; sx += x[i]; sy += y[i]; sz += z[i];
      if (x[i] < lox) lox = x[i]; if (x[i] > hix) hix = x[i];
      if (y[i] < loy) loy = y[i]; if (y[i] > hiy) hiy = y[i];
      if (z[i] < loz) loz = z[i]; if (z[i] > hiz) hiz = z[i];
    }
    if (live === 0) return;
    // springs
    const e = h.ends; this.springs = 0; this.length = 0;
    for (let s = 0; s < h.slots; s++) {
      if (!h.alive[s]) continue;
      const a = e[s * 3], b = e[s * 3 + 1];
      this.spring(a, b);
      if (h.arity[s] > 2) { const c = e[s * 3 + 2]; this.spring(b, c); this.spring(a, c); }
    }
    // repulsion
    this.cells = 0;
    const halfBox = Math.max(hix - lox, hiy - loy, hiz - loz) / 2 + 1e-3;
    this.cell((lox + hix) / 2, (loy + hiy) / 2, (loz + hiz) / 2, halfBox);
    for (let i = 0; i < n; i++) if (deg[i] > 0) this.insert(i);
    const { cn, mx, my, mz, cp, child, half, stack } = this;
    for (let c = 0; c < this.cells; c++) { const m = cn[c]; if (m > 0) { mx[c] /= m; my[c] /= m; mz[c] /= m; } }
    const { rx, ry, rz } = this, groups = Math.min(4, 1 + Math.floor(live / 900)), phase = this.tick++ % groups;
    for (let i = 0; i < n; i++) {
      if (deg[i] === 0) continue;
      if (i % groups !== phase) { fx[i] += rx[i]; fy[i] += ry[i]; fz[i] += rz[i]; continue; }
      const xi = x[i], yi = y[i], zi = z[i]; let ax = 0, ay = 0, az = 0, sp = 1;
      stack[0] = 0;
      while (sp > 0) {
        const c = stack[--sp], p = cp[c];
        if (p === i) continue;
        const dx = xi - mx[c], dy = yi - my[c], dz = zi - mz[c], d2 = dx * dx + dy * dy + dz * dz + SOFT;
        if (p >= 0 || p === -2 || 4 * half[c] * half[c] < THETA2 * d2) { const g = (cn[c] * (REPEL2 + REPEL3 / Math.sqrt(d2))) / (d2 * Math.sqrt(d2)); ax += dx * g; ay += dy * g; az += dz * g; continue; }
        const o = c * 8;
        for (let q = 0; q < 8; q++) { const k = child[o + q]; if (k !== 0) stack[sp++] = k; }
      }
      rx[i] = ax; ry[i] = ay; rz[i] = az; fx[i] += ax; fy[i] += ay; fz[i] += az;
    }
    // move, and note the new centroid and reach
    const mcx = sx / live, mcy = sy / live, mcz = sz / live; let far = 0;
    for (let i = 0; i < n; i++) {
      if (deg[i] === 0) continue;
      const g = OMEGA / w[i]; let dx = fx[i] * g, dy = fy[i] * g, dz = fz[i] * g;
      const m2 = dx * dx + dy * dy + dz * dz;
      if (m2 > MAX_MOVE * MAX_MOVE) { const q = MAX_MOVE / Math.sqrt(m2); dx *= q; dy *= q; dz *= q; }
      x[i] += dx; y[i] += dy; z[i] += dz;
      const rx = x[i] - mcx, ry = y[i] - mcy, rz = z[i] - mcz, r2 = rx * rx + ry * ry + rz * rz;
      if (r2 > far) far = r2;
    }
    // When a rule splits relations the springs all end up too short at once. Left to the springs that turns
    // into crumpling, so swell the whole layout about its centre instead until the mean spring is SLACK long.
    // (The picture is rescaled to the frame anyway, so only the shape matters.)
    if (this.springs > 0 && this.length < SLACK * this.springs) {
      const f = Math.min(SWELL, (SLACK * this.springs) / this.length);
      for (let i = 0; i < n; i++) { if (deg[i] === 0) continue; x[i] = mcx + (x[i] - mcx) * f; y[i] = mcy + (y[i] - mcy) * f; z[i] = mcz + (z[i] - mcz) * f; }
      far *= f * f;
    }
    this.cx = mcx; this.cy = mcy; this.cz = mcz; this.radius = Math.sqrt(far);
  }
  private spring(a: number, b: number): void {
    if (a === b) return;
    const dx = this.x[b] - this.x[a], dy = this.y[b] - this.y[a], dz = this.z[b] - this.z[a], d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9;
    this.springs++; this.length += d;
    const u = d - 1, g = (K_SPRING * u * (1 + STIFFEN * u * u)) / d;
    this.fx[a] += dx * g; this.fy[a] += dy * g; this.fz[a] += dz * g; this.fx[b] -= dx * g; this.fy[b] -= dy * g; this.fz[b] -= dz * g;
    const k = K_SPRING * (1 + 3 * STIFFEN * u * u); this.w[a] += k; this.w[b] += k;
  }
}

class HypergraphArchetype implements Archetype {
  readonly id = 'hypergraph';
  readonly kind = 'flow' as const;
  readonly particleCount: number;
  readonly graph: Hypergraph;
  private readonly rng: () => number;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly layout: Layout;
  private readonly nodePool: number; private readonly binPool: number; // particles for nodes, then BINS pools for relations
  private readonly sx: Float32Array; private readonly sy: Float32Array; private readonly sz: Float32Array; // node positions on screen
  private readonly jit: Float32Array; // offsets that make a node a small cluster
  private readonly cap: number; // most nodes
  private speed = 1; private turn = 1;
  private budget = 0; private growing = true; private held = 0; private angle = 0.6;
  private viewR = 2; private vx = 0; private vy = 0; private vz = 0;
  private counter: BallCounter | null = null; private dim = NaN; private dimR2 = 0;

  constructor(config: ArchetypeConfig) {
    this.rng = mulberry32((config.seed ^ 0x51ed270b) >>> 0);
    const rule = RULES[Math.min(RULES.length - 1, Math.max(0, Math.round(config.params.rule ?? 0) || 0))];
    const want = Math.max(50, Math.round(config.params.size ?? 3300));
    const count = Math.max(16_000, config.particleCount);
    this.particleCount = count;
    this.nodePool = Math.floor(count / 8);
    this.cap = Math.min(want, this.nodePool);
    this.binPool = Math.floor((count - this.nodePool) / BINS);
    const nodeCap = Math.min(this.cap, this.nodePool) + 8, relCap = Math.min(4 * nodeCap, BINS * this.binPool) * 3 + 256;
    this.graph = new Hypergraph(rule, relCap, nodeCap);
    this.layout = new Layout(nodeCap);
    this.positions = new Float32Array(count * 3); this.colors = new Float32Array(count * 3);
    this.sx = new Float32Array(nodeCap); this.sy = new Float32Array(nodeCap); this.sz = new Float32Array(nodeCap);
    this.jit = new Float32Array(NODE_PER_MAX * 3);
    for (let q = 1; q < NODE_PER_MAX; q++) { // q = 0 sits on the node itself
      let a = 0, b = 0, c = 0;
      do { a = this.rng() * 2 - 1; b = this.rng() * 2 - 1; c = this.rng() * 2 - 1; } while (a * a + b * b + c * c > 1);
      this.jit[q * 3] = a; this.jit[q * 3 + 1] = b; this.jit[q * 3 + 2] = c;
    }
    const col = this.colors;
    for (let k = 0; k < this.nodePool; k++) { col[k * 3] = 2.4; col[k * 3 + 1] = 2.3; col[k * 3 + 2] = 2.0; }
    for (let k = this.nodePool; k < count; k++) {
      const bin = Math.min(BINS - 1, Math.floor((k - this.nodePool) / this.binPool)), c = AGE[bin];
      col[k * 3] = c[0] * 0.62; col[k * 3 + 1] = c[1] * 0.62; col[k * 3 + 2] = c[2] * 0.62;
    }
    this.readParams(config.params);
    this.restart();
    this.sync();
  }

  private readParams(p: ResolvedParams): void { this.speed = Math.max(0, p.speed ?? 1); this.turn = p.turn ?? 1; }

  private restart(): void {
    const g = this.graph, L = this.layout;
    g.reset();
    for (let i = 0; i < g.nodeIds; i++) { const q = i > 0 ? 0.5 : 0; L.place(i, (this.rng() - 0.5) * q, (this.rng() - 0.5) * q, (this.rng() - 0.5) * q); }
    L.cx = 0; L.cy = 0; L.cz = 0; L.radius = 0;
    this.budget = 0; this.growing = true; this.held = 0; this.counter = null; this.dim = NaN; this.dimR2 = 0;
    this.viewR = 2; this.vx = 0; this.vy = 0; this.vz = 0;
    g.plan();
  }

  /** apply one event and give its new nodes a place: the middle of the older nodes they are tied to, nudged */
  private event(): boolean {
    const g = this.graph, L = this.layout, firstNode = g.nodeIds;
    if (!g.applyNext()) return false;
    const e = g.ends, rels = g.rule.rhs.length;
    let ex = 0, ey = 0, ez = 0, en = 0; // the middle of all the older nodes in the event
    for (let s = g.firstNewRel; s < g.firstNewRel + rels; s++) for (let k = 0; k < g.arity[s]; k++) { const v = e[s * 3 + k]; if (v < firstNode) { ex += L.x[v]; ey += L.y[v]; ez += L.z[v]; en++; } }
    if (en > 0) { ex /= en; ey /= en; ez /= en; }
    for (let v = firstNode; v < g.nodeIds; v++) {
      let ax = 0, ay = 0, az = 0, an = 0, one = -1, several = false;
      for (let s = g.firstNewRel; s < g.firstNewRel + rels; s++) {
        const ar = g.arity[s]; let has = false;
        for (let k = 0; k < ar; k++) if (e[s * 3 + k] === v) has = true;
        if (!has) continue;
        for (let k = 0; k < ar; k++) { const u = e[s * 3 + k]; if (u < firstNode) { ax += L.x[u]; ay += L.y[u]; az += L.z[u]; an++; if (one >= 0 && u !== one) several = true; one = u; } }
      }
      if (an > 0) { ax /= an; ay /= an; az /= an; } else { ax = ex; ay = ey; az = ez; }
      const reach = several ? 0.1 : 1.6; // tied to a single older node: stand off from it
      L.place(v, ax + (this.rng() - 0.5) * reach, ay + (this.rng() - 0.5) * reach, az + (this.rng() - 0.5) * reach);
    }
    return true;
  }

  /** plan the next step; if the rule no longer fits, or the step would pass the largest size, stop growing */
  private nextStep(): boolean {
    const g = this.graph, m = g.plan();
    if (m === 0 || g.nodes + m * g.addsNodes > this.cap || !g.room() || g.relations + m * g.addsRelations > BINS * this.binPool) this.growing = false;
    return this.growing;
  }

  private grow(): void {
    const g = this.graph;
    if (!this.growing) {
      if (!this.counter) this.counter = new BallCounter(g);
      if (!this.counter.done && this.counter.advance(8)) {
        const V = this.counter.volumes(), [r1, r2] = fitRange(V);
        this.dim = fitDimension(V, r1, r2); this.dimR2 = r2;
      }
      if (this.speed > 0 && ++this.held > HOLD) this.restart();
      return;
    }
    // events this frame: a step of a rule that fits in many places takes about a second and a half;
    // a rule that fits in one place at a time keeps pace with the size of the graph
    this.budget += this.speed * Math.max(0.2, g.nodes / PACE, g.planned / STEP_FRAMES);
    while (this.budget >= 1) {
      this.budget -= 1;
      if (g.cursor >= g.planned && !this.nextStep()) { this.budget = 0; return; }
      this.event();
    }
  }

  private sync(): void {
    const g = this.graph, L = this.layout, pos = this.positions, { sx, sy, sz } = this;
    // frame: follow the centroid and the reach, quickly when growing and slowly when shrinking
    const target = Math.max(1.2, L.radius + 0.5);
    this.viewR += (target - this.viewR) * (target > this.viewR ? 0.35 : 0.03);
    this.vx += (L.cx - this.vx) * 0.15; this.vy += (L.cy - this.vy) * 0.15; this.vz += (L.cz - this.vz) * 0.15;
    const scale = 1.12 / this.viewR, ca = Math.cos(this.angle) * scale, sa = Math.sin(this.angle) * scale;
    const n = g.nodeIds, deg = g.deg;
    // nodes
    const perNode = Math.max(1, Math.min(NODE_PER_MAX, Math.floor(this.nodePool / Math.max(1, g.nodes)))), nodeR = Math.min(0.016, 0.1 * scale);
    let k = 0;
    for (let i = 0; i < n; i++) {
      if (deg[i] === 0) continue;
      const x = L.x[i] - this.vx, y = L.y[i] - this.vy, z = L.z[i] - this.vz;
      const X = x * ca + z * sa, Z1 = z * ca - x * sa, Y = y * scale * TILT_C - Z1 * TILT_S, Z = y * scale * TILT_S + Z1 * TILT_C;
      sx[i] = X; sy[i] = Y; sz[i] = Z;
      for (let q = 0; q < perNode && k < this.nodePool; q++, k++) { pos[k * 3] = X + this.jit[q * 3] * nodeR; pos[k * 3 + 1] = Y + this.jit[q * 3 + 1] * nodeR; pos[k * 3 + 2] = Z + this.jit[q * 3 + 2] * nodeR; }
    }
    for (; k < this.nodePool; k++) { pos[k * 3] = 0; pos[k * 3 + 1] = -46; pos[k * 3 + 2] = 0; }
    // relations, oldest first: the one at place r of R takes colour ⌊r·BINS/R⌋
    const R = g.relations, e = g.ends, loopR = LOOP_R * scale;
    let rank = 0, bin = -1, binEnd = 0, per = 0, base = this.nodePool - this.binPool;
    k = this.nodePool;
    for (let s = 0; s < g.slots; s++) {
      if (!g.alive[s]) continue;
      while (rank >= binEnd) { // on to the next colour, parking what is left of this one
        if (bin >= 0) for (const end = base + this.binPool; k < end; k++) { pos[k * 3] = 0; pos[k * 3 + 1] = -46; pos[k * 3 + 2] = 0; }
        bin++; base += this.binPool; k = base;
        const start = Math.ceil((bin * R) / BINS); binEnd = Math.ceil(((bin + 1) * R) / BINS);
        per = Math.min(PER_MAX, Math.floor(this.binPool / Math.max(1, binEnd - start)));
      }
      // a pair a→b is one leg; a triple is a→b, b→c, and c→a too when the three nodes differ (a triangle)
      const a = e[s * 3], b = e[s * 3 + 1], three = g.arity[s] > 2, c = three ? e[s * 3 + 2] : b;
      const legs = three ? (a !== b && b !== c && c !== a ? 3 : 2) : 1;
      for (let q = 0; q < per; q++, k++) {
        const t = ((q + 0.5) / per) * legs, leg = Math.min(legs - 1, Math.floor(t)), f = t - leg;
        const u = leg === 0 ? a : leg === 1 ? b : c, v = leg === 0 ? b : leg === 1 ? c : a;
        if (u !== v) {
          pos[k * 3] = sx[u] + (sx[v] - sx[u]) * f; pos[k * 3 + 1] = sy[u] + (sy[v] - sy[u]) * f; pos[k * 3 + 2] = sz[u] + (sz[v] - sz[u]) * f;
        } else { // a repeated node: a small loop through it
          const d = (rank + leg * 3) % 6, U = LOOP_U[d], W = LOOP_V[d], cs = Math.cos(f * 6.2831853), sn = Math.sin(f * 6.2831853);
          pos[k * 3] = sx[u] + loopR * (U[0] * (1 - cs) + W[0] * sn); pos[k * 3 + 1] = sy[u] + loopR * (U[1] * (1 - cs) + W[1] * sn); pos[k * 3 + 2] = sz[u] + loopR * (U[2] * (1 - cs) + W[2] * sn);
        }
      }
      rank++;
    }
    for (const end = this.particleCount; k < end; k++) { pos[k * 3] = 0; pos[k * 3 + 1] = -46; pos[k * 3 + 2] = 0; }
  }

  step(_dt: number, p: ResolvedParams): void {
    this.readParams(p);
    this.grow();
    this.layout.relax(this.graph);
    this.angle += 0.004 * this.turn;
    this.sync();
  }

  /** the measured growth dimension of the held structure (NaN while growing or still measuring) */
  dimension(): number { return this.dim; }

  readPositions(): Float32Array { return this.positions; }
  readColors(): Float32Array { return this.colors; }
  readState(): Float64Array { const g = this.graph; return Float64Array.of(g.step, g.cursor, this.held, this.angle, g.nodes, g.relations); }
  loadState(s: Float64Array): void { // the rewriting is deterministic, so the state is how far it has run; replay to there
    if (s.length !== 6 || !(s[0] >= 0) || !(s[1] >= 0)) return;
    const step = Math.round(s[0]), cursor = Math.round(s[1]), g = this.graph;
    this.restart();
    let since = 0, relaxes = 0;
    for (;;) {
      if (g.cursor >= g.planned && !this.nextStep()) break;
      if (g.step > step || (g.step === step && g.cursor >= cursor)) break;
      this.event();
      if (++since >= Math.max(1, g.nodes >> 4) && relaxes < 160) { since = 0; relaxes++; this.layout.relax(g); }
    }
    for (let i = 0; i < 20; i++) this.layout.relax(g);
    this.held = this.growing ? 0 : Math.max(0, Math.min(HOLD, Math.round(s[2])));
    this.angle = Number.isFinite(s[3]) ? s[3] : this.angle;
    this.viewR = Math.max(1.2, this.layout.radius + 0.5); this.vx = this.layout.cx; this.vy = this.layout.cy; this.vz = this.layout.cz;
    this.sync();
  }
  getHierarchy(): NodeSpec[] {
    const g = this.graph;
    const tail = this.growing ? 'growing' : Number.isFinite(this.dim) ? `growth dimension ≈ ${this.dim.toFixed(2)} (r = 2 to ${this.dimR2})` : 'measuring';
    return [{ id: 'root', parentId: null, label: `${g.rule.name} · step ${g.step} · ${g.nodes} nodes · ${g.relations} relations · ${tail}`, stateOffset: 0, stateLength: 6 }];
  }
  renderHint(): RenderHint { return { geometry: 'points', pointSize: 0.011 }; }
  dispose(): void { /* buffers GC with the instance */ }
}

export const hypergraphFactory: ArchetypeFactory = {
  id: 'hypergraph',
  label: 'Hypergraph Rewriting (Space from Rules)',
  category: 'Computation',
  kind: 'flow',
  params: [
    { key: 'rule', label: 'rule', min: 0, max: RULES.length - 1, step: 1, default: 0, rebuild: true, options: { lump: 0, loop: 1, tree: 2, 'nested triangle': 3, sheet: 4 } },
    { key: 'speed', label: 'growth speed', min: 0.25, max: 4, step: 0.25, default: 1 },
    { key: 'size', label: 'largest size', min: 400, max: 3300, step: 100, default: 3300, rebuild: true, options: { 'about 400 nodes': 400, 'about 1200 nodes': 1200, 'about 3300 nodes': 3300 } },
    { key: 'turn', label: 'turn', min: 0, max: 3, step: 0.25, default: 1 },
  ],
  defaultParticleCount: 64_000,
  particleCountOptions: [64_000],
  defaultDt: 0.016,
  defaultTrail: 0,
  bloom: 0.5,
  create: (config) => new HypergraphArchetype(config),
};
