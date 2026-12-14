import type {
  Archetype,
  ArchetypeConfig,
  ArchetypeFactory,
  NodeSpec,
  RenderHint,
  ResolvedParams,
} from '../core/archetype';
import { mulberry32 } from '../state/rng';

// Busy Beaver — the longest-running small Turing machines. A Turing machine here has n states and a tape of
// cells holding 0 or 1. At each step it reads the cell under its head and, according to its state, writes a
// symbol, moves one cell left or right and changes state. Start every n-state machine on a blank tape; of
// those that eventually halt, the one that runs longest is the busy beaver. The records are 6, 21, 107 and
// 47,176,870 steps for 2, 3, 4 and 5 states.
//
// The picture is a space-time diagram: tape left to right, time downward, cells holding 1 lit, the head in
// amber. For the small machines every step is a row. For long runs the diagram keeps re-scaling so that the
// whole history so far fits: each row is one sample of the tape taken from an equal stretch of the run (at a
// random moment within it, so that a machine's own rhythm cannot hide between samples), and columns are bins of
// tape cells, lit in proportion to the share of 1s in them. The "logarithmic" time axis gives each row an equal
// ratio of time instead. Green ticks on the left edge mark the moments the 5-state champion (or Antihydra)
// returns to its simple landmark configuration. On the right: the machine's states (each as bright as the share
// of recent steps spent in it), a red square that lights when it halts, the step count, a bar for progress
// towards the halt, the number of 1s on the tape, and the real tape around the head over the last 35 steps,
// one row per step.
//
// Exact: the machines are run step by step on an integer tape; nothing is approximated in the run itself, and
// the tests pin every step count and every count of 1s by running the machines. Approximate: only the drawing
// of long runs, which samples time and bins the tape. The run is spread over frames at a pace that starts slow
// and speeds up, so it is not shown in real proportion to time; the bar is.
//
// The 5-state champion is a counter in disguise. Each time it stands in state A on a blank with one solid
// block of x ones to its right and nothing else on the tape, the next such moment has x → 5x/3 + 6 (x a
// multiple of 3) or (5x + 22)/3 (x one more than a multiple of 3); if x is two more than a multiple of 3 it
// halts instead. From the blank tape: 0, 6, 16, 34, 64, 114, 196, 334, 564, 946, 1584, 2646, 4416, 7366, 12284,
// halt. Derived from the run here and checked in the tests, with the number of steps each lap takes.
//
// Two machines that are not champions are included for contrast. The counter was written for this page: it has
// a halt instruction that it can never reach, and counts in binary for ever. Antihydra is a 6-state machine
// reported in 2024 whose halting is an open problem; its table and rules are taken from the BusyBeaverWiki and
// its first laps are checked here against those rules.
//
// Sources: T. Radó, "On non-computable functions", Bell System Technical Journal 41 (1962) 877. H. Marxen and
// J. Buntrock, "Attacking the Busy Beaver 5", Bulletin of the EATCS 40 (1990) 247. The bbchallenge
// Collaboration, "Determination of the fifth Busy Beaver value", arXiv:2509.12337 (2025). BusyBeaverWiki,
// "Antihydra".

// ───────────────────────────── the science ─────────────────────────────

export interface MachineSpec {
  readonly name: string;
  /** standard text form: one group per state (A first), each giving the action on reading 0 then on reading 1 as
   *  write, move, next state; Z is halt, and --- an undefined instruction (treated as write 1, move right, halt) */
  readonly code: string;
  /** steps to halt from a blank tape, counting the halting step, where the machine is known to halt */
  readonly steps?: number;
  /** 1s left on the tape at the halt */
  readonly ones?: number;
  /** which landmark configuration the picture marks: 1 the 5-state champion's solid block, 2 Antihydra's pair */
  readonly laps?: 1 | 2;
}

export const MACHINES: readonly MachineSpec[] = [
  { name: '2-state champion', code: '1RB1LB_1LA1RZ', steps: 6, ones: 4 },
  { name: '3-state champion', code: '1RB1RZ_1LB0RC_1LC1LA', steps: 21, ones: 5 },
  { name: '4-state champion', code: '1RB1LB_1LA0LC_1RZ1LD_1RD0RA', steps: 107, ones: 13 },
  { name: '5-state champion', code: '1RB1LC_1RC1RB_1RD0LE_1LA1LD_1RZ0LA', steps: 47_176_870, ones: 4098, laps: 1 },
  { name: 'binary counter', code: '1LB1RZ_1RC0LB_0RC1LB' }, // state A runs once and is never entered again, so its halt is out of reach
  { name: 'Antihydra', code: '1RB1RA_0LC1LE_1LD1LC_1LA0LB_1LF1RE_---0RA', laps: 2 }, // halting unknown
];

/** The table as (state × 2 + symbol) × 3 → symbol to write, move (−1 left, +1 right), next state (−1 = halt). */
export function parseMachine(code: string): Int8Array {
  const groups = code.split('_'), table = new Int8Array(groups.length * 6);
  groups.forEach((g, s) => {
    if (g.length !== 6) throw new Error(`bad state ${g}`);
    for (let sym = 0; sym < 2; sym++) {
      const a = g.slice(sym * 3, sym * 3 + 3), i = (s * 2 + sym) * 3;
      if (a === '---') { table[i] = 1; table[i + 1] = 1; table[i + 2] = -1; continue; }
      const next = a[2] === 'Z' ? -1 : a.charCodeAt(2) - 65;
      if ((a[0] !== '0' && a[0] !== '1') || (a[1] !== 'L' && a[1] !== 'R') || next < -1 || next >= groups.length) throw new Error(`bad instruction ${a}`);
      table[i] = a[0] === '1' ? 1 : 0; table[i + 1] = a[1] === 'R' ? 1 : -1; table[i + 2] = next;
    }
  });
  return table;
}

/** A Turing machine on a two-symbol tape. The tape is a fixed array with cell 0 in the middle; a run stops
 *  (and sets `offTape`) if the head would leave it. */
