import { describe, expect, it } from 'vitest';
import {
  MACHINES, TuringMachine, parseMachine, champion5Block, champion5Next, champion5LapSteps, antihydraPair, antihydraNext, busyBeaverFactory,
} from '../src/archetypes/busyBeaver';
import type { ArchetypeFactory } from '../src/core/archetype';

// Busy Beaver: every number the Learn notes quote is pinned here by running the machines.

const make = (f: ArchetypeFactory, params: Record<string, number>, n = f.defaultParticleCount, seed = 1) => {
  const p: Record<string, number> = { dt: 0.016 };
  for (const s of f.params) p[s.key] = s.default;
  return f.create({ particleCount: n, seed, params: { ...p, ...params, dt: 0.016 } });
};
const finite = (a: Float32Array) => a.every((x) => Number.isFinite(x));
const popcount = (n: number) => { let c = 0; for (; n > 0; n = Math.floor(n / 2)) c += n % 2; return c; };
const ones = (n: number) => new Array<number>(n).fill(1);

describe('the machines', () => {
  it('reads the standard text form', () => {
    const t = parseMachine('1RB1LB_1LA1RZ');
    expect(Array.from(t)).toEqual([1, 1, 1, 1, -1, 1, 1, -1, 0, 1, 1, -1]); // write, move, next for A0, A1, B0, B1
    expect(Array.from(parseMachine('---0RA')).slice(0, 3)).toEqual([1, 1, -1]); // an undefined instruction halts
    expect(() => parseMachine('1RB1LB_1LA1R')).toThrow();
    expect(() => parseMachine('1RC1LB_1LA1RZ')).toThrow(); // no state C in a 2-state machine
    expect(() => parseMachine('2RB1LB_1LA1RZ')).toThrow();
  });
  it('the champions halt after 6, 21, 107 and 47,176,870 steps, leaving 4, 5, 13 and 4098 ones', () => {
    const got = MACHINES.slice(0, 4).map((m) => { const tm = new TuringMachine(m.code); tm.run(1e9); return [tm.states, tm.steps, tm.ones, tm.halted]; });
    expect(got).toEqual([[2, 6, 4, true], [3, 21, 5, true], [4, 107, 13, true], [5, 47_176_870, 4098, true]]);
    for (const m of MACHINES.slice(0, 4)) { const tm = new TuringMachine(m.code); tm.run(1e9); expect([tm.steps, tm.ones]).toEqual([m.steps, m.ones]); }
  });
  it('every step is counted once, and the count of ones is the tape’s', () => {
    for (const m of MACHINES) {
      const tm = new TuringMachine(m.code); tm.run(5000);
      let used = 0; for (const u of tm.used) used += u;
      let onTape = 0; for (const c of tm.tape) onTape += c;
      expect(used).toBe(tm.steps);
      expect(onTape).toBe(tm.ones);
    }
  });
  it('the 5-state champion uses 12,289 cells of tape, and ran in pieces is the same run', () => {
    const whole = new TuringMachine(MACHINES[3].code); whole.run(1e9);
    expect(whole.hi - whole.lo + 1).toBe(12_289);
    expect([whole.lo - whole.origin, whole.hi - whole.origin]).toEqual([-12_243, 45]);
    const pieces = new TuringMachine(MACHINES[3].code);
    for (let k = 1; !pieces.halted; k++) pieces.run(1 + ((k * 7919) % 100_000), k % 2 === 0);
    expect([pieces.steps, pieces.ones, pieces.head, pieces.lo, pieces.hi]).toEqual([whole.steps, whole.ones, whole.head, whole.lo, whole.hi]);
    expect(Array.from(pieces.tape.subarray(pieces.lo, pieces.hi + 1))).toEqual(Array.from(whole.tape.subarray(whole.lo, whole.hi + 1)));
  });
  it('a different 3-state machine leaves six ones, in 14 steps', () => {
    const tm = new TuringMachine('1RB1RZ_0RC1RB_1LC1LA'); tm.run(1000);
    expect([tm.steps, tm.ones, tm.halted]).toEqual([14, 6, true]);
  });
});

