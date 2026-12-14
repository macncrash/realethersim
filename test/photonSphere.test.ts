import { describe, expect, it } from 'vitest';
import { B_CRIT, LOG_CONST, followRay, bending, photonSphereFactory } from '../src/archetypes/photonSphere';
import type { ArchetypeFactory } from '../src/core/archetype';

// Light Rays Past a Black Hole (v0.3.1): each test pins a figure its Learn notes quote.

const make = (f: ArchetypeFactory, params: Record<string, number>, n = f.defaultParticleCount) => {
  const p: Record<string, number> = { dt: 0.016 };
  for (const s of f.params) p[s.key] = s.default;
  return { a: f.create({ particleCount: n, seed: 1, params: { ...p, ...params, dt: 0.016 } }), p: { ...p, ...params, dt: 0.016 } };
};

describe('rays past a black hole', () => {
  it('fall in when aimed closer than 3√3 M ≈ 5.196 M, and escape otherwise', () => {
    let lo = 5, hi = 5.4;
    for (let i = 0; i < 44; i++) { const mid = (lo + hi) / 2; if (Number.isNaN(bending(mid))) lo = mid; else hi = mid; }
    expect(lo).toBeCloseTo(3 * Math.sqrt(3), 8);
    expect(B_CRIT).toBeCloseTo(5.196, 3);
  });
  it('far from the hole, bend by 4M/b (plus the known next term, 15π/4 · (M/b)²)', () => {
    expect(bending(1000) / (4 / 1000)).toBeCloseTo(1, 2);
    expect(bending(200) / (4 / 200 + (15 * Math.PI) / 4 / 200 ** 2)).toBeCloseTo(1, 3);
  });
  it('pass no closer than r with b = r / √(1 − 2M/r)', () => {
    const r = followRay(10).rMin;
    expect(r).toBeCloseTo(8.789, 2);
    expect(r / Math.sqrt(1 - 2 / r)).toBeCloseTo(10, 4);
    expect(followRay(B_CRIT * (1 + 1e-6)).rMin).toBeCloseTo(3.0, 2); // a near-critical ray grazes the photon sphere
  });
  it('near the critical aim, the bending grows as −ln(b/b_c − 1) − 0.4002', () => {
    expect(LOG_CONST).toBeCloseTo(-0.4002, 4);
    for (const e of [1e-4, 1e-5, 1e-6]) expect(bending(B_CRIT * (1 + e)) + Math.log(e)).toBeCloseTo(LOG_CONST, 2);
  });
  it('one more full turn for every factor of e^2π ≈ 535 closer; three turns at one part in ten million', () => {
    expect(Math.exp(2 * Math.PI)).toBeCloseTo(535.5, 1);
    const near = bending(B_CRIT * (1 + 1e-7)), far = bending(B_CRIT * (1 + 1e-7 * Math.exp(2 * Math.PI)));
    expect(near - far).toBeCloseTo(2 * Math.PI, 2);
    expect((near + Math.PI) / (2 * Math.PI)).toBeCloseTo(3.0, 2);
  });
  it('a turn round the photon sphere takes 2π·3√3 M ≈ 32.6 M of the far observer\'s time', () => {
    const flight = (e: number) => { const p = followRay(B_CRIT * (1 + e), 0.02); return (p.xy.length / 2) * p.dt; };
    expect(flight(1e-7) - flight(1e-7 * Math.exp(2 * Math.PI))).toBeCloseTo(2 * Math.PI * B_CRIT, 0);
    expect(2 * Math.PI * B_CRIT).toBeCloseTo(32.6, 1);
  });
  it('light is seen to slow near the horizon: the last 1 M, from 3 M to 2.01 M, takes 10.2 M of the far observer\'s time', () => {
    const p = followRay(0.05, 0.02), r = (j: number) => Math.hypot(p.xy[2 * j], p.xy[2 * j + 1]);
    let a = -1, b = -1, c = -1; // first samples inside 13 M, 3 M and 2.01 M
    for (let j = 0; j < p.xy.length / 2; j++) { if (a < 0 && r(j) < 13) a = j; if (b < 0 && r(j) < 3) b = j; if (c < 0 && r(j) < 2.01) c = j; }
    expect((b - a) * p.dt).toBeCloseTo(10 + 2 * Math.log(11), 0); // 14.8 M for the 10 M before it: Δr + 2 ln of the ratio of heights above 2 M
    expect((c - b) * p.dt).toBeCloseTo(0.99 + 2 * Math.log(100), 0);
    expect(0.99 + 2 * Math.log(100)).toBeCloseTo(10.2, 1);
  });
});

describe('the sim', () => {
  it('splits the default beam down the middle: half the rays fall in', () => {
    const { a } = make(photonSphereFactory, {});
    const st = (a as unknown as { stats(): { rays: number; caught: number; turns: number } }).stats();
    expect(st.rays).toBe(40);
    expect(st.caught).toBe(20);
  });
  it('a beam a millionth of M wide makes more than two full turns', () => {
    const { a } = make(photonSphereFactory, { spread: -6 });
    expect((a as unknown as { stats(): { turns: number } }).stats().turns).toBeGreaterThan(2.5);
  });
  it('builds and steps at every knob extreme, and is repeatable', () => {
    for (const aim of [0, B_CRIT, 12]) for (const spread of [-6, 0.8]) for (const rays of [6, 120]) for (const sides of [0, 1]) {
      const { a, p } = make(photonSphereFactory, { aim, spread, rays, sides, speed: 4 }, 30_000);
      for (let i = 0; i < 3; i++) a.step(0.016, p);
      const pos = a.readPositions(); let bad = 0, shown = 0;
      for (let i = 0; i < pos.length; i += 3) { if (!Number.isFinite(pos[i] + pos[i + 1])) bad++; if (pos[i + 1] > -40) shown++; }
      expect(bad).toBe(0);
      expect(shown).toBeGreaterThan(3000);
    }
    const one = make(photonSphereFactory, {}, 30_000), two = make(photonSphereFactory, {}, 30_000);
    for (let i = 0; i < 20; i++) { one.a.step(0.016, one.p); two.a.step(0.016, two.p); }
    expect(one.a.readPositions()).toEqual(two.a.readPositions());
    const three = make(photonSphereFactory, {}, 30_000);
    three.a.loadState(one.a.readState());
    expect(three.a.readPositions()).toEqual(one.a.readPositions());
  });
});