export class TuringMachine {
  readonly table: Int8Array;
  readonly states: number;
  readonly tape: Uint8Array;
  readonly origin: number; // index of cell 0
  /** how many times each instruction (state × 2 + symbol) has run */
  readonly used: Float64Array;
  head = 0; // index into `tape`
  state = 0; // −1 once halted
  steps = 0;
  ones = 0;
  lo = 0; hi = 0; // leftmost and rightmost cells the head has been on (indices)
  offTape = false;

  constructor(readonly code: string, size = 1 << 15) {
    this.table = parseMachine(code);
    this.states = this.table.length / 6;
    this.tape = new Uint8Array(size);
    this.origin = size >> 1;
    this.used = new Float64Array(this.states * 2);
    this.reset();
  }

  get halted(): boolean { return this.state < 0; }
  /** head position, in cells from where it started */
  get position(): number { return this.head - this.origin; }

  /** blank tape, head on cell 0, state A */
  reset(): void {
    this.tape.fill(0); this.used.fill(0);
    this.head = this.lo = this.hi = this.origin; this.state = 0; this.steps = 0; this.ones = 0; this.offTape = false;
  }

  /** put the machine in a chosen configuration: `cells` laid out from cell `from`, head on cell `head`, in `state` */
  load(cells: ArrayLike<number>, from: number, head: number, state: number): void {
    this.reset();
    for (let i = 0; i < cells.length; i++) if (cells[i]) { this.tape[this.origin + from + i] = 1; this.ones++; }
    this.head = this.lo = this.hi = this.origin + head; this.state = state;
  }

  /** run up to `max` steps; with `stopAtEdge`, also stop right after any step that leaves the head on the leftmost
   *  or the rightmost cell it has ever been on. Returns the number of steps taken. The halting step counts. */
  run(max: number, stopAtEdge = false): number {
    const t = this.table, tape = this.tape, used = this.used, end = tape.length - 1;
    let h = this.head, s = this.state, lo = this.lo, hi = this.hi, ones = this.ones, n = 0;
    while (n < max && s >= 0) {
      if (h <= 0 || h >= end) { this.offTape = true; break; }
      const r = tape[h], k = s * 2 + r, i = k * 3, w = t[i];
      tape[h] = w; ones += w - r; used[k]++; h += t[i + 1]; s = t[i + 2]; n++;
      if (h <= lo) { lo = h; if (stopAtEdge) break; } else if (h >= hi) { hi = h; if (stopAtEdge) break; }
    }
    this.head = h; this.state = s; this.lo = lo; this.hi = hi; this.ones = ones; this.steps += n;
    return n;
  }
}

/** The 5-state champion's landmark: in state A on a blank, with one solid block of x ones immediately to the
 *  right and nothing else on the tape. Returns x, or −1 if the machine is not in such a configuration. */
export function champion5Block(tm: TuringMachine): number {
  if (tm.state !== 0 || tm.tape[tm.head] !== 0) return -1;
  let x = 0; while (tm.tape[tm.head + 1 + x] === 1) x++;
  return x === tm.ones ? x : -1;
}
/** The block at the next landmark, or −1 if the machine halts first (measured from the run; see the tests). */
export function champion5Next(x: number): number { return x % 3 === 0 ? (5 * x) / 3 + 6 : x % 3 === 1 ? (5 * x + 22) / 3 : -1; }
/** Steps from the landmark with block x to the next landmark, or to the halt. */
export function champion5LapSteps(x: number): number {
  const k = Math.floor(x / 3);
  return x % 3 === 0 ? 5 * k * k + 19 * k + 15 : x % 3 === 1 ? 5 * k * k + 25 * k + 27 : 6 * k + 12;
}

/** Antihydra's landmark A(a, b): in state E on a blank at the right-hand end, with b ones to its left, then one
 *  0, then a ones, and nothing else. Returns a and b through `out`; false if not in such a configuration. */
export function antihydraPair(tm: TuringMachine, out: Int32Array | number[]): boolean {
  if (tm.state !== 4 || tm.tape[tm.head] !== 0) return false;
  let b = 0; while (tm.tape[tm.head - 1 - b] === 1) b++;
  let a = 0; while (tm.tape[tm.head - 2 - b - a] === 1) a++;
  if (b < 2 || a + b !== tm.ones) return false;
  out[0] = a; out[1] = b;
  return true;
}
/** The rules given on the BusyBeaverWiki: A(a, 2b) → A(a + 2, 3b + 2); A(a + 1, 2b + 1) → A(a, 3b + 3);
 *  A(0, 2b + 1) halts. Returns [a, b, steps], with a = −1 for the halt. The halt's step count includes the
 *  halting step itself, so it is one more than the wiki's, which stops on reaching the undefined instruction. */
export function antihydraNext(a: number, b: number): [number, number, number] {
  const h = Math.floor(b / 2);
  if (b % 2 === 0) return [a + 2, 3 * h + 2, 2 * a + 3 * h * h + 12 * h + 11];
  if (a === 0) return [-1, -1, 3 * h * h + 9 * h];
  return [a - 1, 3 * h + 3, 3 * h * h + 12 * h + 5];
}

// ───────────────────────────── the picture ─────────────────────────────

