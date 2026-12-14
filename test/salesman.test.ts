import { describe, expect, it } from 'vitest';
import {
  TspSearch, randomCities, heldKarp, bruteForce, heldKarpSteps, tourCount, tourLength, isTour, crossings, neighbourLists,
  salesmanFactory, BHH, BUILD, ANNEAL, SWEEP, T_FLOOR, EXACT_MAX,
} from '../src/archetypes/salesman';
import { mulberry32 } from '../src/state/rng';
import type { Archetype, ArchetypeFactory } from '../src/core/archetype';

// Travelling Salesman: each test pins something its Learn notes quote.

const make = (f: ArchetypeFactory, params: Record<string, number>, seed = 1, n = f.defaultParticleCount) => {
  const p: Record<string, number> = { dt: 0.016 };
  for (const s of f.params) p[s.key] = s.default;
  return f.create({ particleCount: n, seed, params: { ...p, ...params, dt: 0.016 } });
};
const params = (over: Record<string, number> = {}) => {
  const p: Record<string, number> = { dt: 0.016 };
  for (const s of salesmanFactory.params) p[s.key] = s.default;
  return { ...p, ...over, dt: 0.016 };
};
type Inner = Archetype & { search: TspSearch; run: number; reference: number; optimum: Int32Array | null };
const cities = (n: number, s: number) => randomCities(n, mulberry32(1000 + s));
const solve = (n: number, s: number, method: number, t0 = 1, cooling = 0.01) => {
  const { x, y } = cities(n, s);
  return new TspSearch(x, y, method, mulberry32(5000 + s), t0, cooling);
};
const law = (n: number) => BHH * Math.sqrt(n);
/** the largest gain any single 2-opt move could still make */
const best2opt = (t: TspSearch) => {
  const n = t.n, o = t.order;
  let g = 0;
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (i === 0 && j === n - 1) continue;
    const a = o[i], b = o[i + 1], c = o[j], d = o[(j + 1) % n];
    g = Math.max(g, t.dist(a, b) + t.dist(c, d) - t.dist(a, c) - t.dist(b, d));
  }
  return g;
};

describe('Travelling salesman: the exact answer', () => {
  it('Held–Karp equals brute force for 8 and 9 cities', () => {
    for (const [n, seeds] of [[8, 6], [9, 3]] as const) {
      for (let s = 0; s < seeds; s++) {
        const { x, y } = cities(n, s), hk = heldKarp(x, y), bf = bruteForce(x, y);
        expect(hk.length).toBeCloseTo(bf.length, 12);
        expect(isTour(hk.tour, n)).toBe(true);
        expect(tourLength(x, y, hk.tour)).toBeCloseTo(hk.length, 12);
        expect(hk.steps).toBe(heldKarpSteps(n));
        expect(bf.tried).toBe(2 * tourCount(n)); // every tour, in both directions
      }
    }
  });
  it('the counts the notes quote: (N−1)!/2 tours, (N−1)(N−2)·2^(N−3) Held–Karp steps', () => {
    expect(tourCount(8)).toBe(2520);
    expect(tourCount(10)).toBe(181_440);
    expect(tourCount(12)).toBe(19_958_400);
    expect(tourCount(20) / 6.082e16).toBeCloseTo(1, 3);
    expect(tourCount(30) / 4.42e30).toBeCloseTo(1, 2);
    expect(heldKarpSteps(8)).toBe(1344);
    expect(heldKarpSteps(12)).toBe(56_320);
    expect(heldKarpSteps(20)).toBe(44_826_624);
    expect(heldKarpSteps(30) / 1.09e11).toBeCloseTo(1, 2);
    expect(heldKarpSteps(50) / 3.31e17).toBeCloseTo(1, 2);
    expect(Math.round(tourCount(12) / heldKarpSteps(12))).toBe(354);
    expect(tourCount(30) / heldKarpSteps(30) / 4.06e19).toBeCloseTo(1, 2);
    for (const n of [20, 40, 80]) expect(heldKarpSteps(n) / (n * n * 2 ** n)).toBeCloseTo(((1 - 1 / n) * (1 - 2 / n)) / 8, 12); // → n²·2ⁿ/8
    expect(2 ** 29 * 29).toBe(15_569_256_448); // the table Held–Karp would need at N = 30
    expect(EXACT_MAX).toBe(12);
  });
  it('in a small square the optimum is well above the large-N law: 1.29, 1.27, 1.25 × at N = 8, 10, 12', () => {
    const mean = (n: number) => { let a = 0; for (let s = 0; s < 300; s++) { const { x, y } = cities(n, s); a += heldKarp(x, y).length / law(n); } return a / 300; };
    expect(mean(8)).toBeCloseTo(1.293, 2);
    expect(mean(10)).toBeCloseTo(1.268, 2);
    expect(mean(12)).toBeCloseTo(1.246, 2);
  }, 60_000);
});