describe('what the 5-state champion is doing', () => {
  const landmarks = () => { // every time the head stands on the edge of its territory in state A on a blank beside one solid block
    const tm = new TuringMachine(MACHINES[3].code), xs: number[] = [], at: number[] = [];
    let last = -1;
    for (;;) {
      const x = champion5Block(tm);
      if (x >= 0 && tm.steps !== last) { xs.push(x); at.push(tm.steps); last = tm.steps; }
      if (tm.halted) break;
      tm.run(1e9, true);
    }
    return { xs, at, tm };
  };
  it('the block goes 0, 6, 16, 34, … 12284 and then the machine halts', () => {
    const { xs, at, tm } = landmarks();
    expect(xs).toEqual([0, 6, 16, 34, 64, 114, 196, 334, 564, 946, 1584, 2646, 4416, 7366, 12284]);
    expect(at).toEqual([0, 15, 88, 365, 1272, 4029, 11986, 34763, 99170, 279477, 783504, 2187471, 6093864, 16955767, 47152294]);
    expect(tm.steps).toBe(47_176_870);
    // the closed form reproduces the trace: each block from the one before, and each lap's length
    for (let i = 0; i + 1 < xs.length; i++) { expect(champion5Next(xs[i])).toBe(xs[i + 1]); expect(champion5LapSteps(xs[i])).toBe(at[i + 1] - at[i]); }
    expect(champion5Next(12284)).toBe(-1);
    expect(12284 % 3).toBe(2);
    expect(champion5LapSteps(12284)).toBe(tm.steps - at[14]);
    expect(tm.steps - at[14]).toBe(24_576);
    expect(at[14] - at[13]).toBe(30_196_527); // the last full lap
    expect((at[14] - at[13]) / tm.steps).toBeCloseTo(0.64, 2);
    expect(at[13] / tm.steps).toBeCloseTo(0.359, 3); // everything before it: 36% of the run
  }, 30_000);
  it('edge stops miss no landmark (checked at every step of the first 30,000)', () => {
    const tm = new TuringMachine(MACHINES[3].code), at: number[] = [];
    for (let i = 0; i <= 30_000; i++) { if (champion5Block(tm) >= 0) at.push(tm.steps); tm.run(1); }
    expect(at).toEqual([0, 15, 88, 365, 1272, 4029, 11986]);
  });
  it('the map holds from any block, not only those the blank tape reaches: x = 0 … 120', () => {
    for (let x = 0; x <= 120; x++) {
      const tm = new TuringMachine(MACHINES[3].code);
      tm.load(ones(x), 1, 0, 0);
      expect(champion5Block(tm)).toBe(x);
      let next = -1;
      while (!tm.halted) { tm.run(1e7, true); next = champion5Block(tm); if (next >= 0) break; }
      expect(next).toBe(champion5Next(x));
      expect(tm.steps).toBe(champion5LapSteps(x));
      expect(tm.halted).toBe(x % 3 === 2);
      if (x % 3 === 0) expect(next).toBe((5 * x) / 3 + 6);
      if (x % 3 === 1) expect(next).toBe((5 * x + 22) / 3);
      if (x % 3 === 2) expect(tm.ones).toBe((x + 10) / 3); // what the halt leaves behind
    }
  });
  it('a lap: out and back in 2x + 7 steps leaves one cell in three lit, then the block regrows from the left five cells at a time', () => {
    for (const x of [6, 16, 34, 64, 114, 564, 7366]) {
      const tm = new TuringMachine(MACHINES[3].code);
      tm.load(ones(x), 1, 0, 0);
      tm.run(2 * x + 7);
      expect(tm.head).toBe(tm.lo); // back at the left-hand edge
      const k = Math.floor(x / 3), r = x % 3, groups = k + r; // what is left: 1 0 0, 1 0 0, … and a closing 1 1
      expect(tm.ones).toBe(groups + 2);
      let first = tm.head; while (tm.tape[first] === 0) first++;
      for (let g = 0; g < groups; g++) expect([tm.tape[first + 3 * g], tm.tape[first + 1 + 3 * g], tm.tape[first + 2 + 3 * g]]).toEqual([1, 0, 0]);
      expect([tm.tape[first + 3 * groups], tm.tape[first + 1 + 3 * groups]]).toEqual([1, 1]);
      // from here on, each time the head is back in state A on a blank at the left-hand edge the solid block beside it is 5 longer
      const blocks: number[] = [];
      while (champion5Block(tm) < 0 && !tm.halted) {
        tm.run(1e9, true);
        if (tm.head === tm.lo && tm.state === 0 && tm.tape[tm.head] === 0) { let b = 0; while (tm.tape[tm.head + 1 + b] === 1) b++; blocks.push(b); }
      }
      expect(blocks[0]).toBe(r === 1 ? 3 : 5);
      for (let i = 1; i < blocks.length - 1; i++) expect(blocks[i] - blocks[i - 1]).toBe(5);
      expect(blocks[blocks.length - 1]).toBe(champion5Next(x)); // the last step of growth closes the lap (by 5 or 6)
      expect(blocks.length).toBe(k + 1 + r);
    }
  });
  it('each lap is about 25/9 as long and its block 5/3 as wide as the one before', () => {
    expect(champion5LapSteps(7366) / champion5LapSteps(4416)).toBeCloseTo(25 / 9, 2);
    expect(champion5Next(7366) / 7366).toBeCloseTo(5 / 3, 2);
  });
  it('the closed form alone gives 47,176,870 steps and 4098 ones', () => {
    let x = 0, steps = 0, laps = 0;
    for (;;) { steps += champion5LapSteps(x); laps++; const y = champion5Next(x); if (y < 0) break; x = y; }
    expect([laps, x, steps, (x + 10) / 3]).toEqual([15, 12284, 47_176_870, 4098]);
  });
});