const TAPE = 1 << 15; // cells; the 5-state champion uses 12,289 of them
const RUN_LIMIT = 16_000_000; // machines with no known halt restart after this many steps
const DC = 336, DR = 280, PITCH = 0.0068; // the diagram: display columns × rows, and their spacing
const PX0 = -1.64, PY1 = 0.952, PW = DC * PITCH, PH = DR * PITCH; // its left edge, top edge, width and height
const BINS = 1024; // stored columns per sampled row, centred on cell 0; each holds the count of 1s in 2^shift cells
const LIN_ROWS = 512; // one sample from each equal stretch of the run; when full, every other one is dropped and the stretch doubles
const LOG_ROWS = 1024, LOG_EVERY = 256, LOG_RATIO = 1.02; // every step up to 256, then stretches growing 2% a sample
const HP = 6, HN = 160; // particles per display row for the head's past positions; particles for the head now
const MAXT = 32, TP = 24, BTP = 8; // lap ticks: how many, particles each on the diagram's edge and under the bar
const RX0 = 0.78; // left edge of the right-hand column
const WD = 33, RD = 36, DP = 0.0275, DY0 = -0.952, LP = 9, HD = 16; // tape close-up: cells × steps, spacing, bottom edge
const GP = 0.013, BP = 5, GLY_Y = 0.83, GLY_STEP = 0.13; // state letters: dot spacing, bright particles per dot
const SP = 12; // particles per segment of a seven-segment digit
const STEP_DIGITS = 8, ONES_DIGITS = 5;
const BAR_Y = 0.335, BAR_W = 0.9, BAR_H = 0.03, FRAME = 240, FILL = 900;
const OUTLINE = 700;
const PARK = -46;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const GLYPHS = [ // A to F, then a stop square
  ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  ['.....', '#####', '#####', '#####', '#####', '#####', '.....'],
];
const SEGMENTS = [0b0111111, 0b0000110, 0b1011011, 0b1001111, 0b1100110, 0b1101101, 0b1111101, 0b0000111, 0b1111111, 0b1101111]; // bits a…g
const SEG_ENDS = [[0, 1, 1, 1], [1, 1, 1, 0.5], [1, 0.5, 1, 0], [0, 0, 1, 0], [0, 0, 0, 0.5], [0, 0.5, 0, 1], [0, 0.5, 1, 0.5]];
const GLYPH_DOTS = GLYPHS.map((g) => g.join('').split('').filter((ch) => ch === '#').length);
const GLYPH_TOTAL = GLYPH_DOTS.reduce((a, b) => a + b, 0);

const COUNT = DC * DR + DR * HP + HN + MAXT * TP + WD * RD * (1 + LP) + RD * HD + GLYPH_TOTAL * (1 + BP)
  + (STEP_DIGITS + ONES_DIGITS) * 7 * SP + 25 + FRAME + FILL + MAXT * BTP + OUTLINE;

const commas = (n: number): string => Math.round(n).toString().replace(/\B(?=(\d{3})+$)/g, ',');

class BusyBeaverArchetype implements Archetype {
  readonly id = 'busyBeaver';
  readonly kind = 'flow' as const;
  readonly particleCount = COUNT;
  readonly tm: TuringMachine;
  private readonly spec: MachineSpec;
  private readonly index: number;
  private readonly positions = new Float32Array(COUNT * 3);
  private readonly colors = new Float32Array(COUNT * 3);
  // where each group of particles starts
  private readonly oTrace: number; private readonly oHead: number; private readonly oTick: number;
  private readonly oDim: number; private readonly oLit: number; private readonly oDHead: number;
  private readonly oGlyph: number; private readonly oSteps: number; private readonly oOnes: number; private readonly oIcon: number;
  private readonly oFrame: number; private readonly oFill: number; private readonly oBarTick: number; private readonly oOutline: number;
  private readonly ux: Float32Array; private readonly uy: Float32Array; // a point in the unit disc for each particle
  // the sampled history, twice: evenly spaced in time, and logarithmically spaced
  private readonly lin = new Uint16Array(LIN_ROWS * BINS); private readonly linHead = new Int32Array(LIN_ROWS);
  private readonly log = new Uint16Array(LOG_ROWS * BINS); private readonly logHead = new Int32Array(LOG_ROWS); private readonly logAt = new Float64Array(LOG_ROWS);
  private readonly live = new Uint16Array(BINS); private readonly merged = new Uint16Array(BINS);
  private nLin = 0; private delta = 1; private nLog = 0; private shift = 0;
  private nextLin = 0; private nextLog = 0; private jitter: () => number; private readonly seed: number; // when the next samples fall
  // a short record of single steps for the close-up: the cell written and what it held before
  private readonly recCell = new Int32Array(RD); private readonly recOld = new Uint8Array(RD); private nRec = 0; private recAt = 0;
  private readonly win = new Uint8Array(WD); private centre = 0;
  private readonly lapAt = new Float64Array(MAXT); private nLaps = 0; private lapValue = -1; private lapSecond = -1; private lastLapStep = -1;
  private readonly pair = new Int32Array(2);
  private readonly share = new Float32Array(6); private readonly usedBefore = new Float64Array(12);
  // per-frame tables for the diagram
  private readonly tau = new Float64Array(DR); private readonly rowOf = new Int32Array(DR); private readonly bandTop = new Int32Array(DR); private readonly bandBot = new Int32Array(DR);
  private readonly colA = new Int32Array(DC); private readonly colB = new Int32Array(DC); private readonly colCells = new Int32Array(DC);
  private readonly need = new Int32Array(4 * DC); private readonly gx = new Float32Array(DC);
  private readonly fixed: boolean; private readonly minSpan: number; private fixLo = 0; private fixHi = 0;
  private speed = 1; private axis = 0; private acc = 0; private held = 0; private done = false;

  constructor(config: ArchetypeConfig) {
    this.index = Math.min(MACHINES.length - 1, Math.max(0, Math.round(config.params.machine ?? 3)));
    this.spec = MACHINES[this.index];
    this.tm = new TuringMachine(this.spec.code, TAPE);
    // A short halting run is drawn at a fixed scale, every step a row; for that the whole run is needed in advance.
    this.fixed = this.spec.steps !== undefined && this.spec.steps <= 400;
    this.minSpan = this.fixed ? this.spec.steps! + 1 : 24;
    if (this.fixed) {
      this.tm.run(this.spec.steps! + 1);
      const want = Math.max(this.tm.hi - this.tm.lo + 3, Math.ceil(((PW / PH) * this.minSpan) / 8)); // cells no wider than eight rows
      const mid = (this.tm.lo + this.tm.hi + 1) / 2;
      this.fixLo = Math.round(mid - want / 2); this.fixHi = this.fixLo + want;
      this.tm.reset();
    }
    this.seed = config.seed; this.jitter = mulberry32(this.seed);
    const rng = mulberry32((config.seed ^ 0x2545f491) >>> 0);
    this.ux = new Float32Array(COUNT); this.uy = new Float32Array(COUNT);
    for (let k = 0; k < COUNT; k++) { const r = Math.sqrt(rng()), a = rng() * 6.2831853; this.ux[k] = r * Math.cos(a); this.uy[k] = r * Math.sin(a); }
    let o = DC * DR;
    this.oTrace = o; o += DR * HP;
    this.oHead = o; o += HN;
    this.oTick = o; o += MAXT * TP;
    this.oDim = o; o += WD * RD;
    this.oLit = o; o += WD * RD * LP;
    this.oDHead = o; o += RD * HD;
    this.oGlyph = o; o += GLYPH_TOTAL * (1 + BP);
    this.oSteps = o; o += STEP_DIGITS * 7 * SP;
    this.oOnes = o; o += ONES_DIGITS * 7 * SP;
    this.oIcon = o; o += 25;
    this.oFrame = o; o += FRAME;
    this.oFill = o; o += FILL;
    this.oBarTick = o; o += MAXT * BTP;
    this.oOutline = o;
    for (let c = 0; c < DC; c++) this.gx[c] = PX0 + (c + 0.5) * PITCH;
    this.paint();
    this.park(0, COUNT);
    this.still();
    this.readParams(config.params);
    this.restart();
    this.sync();
  }