describe('Travelling salesman: the searches', () => {
  it('neighbour lists are the true nearest neighbours, nearest first', () => {
    for (const n of [8, 12, 300]) {
      const { x, y } = cities(n, 2), nb = neighbourLists(x, y, 10);
      expect(nb.K).toBe(Math.min(10, n - 1));
      for (let i = 0; i < n; i++) {
        const d: number[] = [];
        for (let j = 0; j < n; j++) if (j !== i) d.push(Math.hypot(x[i] - x[j], y[i] - y[j]));
        d.sort((a, b) => a - b);
        for (let k = 0; k < nb.K; k++) expect(nb.dist[i * nb.K + k]).toBeCloseTo(d[k], 12);
      }
    }
  });
  it('after every move the tour is a permutation and the running length matches a recount', () => {
    for (const method of [0, 1, 2]) {
      const t = solve(60, 3, method, 1, 0.1);
      let calls = 0, last = Infinity, rises = 0;
      while (!t.done) {
        const phase = t.phase;
        t.advance(1, 1e9); // one unit of work: at most one move
        calls++;
        expect(isTour(t.order, 60)).toBe(true);
        if (t.built === 60) {
          expect(Math.abs(t.length - t.recount())).toBeLessThan(1e-9);
          if (phase !== BUILD && phase !== ANNEAL && t.phase !== ANNEAL) { if (t.length > last + 1e-12) rises++; last = t.length; } // descent never lengthens it
        } else {
          let open = 0; for (let i = 1; i < t.built; i++) open += t.dist(t.order[i - 1], t.order[i]);
          expect(Math.abs(t.length - open)).toBeLessThan(1e-9);
        }
      }
      expect(rises).toBe(0);
      expect(calls).toBeGreaterThan(100);
      expect(t.moves).toBeGreaterThan(5);
    }
  }, 60_000);
  it('2-opt never lengthens the tour and every method ends with no crossing edges and no 2-opt move left', () => {
    for (const method of [0, 1, 2]) {
      for (const n of [12, 300]) {
        const t = solve(n, 1, method, 1, 0.03);
        let last = Infinity, rises = 0;
        while (!t.done) {
          const before = t.phase;
          t.advance(1e9, 1);
          if (before !== BUILD && before !== ANNEAL) { if (t.length > last + 1e-12) rises++; last = t.length; }
        }
        expect(rises).toBe(0);
        expect(crossings(t.x, t.y, t.order)).toBe(0);
        expect(best2opt(t)).toBeLessThan(1e-11);
        expect(Math.abs(t.length - t.recount())).toBeLessThan(1e-8);
      }
    }
    const tangled = solve(300, 1, 0);
    expect(crossings(tangled.x, tangled.y, tangled.order)).toBeGreaterThan(5000); // a random tour, before
  }, 60_000);
  it('with 12 cities the searches often hit the optimum and sometimes miss: 61%, 92%, 93% of 300 sets', () => {
    const rate = (n: number, method: number) => {
      let hit = 0;
      for (let s = 0; s < 300; s++) {
        const t = solve(n, s, method).finish(), opt = heldKarp(t.x, t.y).length;
        expect(t.length).toBeGreaterThan(opt - 1e-9);
        if (t.length < opt + 1e-9) hit++;
      }
      return hit / 300;
    };
    expect(rate(8, 0)).toBeCloseTo(0.853, 2);
    expect(rate(10, 0)).toBeCloseTo(0.737, 2);
    expect(rate(12, 0)).toBeCloseTo(0.607, 2);
    expect(rate(8, 1)).toBeCloseTo(0.99, 2);
    expect(rate(12, 1)).toBeCloseTo(0.917, 2);
    expect(rate(12, 2)).toBeCloseTo(0.93, 2);
  }, 120_000);
  it('at N = 1000: random start 23 × the law; 2-opt 1.16, nearest neighbour + 2-opt + Or-opt 1.075, annealing 1.047', () => {
    const n = 1000, out = [0, 1, 2].map(() => ({ start: 0, end: 0, lo: 9, hi: 0, moves: 0, work: 0 }));
    for (let s = 0; s < 4; s++) {
      for (const method of [0, 1, 2]) {
        const t = solve(n, s, method), o = out[method];
        while (t.phase === BUILD) t.advance(1e9, 1e9);
        o.start += t.length / law(n) / 4;
        t.finish();
        const r = t.length / law(n);
        o.end += r / 4; o.lo = Math.min(o.lo, r); o.hi = Math.max(o.hi, r); o.moves += t.moves / 4; o.work += t.work / 4;
        expect(isTour(t.order, n)).toBe(true);
        expect(crossings(t.x, t.y, t.order)).toBe(0);
      }
    }
    expect(out[0].start).toBeCloseTo(23.18, 1);
    expect(out[1].start).toBeCloseTo(1.303, 2); // the nearest-neighbour tour
    expect(out[0].end).toBeCloseTo(1.159, 2);
    expect(out[1].end).toBeCloseTo(1.075, 2);
    expect(Math.round(out[1].moves)).toBe(345);
    expect(out[1].work).toBeLessThan(1e6); // under a thousand candidate moves looked at per city
    // the best method: the band the notes quote is 1.03 to 1.07, mean about 1.047
    expect(out[2].lo).toBeGreaterThan(1.03);
    expect(out[2].hi).toBeLessThan(1.07);
    expect(out[2].end).toBeGreaterThan(1.04);
    expect(out[2].end).toBeLessThan(1.055);
    expect(out[2].end).toBeLessThan(out[1].end);
  }, 120_000);
  it('at N = 200 (20 sets) the three methods end at 1.18, 1.10 and 1.07 × the law', () => {
    const end = [0, 0, 0];
    for (let s = 0; s < 20; s++) for (const method of [0, 1, 2]) end[method] += solve(200, s, method).finish().length / law(200) / 20;
    expect(end[0]).toBeCloseTo(1.18, 2);
    expect(end[1]).toBeCloseTo(1.098, 2);
    expect(end[2]).toBeCloseTo(1.074, 2);
    expect(solve(200, 0, 1).K).toBe(10); // neighbour lists of 10
  }, 120_000);
  it('annealing: starting cold is just 2-opt, and cooling slowly helps a little', () => {
    const mean = (t0: number, c: number) => { let a = 0, sw = 0; for (let s = 0; s < 10; s++) { const t = solve(200, s, 2, t0, c).finish(); a += t.length / law(200) / 10; sw = t.sweeps; } return { a, sw }; };
    const cold = mean(0.05, 0.01), warm = mean(1, 0.01), fast = mean(1, 0.3), slow = mean(1, 0.003);
    expect(cold.a).toBeCloseTo(1.151, 2);
    expect(warm.a).toBeCloseTo(1.07, 2);
    expect(fast.a).toBeCloseTo(1.093, 2);
    expect(slow.a).toBeCloseTo(1.065, 2);
    expect(T_FLOOR).toBe(0.03);
    expect(warm.sw).toBe(Math.ceil(Math.log(T_FLOOR) / Math.log(0.99))); // 349 sweeps from T = 1 to the floor at 1% a sweep
    expect(warm.sw).toBe(349);
    expect(fast.sw).toBe(10);
    expect(slow.sw).toBe(1168);
    expect(SWEEP).toBe(30);
  }, 120_000);
});

