import { describe, expect, it } from 'vitest';
import { Hypergraph, RULES, ballVolumes, fitDimension, fitRange, growthDimension, hypergraphFactory, type RewriteRule } from '../src/archetypes/hypergraph';
import type { ArchetypeFactory } from '../src/core/archetype';

// Hypergraph Rewriting: every count and every dimension the Learn notes quote is pinned here.

const make = (f: ArchetypeFactory, params: Record<string, number>, seed = 1) => {
  const p: Record<string, number> = { dt: 0.016 };
  for (const s of f.params) p[s.key] = s.default;
  const all = { ...p, ...params, dt: 0.016 };
  return { a: f.create({ particleCount: f.defaultParticleCount, seed, params: all }), p: all };
};
const rule = (key: string): RewriteRule => RULES.find((r) => r.key === key)!;
const grown = (key: string, steps: number): Hypergraph => { const h = new Hypergraph(rule(key), 1 << 16, 1 << 15); while (h.step < steps) h.runStep(); return h; };

/** The updating order written out the slow way: list every fit, sort, take greedily. */
function referenceStep(r: RewriteRule, rels: number[][], nodeIds: number): { rels: number[][]; nodeIds: number; events: number } {
  const fit = (p: number[], e: number[], bind: Map<number, number>): Map<number, number> | null => {
    if (p.length !== e.length) return null;
    const b = new Map(bind);
    for (let k = 0; k < p.length; k++) { const had = b.get(p[k]); if (had !== undefined && had !== e[k]) return null; b.set(p[k], e[k]); }
    return b;
  };
  const found: Array<{ ids: number[]; bind: Map<number, number>; key: number[] }> = [];
  for (let i = 0; i < rels.length; i++) {
    const b0 = fit(r.lhs[0], rels[i], new Map());
    if (!b0) continue;
    if (r.lhs.length === 1) { found.push({ ids: [i], bind: b0, key: [i, i, i] }); continue; }
    for (let j = 0; j < rels.length; j++) {
      if (j === i) continue;
      const b1 = fit(r.lhs[1], rels[j], b0);
      if (b1) found.push({ ids: [i, j], bind: b1, key: [Math.max(i, j), Math.min(i, j), i] }); // newest relation oldest; then the other; then the pattern's first relation older
    }
  }
  found.sort((x, y) => x.key[0] - y.key[0] || x.key[1] - y.key[1] || x.key[2] - y.key[2]);
  const used = new Set<number>(), added: number[][] = [];
  let events = 0;
  const lhsVars = Math.max(...r.lhs.flat()) + 1, allVars = Math.max(...r.rhs.flat(), lhsVars - 1) + 1;
  for (const m of found) {
    if (m.ids.some((i) => used.has(i))) continue;
    for (const i of m.ids) used.add(i);
    for (let v = lhsVars; v < allVars; v++) m.bind.set(v, nodeIds++);
    for (const q of r.rhs) added.push(q.map((v) => m.bind.get(v)!));
    events++;
  }
  return { rels: [...rels.filter((_, i) => !used.has(i)), ...added], nodeIds, events };
}