  private readParams(p: ResolvedParams): void { this.speed = Math.max(0, p.speed ?? 1); this.axis = Math.round(p.axis ?? 0); }

  private paint(): void {
    const col = this.colors;
    const fill = (from: number, to: number, r: number, g: number, b: number) => { for (let k = from; k < to; k++) { col[k * 3] = r; col[k * 3 + 1] = g; col[k * 3 + 2] = b; } };
    fill(0, this.oTrace, 1.1, 2.7, 3.8); // cells holding 1
    fill(this.oTrace, this.oHead, 3.4, 1.5, 0.2); // where the head was
    fill(this.oHead, this.oTick, 3.6, 2.2, 0.6); // the head now
    fill(this.oTick, this.oDim, 0.45, 1.7, 0.6); // lap ticks
    fill(this.oDim, this.oLit, 0.2, 0.3, 0.6);
    fill(this.oLit, this.oDHead, 1.0, 2.5, 3.5);
    fill(this.oDHead, this.oGlyph, 2.6, 1.4, 0.3);
    let k = this.oGlyph;
    for (let g = 0; g < GLYPHS.length; g++) for (let d = 0; d < GLYPH_DOTS[g]; d++) {
      fill(k, k + 1, 0.6, 0.85, 1.5); k++;
      if (g === 6) fill(k, k + BP, 2.6, 0.35, 0.22); else fill(k, k + BP, 2.4, 1.2, 0.22);
      k += BP;
    }
    fill(this.oSteps, this.oOnes, 3.4, 3.5, 4.0);
    fill(this.oOnes, this.oFrame, 1.0, 2.6, 3.6); // the count of 1s and its square, in the colour of a 1
    fill(this.oFrame, this.oFill, 0.3, 0.42, 0.75);
    fill(this.oFill, this.oOutline, 0.7, 2.6, 0.9);
    fill(this.oOutline, COUNT, 0.24, 0.33, 0.63);
  }

  private put(k: number, x: number, y: number): void { const p = this.positions; p[k * 3] = x; p[k * 3 + 1] = y; p[k * 3 + 2] = 0; }
  private park(from: number, to: number): void { const p = this.positions; for (let k = from; k < to; k++) { p[k * 3] = 0; p[k * 3 + 1] = PARK; p[k * 3 + 2] = 0; } }

  /** the parts that never move: outlines, the close-up's grid of dots, the square beside the count of 1s */
  private still(): void {
    for (let q = 0; q < OUTLINE; q++) { // a faint frame round the diagram
      const f = (q + 0.5) / OUTLINE, per = 2 * (PW + PH), s = f * per, m = 0.012;
      if (s < PW) this.put(this.oOutline + q, PX0 + s, PY1 + m);
      else if (s < PW + PH) this.put(this.oOutline + q, PX0 + PW + m, PY1 - (s - PW));
      else if (s < 2 * PW + PH) this.put(this.oOutline + q, PX0 + PW - (s - PW - PH), PY1 - PH - m);
      else this.put(this.oOutline + q, PX0 - m, PY1 - PH + (s - 2 * PW - PH));
    }
    for (let r = 0; r < RD; r++) for (let c = 0; c < WD; c++) this.put(this.oDim + r * WD + c, RX0 + (c + 0.5) * DP, DY0 + (RD - 1 - r + 0.5) * DP);
    for (let q = 0; q < 25; q++) this.put(this.oIcon + q, RX0 + 0.02 + (q % 5) * 0.008, 0.155 + Math.floor(q / 5) * 0.008);
    if (this.spec.steps !== undefined) for (let q = 0; q < FRAME; q++) { // the bar's frame, only when there is a halt to progress towards
      const f = (q + 0.5) / FRAME, per = 2 * (BAR_W + BAR_H), s = f * per, m = 0.012;
      if (s < BAR_W) this.put(this.oFrame + q, RX0 + s, BAR_Y + BAR_H / 2 + m);
      else if (s < BAR_W + BAR_H) this.put(this.oFrame + q, RX0 + BAR_W + m, BAR_Y + BAR_H / 2 - (s - BAR_W));
      else if (s < 2 * BAR_W + BAR_H) this.put(this.oFrame + q, RX0 + BAR_W - (s - BAR_W - BAR_H), BAR_Y - BAR_H / 2 - m);
      else this.put(this.oFrame + q, RX0 - m, BAR_Y - BAR_H / 2 + (s - 2 * BAR_W - BAR_H));
    }
  }

  // ── the run ──

  private restart(): void {
    this.tm.reset();
    this.nLin = 0; this.delta = 1; this.nLog = 0; this.shift = 0; this.nextLin = 0; this.nextLog = 0;
    this.jitter = mulberry32((this.seed ^ 0x51ed270b) >>> 0);
    this.nRec = 0; this.recAt = 0; this.centre = this.tm.head;
    this.nLaps = 0; this.lapValue = -1; this.lapSecond = -1; this.lastLapStep = -1;
    this.share.fill(0); this.share[0] = 1; this.usedBefore.fill(0);
    this.acc = 0; this.held = 0; this.done = false;
    this.checkLap();
    this.captureLin(); this.captureLog();
  }