describe('the counter', () => {
  it('can never reach its halt: nothing leads back to state A', () => {
    const t = parseMachine(MACHINES[4].code);
    const targets = [0, 1, 2, 3, 4, 5].map((k) => t[k * 3 + 2]);
    expect(targets).toEqual([1, -1, 2, 1, 2, 1]); // A0→B, A1→halt, B0→C, B1→B, C0→C, C1→B
    const tm = new TuringMachine(MACHINES[4].code); tm.run(16_000_000);
    expect(tm.halted).toBe(false);
    expect(tm.used[1]).toBe(0); // the halting instruction has never run
    expect(tm.used[0]).toBe(1); // state A ran once
    expect(tm.hi - tm.lo + 1).toBe(23); // 16 million steps, 23 cells
  });
  it('counts in binary: the k-th count is reached at step 4k − 2·(ones in k) + 1', () => {
    const tm = new TuringMachine(MACHINES[4].code);
    let k = 0;
    for (let i = 0; i < 200_000; i++) {
      tm.run(1);
      if (tm.state === 1 && tm.position === -1) { // about to add one, standing on the lowest digit
        let value = 0; for (let b = 0; b < 30; b++) value += tm.tape[tm.origin - 1 - b] * 2 ** b;
        expect(value).toBe(k);
        expect(tm.steps).toBe(4 * k - 2 * popcount(k) + 1);
        expect(tm.tape[tm.origin]).toBe(1); // the wall
        k++;
      }
    }
    expect(k).toBe(50_004); // 200,000 steps count to fifty thousand
  });
});