describe('Hypergraph rewriting: the rules', () => {
  it('each rewrite adds what its rule says: lump +1 node +2 relations, loop and tree and sheet +1 +1, nested triangle +3 +2', () => {
    const adds: Record<string, [number, number]> = { lump: [1, 2], loop: [1, 1], tree: [1, 1], nested: [3, 2], sheet: [1, 1] };
    for (const r of RULES) {
      const h = new Hypergraph(r, 1 << 14, 1 << 13);
      expect([h.addsNodes, h.addsRelations]).toEqual(adds[r.key]);
      for (let events = 0; events < 600;) {
        if (h.plan() === 0) break;
        for (;;) {
          const n = h.nodes, m = h.relations, ids = h.nodeIds;
          if (!h.applyNext()) break;
          events++;
          expect(h.nodes - n).toBe(adds[r.key][0]); // no node is ever left without a relation in these runs
          expect(h.nodeIds - ids).toBe(adds[r.key][0]);
          expect(h.relations - m).toBe(adds[r.key][1]);
        }
      }
      expect(h.events).toBeGreaterThanOrEqual(600);
    }
  });

  it('the first two steps of the lump rule, by hand', () => {
    const h = new Hypergraph(rule('lump'));
    expect(h.list()).toEqual([[0, 0], [0, 0]]);
    expect(h.runStep()).toBe(1); // x = y = z = 0
    expect(h.list()).toEqual([[0, 0], [0, 1], [0, 1], [0, 1]]);
    expect(h.runStep()).toBe(2); // relations 0 and 1 (x=0, y=0, z=1), then 2 and 3 (x=0, y=1, z=1)
    expect(h.list()).toEqual([[0, 1], [0, 2], [0, 2], [1, 2], [0, 1], [0, 3], [1, 3], [1, 3]]);
  });

  it('matches the updating order written out the slow way, relation for relation', () => {
    const steps: Record<string, number> = { lump: 9, loop: 8, tree: 8, nested: 5, sheet: 160 };
    for (const r of RULES) {
      const h = new Hypergraph(r);
      let ref = { rels: r.init.map((q) => [...q]), nodeIds: Math.max(...r.init.flat()) + 1, events: 0 };
      for (let s = 0; s < steps[r.key]; s++) {
        ref = referenceStep(r, ref.rels, ref.nodeIds);
        expect(h.runStep()).toBe(ref.events);
        expect(h.list()).toEqual(ref.rels);
        expect(h.nodeIds).toBe(ref.nodeIds);
      }
    }
  });

  it('the matcher is general: other small rules (mixed sizes, a pattern in two unconnected parts, nodes that drop out) also agree with the slow way', () => {
    const others: RewriteRule[] = [
      { key: 'a', name: 'a', text: '', lhs: [[0, 1], [1, 2]], rhs: [[0, 2], [2, 3], [3, 1], [1, 0]], init: [[0, 0], [0, 0]] },
      { key: 'b', name: 'b', text: '', lhs: [[0, 1, 2], [2, 3]], rhs: [[0, 3, 1], [3, 4], [4, 2], [2, 0]], init: [[0, 0, 0], [0, 0]] },
      { key: 'c', name: 'c', text: '', lhs: [[0, 1], [2, 3]], rhs: [[0, 2], [1, 3], [3, 4], [4, 0]], init: [[0, 1], [2, 3]] }, // the two pattern relations share nothing
      { key: 'd', name: 'd', text: '', lhs: [[0, 1], [1, 2]], rhs: [[0, 2], [2, 3], [3, 0]], init: [[0, 1], [1, 2], [2, 0]] }, // y can drop out
      { key: 'e', name: 'e', text: '', lhs: [[0, 0, 1], [1, 2]], rhs: [[2, 2, 3], [3, 0], [0, 1, 2], [1, 3]], init: [[0, 0, 0], [0, 0]] },
    ];
    for (const r of others) {
      const h = new Hypergraph(r, 1 << 12, 1 << 12);
      let ref = { rels: r.init.map((q) => [...q]), nodeIds: Math.max(...r.init.flat()) + 1, events: 0 }, total = 0;
      for (let s = 0; s < 40 && ref.rels.length < 300; s++) {
        ref = referenceStep(r, ref.rels, ref.nodeIds); total += ref.events;
        expect(h.runStep()).toBe(ref.events);
        expect(h.list()).toEqual(ref.rels);
        expect(h.nodes).toBe(new Set(ref.rels.flat()).size); // nodes still in some relation
      }
      expect(total).toBeGreaterThan(10);
    }
  });

  it('is deterministic, and stepping event by event gives the same as whole steps', () => {
    for (const r of RULES) {
      const a = new Hypergraph(r), b = new Hypergraph(r), n = r.key === 'sheet' ? 300 : 7;
      for (let s = 0; s < n; s++) { a.runStep(); b.plan(); while (b.applyNext()) { /* one at a time */ } }
      expect(b.step).toBe(n);
      expect(b.list()).toEqual(a.list());
      a.reset(); for (let s = 0; s < n; s++) a.runStep();
      expect(a.list()).toEqual(b.list());
    }
  });

  it('counts after each step: lump', () => {
    const h = new Hypergraph(rule('lump')), nodes = [h.nodes], events: number[] = [];
    for (let s = 0; s < 13; s++) { events.push(h.runStep()); nodes.push(h.nodes); expect(h.relations).toBe(2 * h.nodes); }
    expect(nodes).toEqual([1, 2, 4, 7, 12, 23, 42, 77, 142, 263, 483, 892, 1651, 3039]);
    expect(h.relations).toBe(6078);
    expect(events[12]).toBe(1388); // the last step alone
  });
  it('counts after each step: loop and tree double, nested triangle triples, sheet adds one', () => {
    for (const key of ['loop', 'tree']) {
      const h = new Hypergraph(rule(key));
      for (let s = 1; s <= 11; s++) { h.runStep(); expect(h.nodes).toBe(2 ** s); expect(h.relations).toBe(2 ** s); }
      expect(h.nodes).toBe(2048);
    }
    const t = new Hypergraph(rule('nested'));
    for (let s = 1; s <= 7; s++) { t.runStep(); expect(t.relations).toBe(3 ** s); expect(t.nodes).toBe((3 ** (s + 1) + 3) / 2); }
    expect([t.nodes, t.relations]).toEqual([3282, 2187]);
    const sh = new Hypergraph(rule('sheet'));
    for (let s = 1; s <= 3299; s++) { expect(sh.runStep()).toBe(1); if (s % 300 === 0) expect([sh.nodes, sh.relations]).toEqual([s + 1, s + 2]); }
    expect([sh.nodes, sh.relations]).toEqual([3300, 3301]);
  });
  it('the loop is one closed ring and the tree has no cycle but its starting self-loop', () => {
    const ring = grown('loop', 9), next = new Map<number, number>();
    for (const [a, b] of ring.list()) next.set(a, b);
    let at = 0, hops = 0; do { at = next.get(at)!; hops++; } while (at !== 0 && hops < 1000);
    expect(hops).toBe(512);
    const tree = grown('tree', 9).list();
    expect(tree.filter(([a, b]) => a === b)).toEqual([[0, 0]]);
    expect(tree.length - 1).toBe(512 - 1); // a connected graph on n nodes with n − 1 edges (the self-loop aside) is a tree
    expect(ballVolumes(grown('tree', 9)).at(-1)).toBe(512); // connected
  });
});