  /** time of the j-th logarithmic sample */
  private logTime(j: number): number { return j < LOG_EVERY ? j : Math.ceil(LOG_EVERY * Math.pow(LOG_RATIO, j - LOG_EVERY)); }

  /** count the 1s of the tape into bins of 2^shift cells, coarsening every stored row first if the tape has outgrown them */
  private bin(row: Uint16Array, at: number): void {
    const tm = this.tm, O = tm.origin;
    while (O - tm.lo > (BINS / 2) << this.shift || tm.hi - O >= (BINS / 2) << this.shift) this.coarsen();
    row.fill(0, at, at + BINS);
    const tape = tm.tape, sh = this.shift, base = at + BINS / 2;
    for (let c = tm.lo; c <= tm.hi; c++) if (tape[c]) row[base + ((c - O) >> sh)]++;
  }
  private coarsen(): void {
    const m = this.merged, quarter = BINS / 4;
    const one = (rows: Uint16Array, n: number) => {
      for (let r = 0; r < n; r++) {
        const at = r * BINS;
        m.fill(0);
        for (let j = 0; j < BINS; j++) m[quarter + (j >> 1)] += rows[at + j];
        rows.set(m, at);
      }
    };
    one(this.lin, this.nLin); one(this.log, this.nLog);
    this.shift++;
  }
  private captureLin(): void {
    if (this.nLin === LIN_ROWS) { // full: keep one of each pair of samples, chosen at random so that no rhythm of the machine can hide between them
      for (let r = 0; r < LIN_ROWS / 2; r++) { const from = 2 * r + (this.jitter() < 0.5 ? 0 : 1); this.lin.copyWithin(r * BINS, from * BINS, (from + 1) * BINS); this.linHead[r] = this.linHead[from]; }
      this.nLin = LIN_ROWS / 2; this.delta *= 2;
    }
    this.bin(this.lin, this.nLin * BINS); this.linHead[this.nLin] = this.tm.head; this.nLin++;
    this.nextLin = this.nLin * this.delta + Math.floor(this.jitter() * this.delta);
  }
  private captureLog(): void {
    if (this.nLog >= LOG_ROWS) return;
    this.bin(this.log, this.nLog * BINS); this.logHead[this.nLog] = this.tm.head; this.logAt[this.nLog] = this.tm.steps; this.nLog++;
    const from = this.logTime(this.nLog);
    this.nextLog = from + Math.floor(this.jitter() * (this.logTime(this.nLog + 1) - from));
  }

  private checkLap(): void {
    const tm = this.tm;
    if (!this.spec.laps || tm.steps === this.lastLapStep) return;
    if (this.spec.laps === 1) { const x = champion5Block(tm); if (x < 0) return; this.lapValue = x; }
    else { if (!antihydraPair(tm, this.pair)) return; this.lapValue = this.pair[0]; this.lapSecond = this.pair[1]; }
    this.lastLapStep = tm.steps;
    if (this.nLaps < MAXT) this.lapAt[this.nLaps++] = tm.steps;
  }

  private runSteps(n: number): void {
    const tm = this.tm, laps = !!this.spec.laps;
    while (n > 0 && !tm.halted && !tm.offTape) {
      let m = n;
      const toLin = this.nextLin - tm.steps; if (toLin < m) m = toLin;
      if (this.nLog < LOG_ROWS) { const toLog = this.nextLog - tm.steps; if (toLog < m) m = toLog; }
      const ran = tm.run(m, laps);
      if (ran === 0) break;
      n -= ran;
      if (laps) this.checkLap();
      if (tm.steps === this.nextLin) this.captureLin();
      if (this.nLog < LOG_ROWS && tm.steps === this.nextLog) this.captureLog();
    }
  }

  private advance(): void {
    const tm = this.tm;
    if (this.done) { if (++this.held > (this.fixed ? 240 : 420)) this.restart(); return; } // hold the final picture for 4 or 7 seconds
    // Pace: a short run takes 4 to 15 seconds; a long one starts at a few steps a second, then grows by 1.2% of the
    // steps so far each frame, up to 40,000 steps a frame.
    let rate: number;
    if (this.fixed) { const total = this.spec.steps!; rate = total / Math.min(900, Math.max(240, total * 30)); }
    else rate = Math.min(40_000, Math.max(0.06, 0.012 * tm.steps));
    this.acc += rate * this.speed;
    let n = Math.floor(this.acc); this.acc -= n;
    if (this.spec.steps === undefined) n = Math.min(n, RUN_LIMIT - tm.steps);
    if (n > 0) {
      const slow = Math.min(n, RD - 1);
      let fast = n - slow;
      if (this.spec.steps !== undefined) fast = Math.min(fast, this.spec.steps - (RD - 1) - tm.steps); // so the close-up has the steps up to the halt
      if (fast > 0) { this.runSteps(fast); this.nRec = 0; } // after a jump the earlier record no longer joins on
      for (let i = 0; i < slow && !tm.halted && !tm.offTape; i++) { // the last few one at a time, for the close-up
        this.recCell[this.recAt] = tm.head; this.recOld[this.recAt] = tm.tape[tm.head];
        this.recAt = (this.recAt + 1) % RD; if (this.nRec < RD - 1) this.nRec++;
        this.runSteps(1);
      }
      let total = 0; const used = tm.used, was = this.usedBefore; // share of this frame's steps spent in each state
      for (let k = 0; k < used.length; k++) total += used[k] - was[k];
      if (total > 0) for (let s = 0; s < tm.states; s++) {
        const f = (used[2 * s] - was[2 * s] + used[2 * s + 1] - was[2 * s + 1]) / total;
        this.share[s] = total > 8 ? this.share[s] + 0.3 * (f - this.share[s]) : 0; // long frames are smoothed; a single step shows the state it left the machine in
      }
      if (total <= 8 && tm.state >= 0) this.share[tm.state] = 1;
      was.set(used);
    }
    if (tm.halted || tm.offTape || (this.spec.steps === undefined && tm.steps >= RUN_LIMIT)) { this.done = true; if (tm.halted) this.share.fill(0); }
  }