describe('Antihydra', () => {
  const out = [0, 0];
  it('follows the BusyBeaverWiki rules for every lap in 16 million steps, without halting', () => {
    const tm = new TuringMachine(MACHINES[5].code), seen: number[][] = [];
    let last = -1;
    while (tm.steps < 16_000_000 && !tm.halted) {
      tm.run(16_000_000 - tm.steps, true);
      if (tm.steps !== last && antihydraPair(tm, out)) { seen.push([out[0], out[1], tm.steps]); last = tm.steps; }
    }
    expect(tm.halted).toBe(false);
    expect(tm.offTape).toBe(false);
    expect(seen.length).toBe(16);
    expect(seen.slice(0, 7)).toEqual([[0, 4, 11], [2, 8, 58], [4, 14, 169], [6, 23, 419], [5, 36, 919], [7, 56, 2128], [9, 86, 4841]]);
    for (let i = 0; i + 1 < seen.length; i++) {
      const [a, b, steps] = antihydraNext(seen[i][0], seen[i][1]);
      expect([a, b, seen[i][2] + steps]).toEqual(seen[i + 1]);
    }
    expect(seen[15]).toEqual([12, 3440, 7_114_504]);
  });
  it('edge stops miss no landmark (checked at every step of the first 30,000)', () => {
    const tm = new TuringMachine(MACHINES[5].code), at: number[] = [];
    for (let i = 0; i <= 30_000; i++) { if (antihydraPair(tm, out)) at.push(tm.steps); tm.run(1); }
    expect(at).toEqual([11, 58, 169, 419, 919, 2128, 4841, 10933, 24393]);
  });
  it('the rules hold from other starts, and A(0, odd) halts', () => {
    for (let a = 0; a <= 5; a++) for (let b = 2; b <= 30; b++) {
      const tm = new TuringMachine(MACHINES[5].code);
      tm.load([...ones(a), 0, ...ones(b)], -(a + 1 + b), 0, 4);
      expect(antihydraPair(tm, out)).toBe(true);
      let found = false;
      while (!tm.halted && !found) { tm.run(1e6, true); found = antihydraPair(tm, out); }
      const [na, nb, steps] = antihydraNext(a, b);
      expect(tm.steps).toBe(steps);
      expect(tm.halted).toBe(a === 0 && b % 2 === 1);
      if (found) expect([out[0], out[1]]).toEqual([na, nb]); else expect(na).toBe(-1);
    }
  });
  it('is the same thing as n → ⌊3n/2⌋ + 2 from 4, the left block gaining 2 on an even n and losing 1 on an odd one', () => {
    let n = 4, a = 0, b = 4;
    for (let i = 0; i < 40; i++) {
      expect(b).toBe(n);
      const [na, nb] = antihydraNext(a, b);
      expect(na).toBe(n % 2 === 0 ? a + 2 : a - 1);
      n = Math.floor((3 * n) / 2) + 2; a = na; b = nb;
      expect(a).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('the picture', () => {
  type Inside = { tm: TuringMachine; nLaps: number; done: boolean };
  const inside = (a: unknown) => a as Inside;
  it('builds and steps every machine on both time axes', () => {
    for (let machine = 0; machine < MACHINES.length; machine++) for (const axis of [0, 1]) {
      const a = make(busyBeaverFactory, { machine, axis });
      expect(a.particleCount).toBe(busyBeaverFactory.defaultParticleCount);
      expect(a.readPositions().length).toBe(a.particleCount * 3);
      for (let i = 0; i < 300; i++) a.step(0.016, { dt: 0.016, machine, axis, speed: 4 });
      expect(finite(a.readPositions())).toBe(true);
      expect(a.getHierarchy()[0].label).toContain(MACHINES[machine].name);
    }
  });
  it('the time axis can be switched while it runs', () => {
    const a = make(busyBeaverFactory, {});
    const lit = () => { const pos = a.readPositions(); let n = 0; for (let k = 0; k < 336 * 280; k++) if (pos[k * 3 + 1] > -2) n++; return n; };
    for (const axis of [0, 1, 0, 1]) {
      for (let i = 0; i < 350; i++) a.step(0.016, { dt: 0.016, machine: 3, axis, speed: 1 });
      expect(finite(a.readPositions())).toBe(true);
      expect(lit()).toBeGreaterThan(5000);
    }
  });
  it('a short run plays every step, holds on the halt and starts again', () => {
    const a = make(busyBeaverFactory, { machine: 2 }), p = { dt: 0.016, machine: 2, axis: 0, speed: 1 };
    let frames = 0; while (!inside(a).tm.halted && frames < 5000) { a.step(0.016, p); frames++; }
    expect(inside(a).tm.steps).toBe(107);
    expect(frames).toBeGreaterThan(600); expect(frames).toBeLessThan(1000); // about 15 seconds
    expect(a.getHierarchy()[0].label).toBe('4-state champion · step 107 of 107 · 13 ones · halted');
    for (let i = 0; i < 200; i++) a.step(0.016, p);
    expect(inside(a).tm.halted).toBe(true); // still holding
    for (let i = 0; i < 100; i++) a.step(0.016, p);
    expect(inside(a).tm.steps).toBeLessThan(20); // started again
  });
  it('the 5-state run takes 30 to 60 seconds of frames, marks its 15 landmarks and halts on 47,176,870', () => {
    const a = make(busyBeaverFactory, {}), p = { dt: 0.016, machine: 3, axis: 0, speed: 1 };
    let frames = 0, worst = 0;
    while (!inside(a).tm.halted && frames < 10_000) { const before = inside(a).tm.steps; a.step(0.016, p); worst = Math.max(worst, inside(a).tm.steps - before); frames++; }
    expect(inside(a).tm.steps).toBe(47_176_870);
    expect(inside(a).tm.ones).toBe(4098);
    expect(inside(a).nLaps).toBe(15);
    expect(frames).toBeGreaterThan(1800); expect(frames).toBeLessThan(3600);
    expect(worst).toBeLessThanOrEqual(40_000); // never more than this many machine steps in a frame
    expect(a.getHierarchy()[0].label).toBe('5-state champion · step 47,176,870 of 47,176,870 · 4,098 ones · halted');
    expect(finite(a.readPositions())).toBe(true);
  }, 60_000);
  it('a machine with no halt stops at 16 million steps and starts again', () => {
    const a = make(busyBeaverFactory, { machine: 5 }), p = { dt: 0.016, machine: 5, axis: 1, speed: 4 };
    let frames = 0; while (!inside(a).done && frames < 5000) { a.step(0.016, p); frames++; }
    expect(inside(a).tm.steps).toBe(16_000_000);
    expect(inside(a).nLaps).toBe(16);
    expect(a.getHierarchy()[0].label).toContain('not known to halt');
  }, 60_000);
  it('is the same run for the same seed, and a saved state carries on where it left off', () => {
    const p = { dt: 0.016, machine: 3, axis: 0, speed: 2 };
    const a = make(busyBeaverFactory, {}), b = make(busyBeaverFactory, {});
    for (let i = 0; i < 500; i++) { a.step(0.016, p); b.step(0.016, p); }
    expect(Array.from(a.readPositions())).toEqual(Array.from(b.readPositions()));
    const c = make(busyBeaverFactory, {});
    c.loadState(new Float64Array(7)); // wrong size: ignored
    expect(inside(c).tm.steps).toBe(0);
    c.loadState(a.readState());
    expect(Array.from(c.readState())).toEqual(Array.from(a.readState()));
    for (let i = 0; i < 100; i++) { a.step(0.016, p); c.step(0.016, p); }
    expect(inside(c).tm.steps).toBe(inside(a).tm.steps);
    expect(Array.from(c.readState())).toEqual(Array.from(a.readState()));
    expect(finite(c.readPositions())).toBe(true);
  });
});