describe('Hypergraph rewriting: growth dimension', () => {
  it('ball volumes are exact on the ring: V(r) = 2r + 1', () => {
    const V = ballVolumes(grown('loop', 8));
    for (let r = 0; r < 128; r++) expect(V[r]).toBe(2 * r + 1);
    expect(V[128]).toBe(256);
  });
  it('the yardstick: an endless square grid, V = 2r² + 2r + 1, reads 1.83 over r = 2 to 19, not 2', () => {
    const V = Array.from({ length: 40 }, (_, r) => 2 * r * r + 2 * r + 1);
    expect(fitDimension(V, 2, 19)).toBeCloseTo(1.83, 2);
    expect(fitDimension(V.map((_, r) => r ** 3), 2, 19)).toBeCloseTo(3, 9);
  });
  it('loop: 0.98 over r = 2 to 255 at 2048 nodes', () => {
    const d = growthDimension(grown('loop', 11));
    expect([d.r1, d.r2]).toEqual([2, 255]);
    expect(d.d).toBeCloseTo(0.98, 2);
  });
  it('nested triangle: 1.36, 1.43, 1.47 at steps 5, 6, 7, climbing toward log 3 / log 2 = 1.585', () => {
    const h = new Hypergraph(rule('nested')), got: number[] = [];
    for (const s of [5, 6, 7]) { while (h.step < s) h.runStep(); got.push(growthDimension(h).d); }
    expect(got[0]).toBeCloseTo(1.36, 2); expect(got[1]).toBeCloseTo(1.43, 2); expect(got[2]).toBeCloseTo(1.47, 2);
    expect(fitRange(ballVolumes(h))).toEqual([2, 41]);
    expect(got[2]).toBeLessThan(Math.log(3) / Math.log(2));
  });
  it('sheet: 1.57, 1.62, 1.68, 1.70 at 501, 1001, 2001, 3300 nodes, still climbing', () => {
    const h = new Hypergraph(rule('sheet')), got: number[] = [];
    for (const s of [500, 1000, 2000, 3299]) { while (h.step < s) h.runStep(); got.push(growthDimension(h).d); }
    expect(got[0]).toBeCloseTo(1.57, 2); expect(got[1].toFixed(2)).toBe('1.62'); expect(got[2]).toBeCloseTo(1.68, 2); expect(got[3].toFixed(2)).toBe('1.70');
    expect(fitRange(ballVolumes(h))).toEqual([2, 19]);
  });
  it('lump: 2.08, 2.16, 2.21, 2.26 at steps 11 to 14, not settled', () => {
    const h = new Hypergraph(rule('lump')), got: number[] = [];
    for (const s of [11, 12, 13, 14]) { while (h.step < s) h.runStep(); got.push(growthDimension(h).d); if (s === 13) expect(fitRange(ballVolumes(h))).toEqual([2, 12]); }
    expect(got[0]).toBeCloseTo(2.08, 2); expect(got[1]).toBeCloseTo(2.16, 2); expect(got[2]).toBeCloseTo(2.21, 2); expect(got[3]).toBeCloseTo(2.26, 2);
    expect(h.nodes).toBe(5614);
  }, 20_000);
  it('tree: no dimension. The fit is 2.53, 2.81, 3.09 at steps 9, 10, 11 and keeps rising by about 0.27 a step', () => {
    const h = new Hypergraph(rule('tree')), got: number[] = [];
    for (const s of [9, 10, 11, 12, 13]) { while (h.step < s) h.runStep(); got.push(growthDimension(h).d); if (s === 11) expect(fitRange(ballVolumes(h))).toEqual([2, 7]); }
    expect(got[0]).toBeCloseTo(2.53, 2); expect(got[1]).toBeCloseTo(2.81, 2); expect(got[2]).toBeCloseTo(3.09, 2);
    for (let i = 1; i < got.length; i++) { expect(got[i] - got[i - 1]).toBeGreaterThan(0.25); expect(got[i] - got[i - 1]).toBeLessThan(0.3); }
  }, 20_000);
});