  // ── drawing ──

  private sync(): void {
    const tm = this.tm, t = tm.steps, O = tm.origin, pos = this.positions;
    const span = Math.max(t + 1, this.minSpan), logSpan = Math.log(1 + span), useLog = this.axis === 1;
    // rows: the time each display row shows, and which stored sample that is
    let cur = 0;
    for (let d = 0; d < DR; d++) {
      const time = useLog ? Math.floor(Math.exp((d / DR) * logSpan) - 1 + 1e-9) : Math.floor((d * span) / DR);
      this.tau[d] = time;
      if (time <= t) cur = d;
      if (time > t) { this.rowOf[d] = -1; continue; }
      if (useLog) {
        let j = time < LOG_EVERY ? time : LOG_EVERY + Math.floor(Math.log(time / LOG_EVERY) / Math.log(LOG_RATIO));
        if (j >= this.nLog) j = this.nLog - 1;
        while (j + 1 < this.nLog && this.logAt[j + 1] <= time) j++;
        while (j > 0 && this.logAt[j] > time) j--;
        this.rowOf[d] = j;
      } else this.rowOf[d] = Math.min(this.nLin - 1, Math.floor(time / this.delta));
    }
    for (let d = 0; d < DR; d++) this.bandTop[d] = d > 0 && this.tau[d - 1] === this.tau[d] ? this.bandTop[d - 1] : d;
    for (let d = DR - 1; d >= 0; d--) this.bandBot[d] = d < DR - 1 && this.tau[d + 1] === this.tau[d] ? this.bandBot[d + 1] : d;
    // columns: the cells each display column covers, as a range of bins
    let wLo: number, wHi: number;
    if (this.fixed) { wLo = this.fixLo; wHi = this.fixHi; }
    else {
      const pad = Math.max(1, Math.round((tm.hi - tm.lo) * 0.015));
      wLo = tm.lo - pad; wHi = tm.hi + 1 + pad;
      if (wHi - wLo < 12) { const extra = 12 - (wHi - wLo); wLo -= extra >> 1; wHi = wLo + 12; }
    }
    const cw = (wHi - wLo) / DC, sh = this.shift, cellW = PW / (wHi - wLo);
    for (let c = 0; c < DC; c++) {
      if (cw <= 1) { // a cell is at least one column wide
        const cell = Math.floor(wLo + (c + 0.5) * cw);
        const edge = cw <= 0.25 && Math.floor(wLo + (c + 1.5) * cw) !== cell; // a dark column between wide cells
        const b = ((cell - O) >> sh) + BINS / 2;
        this.colA[c] = edge || b < 0 || b >= BINS ? -1 : b; this.colB[c] = b; this.colCells[c] = 1 << sh;
      } else {
        const a0 = Math.floor(wLo + c * cw), a1 = Math.max(a0, Math.ceil(wLo + (c + 1) * cw) - 1);
        const b0 = Math.max(0, ((a0 - O) >> sh) + BINS / 2), b1 = Math.min(BINS - 1, ((a1 - O) >> sh) + BINS / 2);
        this.colA[c] = b0 > b1 ? -1 : b0; this.colB[c] = b1; this.colCells[c] = (b1 - b0 + 1) << sh;
      }
    }
    for (let c = 0; c < DC; c++) for (let ph = 0; ph < 4; ph++) this.need[ph * DC + c] = (2 * BAYER[ph * 4 + (c & 3)] + 1) * this.colCells[c];
    this.bin(this.live, 0); // the tape as it is now, for the row of the present moment
    const store = useLog ? this.log : this.lin, heads = useLog ? this.logHead : this.linHead;
    const xOf = (head: number) => PX0 + ((head + 0.5 - wLo) / (wHi - wLo)) * PW;
    for (let d = 0; d < DR; d++) {
      const row = this.rowOf[d], k0 = d * DC, y = PY1 - (d + 0.5) * PITCH, thick = this.bandBot[d] - this.bandTop[d] + 1;
      const gap = thick >= 4 && d === this.bandBot[d]; // a dark row between tall rows
      const tr = this.oTrace + d * HP;
      if (row < 0 || gap) {
        for (let c = 0, o = k0 * 3; c < DC; c++, o += 3) { pos[o] = 0; pos[o + 1] = PARK; }
        if (row < 0) { this.park(tr, tr + HP); continue; }
      } else {
        const now = this.tau[d] === this.tau[cur];
        this.drawRow(k0 * 3, y, now ? this.live : store, now ? 0 : row * BINS, (d & 3) * DC);
      }
      // the head at that moment: a dot in the middle of its cell
      const bandH = thick * PITCH, yc = PY1 - ((this.bandTop[d] + this.bandBot[d] + 1) / 2) * PITCH;
      const rx = Math.min(0.03, Math.max(0.0025, 0.3 * cellW)), ry = Math.min(0.03, Math.max(0.0025, 0.3 * bandH));
      const hx = xOf(this.tau[d] === this.tau[cur] ? tm.head : heads[row]);
      // drawn only while neighbouring rows are neighbouring steps, so that the dots join into the head's path
      const jump = Math.max(d < DR - 1 ? this.tau[d + 1] - this.tau[d] : this.tau[d] - this.tau[d - 1], useLog ? (this.tau[d] < LOG_EVERY ? 1 : 5) : this.delta);
      const dots = jump <= 1 ? HP : jump <= 2 ? 2 : jump <= 4 ? 1 : 0;
      for (let q = 0; q < HP; q++) if (q < dots) this.put(tr + q, hx + this.ux[tr + q] * rx, yc + this.uy[tr + q] * ry); else this.put(tr + q, 0, PARK);
    }
    { // the head now
      const bandH = (this.bandBot[cur] - this.bandTop[cur] + 1) * PITCH, yc = PY1 - ((this.bandTop[cur] + this.bandBot[cur] + 1) / 2) * PITCH;
      const rx = Math.min(0.036, Math.max(0.009, 0.42 * cellW)), ry = Math.min(0.036, Math.max(0.009, 0.42 * bandH)), hx = xOf(tm.head);
      for (let q = 0; q < HN; q++) { const k = this.oHead + q; this.put(k, hx + this.ux[k] * rx, yc + this.uy[k] * ry); }
    }
    // lap ticks on the diagram's left edge, and under the bar
    const total = this.spec.steps;
    for (let i = 0; i < MAXT; i++) {
      const k = this.oTick + i * TP, kb = this.oBarTick + i * BTP;
      if (i >= this.nLaps) { this.park(k, k + TP); this.park(kb, kb + BTP); continue; }
      const f = useLog ? Math.log(1 + this.lapAt[i]) / logSpan : (this.lapAt[i] + 0.5) / span, y = PY1 - f * PH;
      for (let q = 0; q < TP; q++) this.put(k + q, PX0 - 0.022 - 0.034 * ((q >> 1) / (TP / 2 - 1)), y + (q & 1 ? 0.003 : -0.003));
      if (total === undefined) { this.park(kb, kb + BTP); continue; }
      for (let q = 0; q < BTP; q++) this.put(kb + q, RX0 + (this.lapAt[i] / total) * BAR_W, BAR_Y - BAR_H / 2 - 0.024 - 0.005 * q);
    }
    // the bar
    if (total !== undefined) {
      const done = t / total;
      for (let q = 0; q < FILL; q++) { const f = (Math.floor(q / 4) + 0.5) / (FILL / 4); if (f <= done) this.put(this.oFill + q, RX0 + f * BAR_W, BAR_Y + ((q % 4) - 1.5) * (BAR_H / 4)); else this.put(this.oFill + q, 0, PARK); }
    }
    this.digits(this.oSteps, STEP_DIGITS, t, RX0 + 0.012, 0.46, 0.064, 0.125, 0.098, 0.03);
    this.digits(this.oOnes, ONES_DIGITS, tm.ones, RX0 + 0.1, 0.13, 0.046, 0.09, 0.072, 0);
    this.glyphs();
    this.closeUp();
  }