describe('Travelling salesman: the sim', () => {
  const finite = (a: Float32Array) => a.every((x) => Number.isFinite(x));
  it('same seed and knobs, same run; a different seed, different cities', () => {
    for (const method of [0, 1, 2]) {
      const a = make(salesmanFactory, { method, cities: 100 }, 7), b = make(salesmanFactory, { method, cities: 100 }, 7), c = make(salesmanFactory, { method, cities: 100 }, 8);
      const p = params({ method, cities: 100 });
      for (let i = 0; i < 200; i++) { a.step(0.016, p); b.step(0.016, p); c.step(0.016, p); }
      expect(Array.from(a.readPositions())).toEqual(Array.from(b.readPositions()));
      expect(Array.from(a.readState())).toEqual(Array.from(b.readState()));
      expect(Array.from(a.readState())).not.toEqual(Array.from(c.readState()));
      expect((a as Inner).search.x[0]).not.toBe((c as Inner).search.x[0]);
    }
  });
  it('the three methods are given the same cities', () => {
    const xs = [0, 1, 2].map((method) => Array.from((make(salesmanFactory, { method, cities: 50 }, 3) as Inner).search.x));
    expect(xs[0]).toEqual(xs[1]);
    expect(xs[0]).toEqual(xs[2]);
  });
  it('builds and steps at every size and method, nothing out of frame, the count fixed', () => {
    const sizes = Object.values(salesmanFactory.params.find((s) => s.key === 'cities')!.options!);
    expect(sizes).toEqual([8, 10, 12, 25, 50, 100, 200, 500, 1000, 2000]);
    for (const n of sizes) for (const method of [0, 1, 2]) {
      const a = make(salesmanFactory, { method, cities: n }), p = params({ method, cities: n, speed: 4 });
      expect(a.particleCount).toBe(salesmanFactory.defaultParticleCount);
      for (let i = 0; i < 40; i++) a.step(0.016, p);
      const pos = a.readPositions();
      expect(finite(pos)).toBe(true);
      expect(a.readColors()!.every((v) => v >= 0 && v < 5)).toBe(true);
      let mx = 0, my = 0, shown = 0;
      for (let k = 0; k < a.particleCount; k++) {
        const x = pos[k * 3], y = pos[k * 3 + 1];
        if (y === -46) continue; // parked
        shown++; mx = Math.max(mx, Math.abs(x)); my = Math.max(my, Math.abs(y));
      }
      expect(mx).toBeLessThan(1.7);
      expect(my).toBeLessThan(1.0);
      expect(shown).toBeGreaterThan(5000);
      expect(a.getHierarchy()[0].label).toContain(`${n} cities`);
    }
  }, 60_000);
  it('small sets show the exact optimum and are measured against it; large ones against the law', () => {
    const small = make(salesmanFactory, { cities: 12 }) as Inner, large = make(salesmanFactory, { cities: 25 }) as Inner;
    expect(small.optimum).not.toBeNull();
    expect(small.reference).toBeCloseTo(heldKarp(small.search.x, small.search.y).length, 12);
    expect(large.optimum).toBeNull();
    expect(large.reference).toBeCloseTo(0.7124 * 5, 12);
  });
  it('a run finishes, holds, and starts again with new cities', () => {
    const a = make(salesmanFactory, { cities: 12, method: 0 }) as Inner, p = params({ cities: 12, method: 0 });
    const x0 = a.search.x[0];
    let frames = 0, doneAt = -1;
    while (a.run === 0 && frames < 5000) { a.step(0.016, p); frames++; if (doneAt < 0 && a.search.done) doneAt = frames; }
    expect(a.run).toBe(1);
    expect(a.search.x[0]).not.toBe(x0);
    expect(frames - doneAt).toBe(240); // four seconds on show
    expect(doneAt).toBeGreaterThan(60); // and the search itself is slow enough to watch
  });
  it('state round-trips, and a wrong-sized state is ignored', () => {
    for (const [method, steps] of [[1, 30], [1, 300], [2, 120]] as const) {
      const a = make(salesmanFactory, { method, cities: 100 }, 5) as Inner, p = params({ method, cities: 100 });
      for (let i = 0; i < steps; i++) a.step(0.016, p);
      const st = a.readState();
      expect(st.length).toBe(104);
      const b = make(salesmanFactory, { method, cities: 100 }, 5) as Inner;
      b.loadState(st);
      expect(Array.from(b.readState())).toEqual(Array.from(st));
      expect(b.search.length).toBeCloseTo(a.search.length, 9);
      const before = Array.from(b.readState());
      b.loadState(new Float64Array(7));
      const bad = st.slice(); bad[10] = bad[11]; // not a permutation
      b.loadState(bad);
      expect(Array.from(b.readState())).toEqual(before);
      for (let i = 0; i < 2000 && !b.search.done; i++) b.step(0.016, p);
      expect(b.search.done).toBe(true);
      expect(isTour(b.search.order, 100)).toBe(true);
    }
  }, 60_000);
});