describe('Hypergraph rewriting: the picture', () => {
  const finite = (a: Float32Array) => a.every((x) => Number.isFinite(x));
  const shownRadius = (pos: Float32Array) => { let far = 0; for (let i = 0; i < pos.length; i += 3) if (pos[i + 1] > -40) far = Math.max(far, Math.hypot(pos[i], pos[i + 1], pos[i + 2])); return far; };

  it('every rule grows to its size, stays finite and in frame, holds, and reports the measured dimension', () => {
    const want: Record<string, [number, number]> = { lump: [263, 526], loop: [256, 256], tree: [256, 256], nested: [366, 243], sheet: [400, 401] };
    RULES.forEach((r, i) => {
      const { a, p } = make(hypergraphFactory, { rule: i, size: 400, speed: 4 });
      expect(a.particleCount).toBe(64_000);
      let far = 0;
      for (let f = 0; f < 700 && a.getHierarchy()[0].label.includes('growing'); f++) { a.step(0.016, p); if (f % 10 === 0) far = Math.max(far, shownRadius(a.readPositions())); }
      const g = (a as unknown as { graph: Hypergraph }).graph;
      expect([g.nodes, g.relations]).toEqual(want[r.key]);
      for (let f = 0; f < 120; f++) a.step(0.016, p);
      expect(finite(a.readPositions())).toBe(true);
      far = Math.max(far, shownRadius(a.readPositions()));
      expect(far).toBeLessThan(1.75);
      expect(far).toBeGreaterThan(0.6);
      const label = a.getHierarchy()[0].label, d = growthDimension(g);
      expect(label).toContain(`${g.nodes} nodes`);
      expect(label).toContain(`growth dimension ≈ ${d.d.toFixed(2)} (r = 2 to ${d.r2})`);
    });
  }, 30_000);

  it('at the default size the lump reaches step 13 (3039 nodes), then holds still and starts again', () => {
    const { a, p } = make(hypergraphFactory, { turn: 0, speed: 4 });
    let frames = 0;
    while (a.getHierarchy()[0].label.includes('growing') && frames++ < 1500) a.step(0.016, p);
    expect(a.getHierarchy()[0].label).toContain('step 13 · 3039 nodes · 6078 relations');
    for (let f = 0; f < 400; f++) a.step(0.016, p);
    expect(a.getHierarchy()[0].label).toContain('growth dimension ≈ 2.21 (r = 2 to 12)');
    const before = Float32Array.from(a.readPositions());
    a.step(0.016, p);
    const after = a.readPositions(); let moved = 0, n = 0;
    for (let i = 0; i < after.length; i += 3) if (after[i + 1] > -40 && before[i + 1] > -40) { moved += Math.hypot(after[i] - before[i], after[i + 1] - before[i + 1], after[i + 2] - before[i + 2]); n++; }
    expect(n).toBeGreaterThan(50_000);
    expect(moved / n).toBeLessThan(0.002); // no jitter: the picture is about 2 across
    for (let f = 0; f < 220; f++) a.step(0.016, p);
    expect(a.getHierarchy()[0].label).toContain('growing'); // 600 frames of hold, then again from the start
  }, 30_000);

  it('at the largest size the other rules stop at loop 2048, tree 2048, nested triangle 3282, sheet 3300 nodes', () => {
    const want: Record<string, string> = { loop: 'step 11 · 2048 nodes · 2048 relations', tree: 'step 11 · 2048 nodes · 2048 relations', nested: 'step 7 · 3282 nodes · 2187 relations', sheet: 'step 3299 · 3300 nodes · 3301 relations' };
    RULES.forEach((r, i) => {
      if (!want[r.key]) return;
      const { a, p } = make(hypergraphFactory, { rule: i, speed: 4 });
      for (let f = 0; f < 600 && a.getHierarchy()[0].label.includes('growing'); f++) a.step(0.016, p);
      expect(a.getHierarchy()[0].label).toContain(want[r.key]);
      expect(finite(a.readPositions())).toBe(true);
      expect(shownRadius(a.readPositions())).toBeLessThan(1.75);
    });
  }, 30_000);

  it('same seed, same run; another seed changes the drawing but not the graph', () => {
    const one = make(hypergraphFactory, { rule: 4, size: 400 }, 3), two = make(hypergraphFactory, { rule: 4, size: 400 }, 3), other = make(hypergraphFactory, { rule: 4, size: 400 }, 4);
    for (let f = 0; f < 200; f++) { one.a.step(0.016, one.p); two.a.step(0.016, two.p); other.a.step(0.016, other.p); }
    expect(Array.from(one.a.readPositions())).toEqual(Array.from(two.a.readPositions()));
    expect(one.a.getHierarchy()[0].label).toBe(other.a.getHierarchy()[0].label);
    expect(Array.from(one.a.readPositions())).not.toEqual(Array.from(other.a.readPositions()));
  });

  it('state is how far the rewriting has run; loading replays to it, and a wrong-sized state is ignored', () => {
    const { a, p } = make(hypergraphFactory, { rule: 0, size: 1200 });
    for (let f = 0; f < 420; f++) a.step(0.016, p);
    const s = a.readState();
    expect(s.length).toBe(6);
    const b = make(hypergraphFactory, { rule: 0, size: 1200 }).a;
    b.loadState(new Float64Array(5));
    expect(b.readState()[0]).toBe(0);
    b.loadState(s);
    expect(Array.from(b.readState()).slice(0, 2)).toEqual(Array.from(s).slice(0, 2));
    expect(Array.from(b.readState()).slice(4)).toEqual(Array.from(s).slice(4));
    expect((b as unknown as { graph: Hypergraph }).graph.list()).toEqual((a as unknown as { graph: Hypergraph }).graph.list());
    expect(finite(b.readPositions())).toBe(true);
  });
});