  /** one display row: a column is lit when the share of 1s in the cells it covers passes that spot's threshold in
   *  a 4 × 4 ordered-dither pattern, so a block of solid 1s is solid and a sparse stretch is a lighter weave */
  private drawRow(o: number, y: number, src: Uint16Array, at: number, phase: number): void {
    const pos = this.positions, colA = this.colA, colB = this.colB, need = this.need, gx = this.gx;
    for (let c = 0; c < DC; c++, o += 3) {
      const a = colA[c];
      let sum = -1;
      if (a >= 0) { sum = src[at + a]; for (let b = a + 1, e = colB[c]; b <= e; b++) sum += src[at + b]; }
      if (sum * 32 > need[phase + c]) { pos[o] = gx[c]; pos[o + 1] = y; } else { pos[o] = 0; pos[o + 1] = PARK; }
    }
  }

  /** a right-aligned number in seven-segment digits; `group` is the extra gap between groups of three */
  private digits(o: number, slots: number, value: number, x0: number, y0: number, w: number, h: number, pitch: number, group: number): void {
    let v = Math.max(0, Math.floor(value));
    let x = x0 + (slots - 1) * pitch + Math.floor((slots - 1) / 3) * group;
    for (let i = slots - 1, place = 0; i >= 0; i--, place++) {
      const blank = place > 0 && v === 0, mask = blank ? 0 : SEGMENTS[v % 10];
      v = Math.floor(v / 10);
      for (let s = 0; s < 7; s++) {
        const k = o + (i * 7 + s) * SP, e = SEG_ENDS[s];
        if (!((mask >> s) & 1)) { this.park(k, k + SP); continue; }
        const horizontal = e[1] === e[3];
        for (let q = 0; q < SP; q++) {
          const f = 0.14 + 0.72 * ((q >> 1) / (SP / 2 - 1)), lane = q & 1 ? 0.003 : -0.003;
          this.put(k + q, x + (e[0] + (e[2] - e[0]) * f) * w + (horizontal ? 0 : lane), y0 + (e[1] + (e[3] - e[1]) * f) * h + (horizontal ? lane : 0));
        }
      }
      x -= pitch + (place % 3 === 2 ? group : 0);
    }
  }

  /** the states as letters, each as bright as the share of recent steps spent in it, and the stop square */
  private glyphs(): void {
    const tm = this.tm;
    let k = this.oGlyph;
    for (let g = 0; g < GLYPHS.length; g++) {
      const shown = g < tm.states || g === 6, slot = g === 6 ? tm.states : g, level = g === 6 ? (tm.halted ? 1 : 0) : this.share[g];
      const x0 = RX0 + 0.012 + slot * GLY_STEP + (g === 6 ? 0.02 : 0);
      for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) {
        if (GLYPHS[g][r][c] !== '#') continue;
        const x = x0 + c * GP, y = GLY_Y + (3 - r) * GP;
        if (shown) this.put(k, x, y); else this.put(k, 0, PARK);
        k++;
        for (let q = 0; q < BP; q++, k++) if (shown && (q + 0.5) / BP <= level + 0.08) this.put(k, x + this.ux[k] * 0.004, y + this.uy[k] * 0.004); else this.put(k, 0, PARK);
      }
    }
  }

  /** the real tape round the head, one row per step: the bottom row is now, each row above is one step earlier */
  private closeUp(): void {
    const tm = this.tm, half = (WD - 1) / 2, win = this.win;
    if (tm.head > this.centre + half - 6) this.centre = tm.head - (half - 6);
    if (tm.head < this.centre - half + 6) this.centre = tm.head + (half - 6);
    const left = this.centre - half;
    for (let c = 0; c < WD; c++) { const i = left + c; win[c] = i >= 0 && i < tm.tape.length ? tm.tape[i] : 0; }
    let head = tm.head;
    for (let r = 0; r < RD; r++) { // r = 0 is now; r steps back is `r` records undone
      const y = DY0 + (r + 0.5) * DP, row = RD - 1 - r, known = r <= this.nRec;
      for (let c = 0; c < WD; c++) {
        const k = this.oLit + (row * WD + c) * LP, x = RX0 + (c + 0.5) * DP;
        if (known && win[c]) for (let q = 0; q < LP; q++) this.put(k + q, x + ((q % 3) - 1) * 0.0068, y + (Math.floor(q / 3) - 1) * 0.0068);
        else for (let q = 0; q < LP; q++) this.put(k + q, 0, PARK);
      }
      const kh = this.oDHead + row * HD, hc = head - left;
      if (known && hc >= 0 && hc < WD) for (let q = 0; q < HD; q++) { const a = (q / HD) * 6.2831853; this.put(kh + q, RX0 + (hc + 0.5) * DP + 0.0125 * Math.cos(a), y + 0.0125 * Math.sin(a)); }
      else this.park(kh, kh + HD);
      if (r < this.nRec) { // undo one step: the head was on the cell it wrote, which held the old symbol
        const at = (this.recAt - 1 - r + 2 * RD) % RD, cell = this.recCell[at], c = cell - left;
        if (c >= 0 && c < WD) win[c] = this.recOld[at];
        head = cell;
      }
    }
  }

  step(_dt: number, p: ResolvedParams): void {
    this.readParams(p);
    this.advance();
    this.sync();
  }

  readPositions(): Float32Array { return this.positions; }
  readColors(): Float32Array { return this.colors; }
  /** machine index, steps, head, state, 1s, leftmost and rightmost cell visited, the fraction of a step owed, then the tape, 32 cells to a number */
  readState(): Float64Array {
    const tm = this.tm, out = new Float64Array(8 + TAPE / 32);
    out[0] = this.index; out[1] = tm.steps; out[2] = tm.head; out[3] = tm.state; out[4] = tm.ones; out[5] = tm.lo; out[6] = tm.hi; out[7] = this.acc;
    for (let c = tm.lo; c <= tm.hi; c++) if (tm.tape[c]) out[8 + (c >> 5)] += 2 ** (c & 31);
    return out;
  }
  /** Restores the machine exactly. The picture's history before that moment is not stored, so it is left dark. */
  loadState(s: Float64Array): void {
    if (s.length !== 8 + TAPE / 32 || Math.round(s[0]) !== this.index) return;
    const tm = this.tm;
    this.restart();
    for (let c = 0; c < TAPE; c++) tm.tape[c] = Math.floor(s[8 + (c >> 5)] / 2 ** (c & 31)) % 2;
    tm.steps = Math.max(0, Math.round(s[1])); tm.head = Math.min(TAPE - 2, Math.max(1, Math.round(s[2]))); tm.state = Math.min(tm.states - 1, Math.max(-1, Math.round(s[3])));
    tm.ones = Math.round(s[4]); tm.lo = Math.round(s[5]); tm.hi = Math.round(s[6]);
    this.nLaps = 0; this.lin.fill(0); this.log.fill(0); this.shift = 0; this.nLin = 0; this.nLog = 0; this.delta = 1;
    while (Math.floor(tm.steps / this.delta) + 1 > LIN_ROWS / 2) this.delta *= 2; // blank rows for the time before, then the tape as it is
    this.nLin = Math.floor(tm.steps / this.delta);
    for (let j = 0; j < LOG_ROWS && this.logTime(j) < tm.steps; j++) { this.logAt[j] = this.logTime(j); this.logHead[j] = tm.head; this.nLog = j + 1; }
    for (let j = 0; j < this.nLin; j++) this.linHead[j] = tm.head;
    this.bin(this.lin, this.nLin * BINS); this.linHead[this.nLin] = tm.head; this.nLin++; this.nextLin = this.nLin * this.delta;
    if (this.nLog < LOG_ROWS) { this.bin(this.log, this.nLog * BINS); this.logHead[this.nLog] = tm.head; this.logAt[this.nLog] = tm.steps; this.nLog++; this.nextLog = Math.max(tm.steps + 1, this.logTime(this.nLog)); }
    this.centre = tm.head; this.usedBefore.set(tm.used); this.acc = Math.min(1, Math.max(0, s[7]));
    this.done = tm.halted;
    this.sync();
  }
  getHierarchy(): NodeSpec[] {
    const tm = this.tm, spec = this.spec;
    let label = `${spec.name} · step ${commas(tm.steps)}`;
    if (spec.steps !== undefined) label += ` of ${commas(spec.steps)}`;
    label += ` · ${commas(tm.ones)} ones`;
    if (tm.halted) label += ' · halted';
    else if (spec.laps === 1 && this.lapValue >= 0) label += ` · lap ${this.nLaps}, block ${commas(this.lapValue)}`;
    else if (spec.laps === 2 && this.lapValue >= 0) label += ` · A(${this.lapValue}, ${commas(this.lapSecond)}) · not known to halt`;
    else if (spec.steps === undefined) label += ' · never halts';
    return [{ id: 'root', parentId: null, label, stateOffset: 0, stateLength: 8 + TAPE / 32 }];
  }
  renderHint(): RenderHint { return { geometry: 'points', pointSize: 0.0085 }; }
  dispose(): void { /* buffers GC with the instance */ }
}

export const busyBeaverFactory: ArchetypeFactory = {
  id: 'busyBeaver',
  label: 'Busy Beaver (Turing Machines)',
  category: 'Computation',
  kind: 'flow',
  params: [
    { key: 'machine', label: 'machine', min: 0, max: 5, step: 1, default: 3, rebuild: true, options: { '2 states (6 steps)': 0, '3 states (21 steps)': 1, '4 states (107 steps)': 2, '5 states (47,176,870 steps)': 3, 'a counter (never halts)': 4, 'Antihydra, 6 states (nobody knows)': 5 } },
    { key: 'speed', label: 'speed', min: 0.25, max: 4, step: 0.25, default: 1 },
    { key: 'axis', label: 'time axis', min: 0, max: 1, step: 1, default: 0, options: { 'even steps': 0, 'logarithmic': 1 } },
  ],
  defaultParticleCount: COUNT,
  particleCountOptions: [COUNT],
  defaultDt: 0.016,
  defaultTrail: 0,
  bloom: 0.45,
  create: (config) => new BusyBeaverArchetype(config),
};
