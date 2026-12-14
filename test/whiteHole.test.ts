import { describe, expect, it } from 'vitest';
import { CAP, L_CRIT, PULSE, RATE, R_EDGE, flamm, flight, properDistance, radialSpeedSq, shares, turnRadius, whiteHoleFactory } from '../src/archetypes/whiteHole';
import type { ArchetypeFactory } from '../src/core/archetype';

// White Hole (reworked in v0.1.111): each test pins a figure its Learn notes quote. Lengths and times are in M.

const make = (f: ArchetypeFactory, params: Record<string, number> = {}, n = f.defaultParticleCount, seed = 1) => {
  const p: Record<string, number> = { dt: 0.016 };
  for (const s of f.params) p[s.key] = s.default;
  const all = { ...p, ...params, dt: 0.016 };
  return { sim: f.create({ particleCount: n, seed, params: all }), p: all };
};
/** The matter's particles as [r, angle, height] in M, with the funnel's lowest point at height 0. */
const matter = (sim: { readPositions(): Float32Array; particleCount: number }, M: number) => {
  const pos = sim.readPositions(), s = shares(sim.particleCount), from = sim.particleCount - s.matter;
  const y0 = -0.5 * M * flamm(R_EDGE / M), out: [number, number, number][] = [];
  for (let i = from; i < sim.particleCount; i++) {
    const x = pos[i * 3], z = pos[i * 3 + 2];
    out.push([Math.hypot(x, z) / M, Math.atan2(-z, x), (pos[i * 3 + 1] - y0) / M]);
  }
  return out;
};

describe('the funnel (Flamm\'s paraboloid)', () => {
  it('has height √(8M(r − 2M)): zero at the horizon, 4M at r = 4M', () => {
    expect(flamm(2)).toBe(0);
    expect(flamm(4)).toBeCloseTo(4, 12);
    expect(flamm(10)).toBeCloseTo(8, 12);
  });
  it('is at true scale: length along its surface equals the real radial distance ∫ dr / √(1 − 2M/r)', () => {
    const along = (a: number, b: number) => { let s = 0; const n = 200_000; for (let k = 0; k < n; k++) { const r0 = a + ((b - a) * k) / n, r1 = a + ((b - a) * (k + 1)) / n; s += Math.hypot(r1 - r0, flamm(r1) - flamm(r0)); } return s; };
    const metric = (a: number, b: number) => { let s = 0; const n = 200_000; for (let k = 0; k < n; k++) { const r = a + ((b - a) * (k + 0.5)) / n; s += (b - a) / n / Math.sqrt(1 - 2 / r); } return s; };
    expect(along(2.5, 8)).toBeCloseTo(metric(2.5, 8), 6);
    expect(along(2.5, 8)).toBeCloseTo(properDistance(8) - properDistance(2.5), 6);
    expect(along(2, 4)).toBeCloseTo(properDistance(4), 3);
  });
  it('stretches toward the throat: the first half-M of r is 2.08 M long, and 2M to 8M is 9.56 M, not 6 M', () => {
    expect(properDistance(2.5)).toBeCloseTo(2.080, 3);
    expect(properDistance(8)).toBeCloseTo(9.562, 3);
    expect(properDistance(8.5) - properDistance(8)).toBeCloseTo(0.574, 3); // far out, half an M is nearly half an M
  });
  it('is what the sim draws: every fixed point lies on the surface, the grid rings sit every M/2, and the horizon ring at 2M', () => {
    for (const mass of [0.12, 0.22, 0.4]) {
      const { sim } = make(whiteHoleFactory, { mass });
      const pos = sim.readPositions(), s = shares(sim.particleCount), y0 = -0.5 * mass * flamm(R_EDGE / mass);
      let onRing = 0, lowest = Infinity;
      for (let i = 0; i < s.lines + s.fill; i++) {
        const r = Math.hypot(pos[i * 3], pos[i * 3 + 2]) / mass;
        expect(Math.abs((pos[i * 3 + 1] - y0) / mass - flamm(r))).toBeLessThan(2e-3);
        expect(r).toBeGreaterThan(2 - 1e-4);
        expect(r).toBeLessThan(R_EDGE / mass + 1e-4);
        if (i < s.lines) {
          const ring = Math.abs(r * 2 - Math.round(r * 2)) < 2e-3, rim = Math.abs(r - R_EDGE / mass) < 2e-3;
          const turn = (Math.atan2(-pos[i * 3 + 2], pos[i * 3]) / (2 * Math.PI)) * 32 - 0.5, spoke = Math.abs(turn - Math.round(turn)) < 2e-2;
          expect(ring || rim || spoke).toBe(true); // every grid point is on a ring, the rim or one of 32 spokes
          if (ring) onRing++;
        }
        lowest = Math.min(lowest, pos[i * 3 + 1]);
      }
      expect(onRing / s.lines).toBeGreaterThan(0.3);
      expect(lowest).toBeGreaterThan(y0 - 1e-6);
      for (let i = s.lines + s.fill; i < s.lines + s.fill + s.ring; i++) {
        const r = Math.hypot(pos[i * 3], pos[i * 3 + 2]) / mass;
        expect(r).toBeGreaterThan(2 - 1e-4);
        expect(r).toBeLessThan(2.061);
      }
    }
  });
});

describe('matter leaving the horizon', () => {
  it('with no sideways motion follows r^(3/2) = (2M)^(3/2) + (3/2)·√(2M)·τ, reaching 8.636 M after 10.63 M of its own time', () => {
    const f = flight(0, R_EDGE / 0.22);
    expect(f.fate).toBe('escapes');
    expect(f.T).toBeCloseTo((2 / 3) * (Math.pow(R_EDGE / 0.22, 1.5) - Math.pow(2, 1.5)) / Math.SQRT2, 5);
    expect(f.T).toBeCloseTo(10.631, 3);
    for (const k of [100, 400, 900]) expect(Math.pow(f.r[k], 1.5)).toBeCloseTo(Math.pow(2, 1.5) + 1.5 * Math.SQRT2 * k * f.h, 8);
    for (const k of [1, 500]) expect(f.phi[k]).toBe(0);
  });
  it('obeys (dr/dτ)² = 2M/r − L²/r² + 2ML²/r³ and r²·dφ/dτ = L for every L', () => {
    for (const L of [0, 1, 2, 3.5, 3.99, 4.5, 6]) {
      const f = flight(L, 12);
      for (let k = 2; k < f.n - 2; k += Math.max(1, Math.floor(f.n / 60))) {
        const v = (f.r[k + 1] - f.r[k - 1]) / (2 * f.h), w = (f.phi[k + 1] - f.phi[k - 1]) / (2 * f.h);
        expect(v * v).toBeCloseTo(radialSpeedSq(f.r[k], L), 3);
        expect(f.r[k] * f.r[k] * w).toBeCloseTo(L, 3);
      }
    }
  });
  it('crosses the horizon with dr/dτ = 1 (the speed of light) whatever L is', () => {
    for (const L of [0, 2, 4, 6]) {
      expect(radialSpeedSq(2, L)).toBeCloseTo(1, 12);
      const f = flight(L, 12);
      expect((f.r[1] - f.r[0]) / f.h).toBeCloseTo(1, 1);
    }
  });
  it('passes anyone hovering at r at √(2M/r) of light speed, whatever L is: 71% at 4M, half at 8M', () => {
    // a hovering observer measures radial speed dr/dτ and sideways speed (L/r)·√(1 − 2M/r)
    for (const L of [0, 2, 3.9]) for (const r of [2.5, 4, 8]) {
      expect(radialSpeedSq(r, L) + (1 - 2 / r) * (L * L) / (r * r)).toBeCloseTo(2 / r, 12);
    }
    expect(Math.sqrt(2 / 4)).toBeCloseTo(0.707, 3);
    expect(Math.sqrt(2 / 8)).toBe(0.5);
  });
  it('escapes only if L is below 4M', () => {
    let lo = 3, hi = 5;
    for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (flight(mid, 9, 400).fate === 'escapes') lo = mid; else hi = mid; }
    expect(lo).toBeCloseTo(L_CRIT, 3);
    expect(flight(3.99, 9).fate).toBe('escapes');
    expect(flight(4.01, 9).fate).toBe('falls back');
  });
  it('at exactly L = 4M winds onto the circle at r = 4M, one lap every 8π M ≈ 25.1 M of its own time', () => {
    const f = flight(4, 9);
    expect(f.fate).toBe('circles');
    expect(f.T).toBe(CAP);
    expect(f.rTop).toBeLessThan(4);
    expect(f.r[f.n]).toBeCloseTo(4, 5);
    for (let k = 1; k <= f.n; k++) expect(f.r[k]).toBeGreaterThanOrEqual(f.r[k - 1]); // creeps up, never turns
    const lap = (2 * Math.PI) / ((f.phi[f.n] - f.phi[f.n - 100]) / (100 * f.h));
    expect(lap).toBeCloseTo(8 * Math.PI, 3);
    expect(8 * Math.PI).toBeCloseTo(25.13, 2);
    expect(radialSpeedSq(4, 4)).toBeCloseTo(0, 12); // r = 4M is a circular orbit for E = 1, L = 4M
  });
  it('above 4M turns round at (L²/4M)·(1 − √(1 − 16M²/L²)) and falls back: 2.74 M for L = 4.5M, 2.29 M for 6M', () => {
    expect(turnRadius(4.5)).toBeCloseTo(2.743, 3);
    expect(turnRadius(6)).toBeCloseTo(2.292, 3);
    expect(turnRadius(3)).toBeNaN();
    for (const L of [4.1, 4.5, 6]) {
      const f = flight(L, 9);
      expect(f.fate).toBe('falls back');
      expect(f.rTop).toBeCloseTo(turnRadius(L), 3);
      expect(f.rTop).toBeLessThan(4);
      expect(f.r[f.n]).toBeLessThanOrEqual(2);
      expect(radialSpeedSq(turnRadius(L), L)).toBeCloseTo(0, 10);
    }
  });
  it('with L = 2M swings through 2.11 radians (a third of a turn) on its way to infinity; the 8.6 M drawn shows 0.18 of a turn', () => {
    const far = flight(2, 4000, 200_000, 0.02);
    expect(far.phi[far.n] + 2 / 4000).toBeCloseTo(2.112, 2); // the tail beyond 4000 M adds L/r
    const drawn = flight(2, R_EDGE / 0.22);
    expect(drawn.phi[drawn.n] / (2 * Math.PI)).toBeCloseTo(0.184, 3);
    expect(drawn.T).toBeCloseTo(11.97, 2);
  });
});

describe('the picture', () => {
  it('keeps every particle of matter on the funnel, between the horizon and the edge', () => {
    for (const [mass, spin] of [[0.22, 2], [0.12, 0], [0.4, 3.95], [0.22, 4], [0.22, 5]]) {
      const { sim, p } = make(whiteHoleFactory, { mass, spin });
      for (let k = 0; k < 40; k++) sim.step(0.016, p);
      for (const [r, , y] of matter(sim, mass)) {
        expect(r).toBeGreaterThan(2 - 1e-3);
        expect(r).toBeLessThan(R_EDGE / mass + 1e-3);
        expect(y - flamm(r)).toBeGreaterThan(0);
        expect(y - flamm(r)).toBeLessThan(0.021 / mass);
      }
    }
  });
  it('moves the matter at the law\'s speed: each particle\'s dr/dτ and dφ/dτ, measured between two frames', () => {
    for (const spin of [0, 2, 3.5]) {
      const { sim, p } = make(whiteHoleFactory, { spin }, 20_000);
      for (let k = 0; k < 30; k++) sim.step(0.016, p);
      const a = matter(sim, 0.22);
      sim.step(0.001, p);
      const b = matter(sim, 0.22), dTau = 0.001 * RATE;
      let checked = 0;
      for (let i = 0; i < a.length; i++) {
        const dr = b[i][0] - a[i][0];
        if (Math.abs(dr) > 0.5 || a[i][0] < 2.05 || a[i][0] > 8.5) continue; // wrapped round, or within a step of an end
        const rm = 0.5 * (a[i][0] + b[i][0]);
        expect(dr / dTau).toBeCloseTo(Math.sqrt(radialSpeedSq(rm, spin)), 2);
        let dphi = b[i][1] - a[i][1];
        if (dphi < -Math.PI) dphi += 2 * Math.PI;
        expect((rm * rm * dphi) / dTau).toBeCloseTo(spin, 1);
        checked++;
      }
      expect(checked).toBeGreaterThan(5000);
    }
  });
  it('sends the matter out in pulses about 1.5 M of its own time apart, on 32 streams', () => {
    const f = flight(0, R_EDGE / 0.22), pulses = Math.round(f.T / PULSE);
    expect(pulses).toBe(7);
    expect(f.T / pulses).toBeCloseTo(1.519, 3);
    const { sim } = make(whiteHoleFactory, { spin: 0 });
    const seen = new Set<number>();
    for (const [, th] of matter(sim, 0.22)) seen.add(Math.round((((th + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI)) * 32) % 32);
    expect(seen.size).toBe(32);
  });
  it('as a black hole is the same film run backwards: its picture at time τ is the white hole\'s at −τ', () => {
    for (const spin of [0, 2, 4.5]) {
      const white = make(whiteHoleFactory, { spin, arrow: 0 }, 20_000), black = make(whiteHoleFactory, { spin, arrow: 1 }, 20_000);
      white.sim.loadState(new Float64Array([-7.3]));
      black.sim.loadState(new Float64Array([7.3]));
      const a = white.sim.readPositions(), b = black.sim.readPositions();
      for (let i = 0; i < a.length; i++) expect(b[i]).toBe(a[i]);
    }
    const { sim, p } = make(whiteHoleFactory, { spin: 0, arrow: 1 }, 20_000);
    const before = matter(sim, 0.22);
    sim.step(0.001, p);
    const after = matter(sim, 0.22);
    let inward = 0, moved = 0;
    for (let i = 0; i < before.length; i++) { const d = after[i][0] - before[i][0]; if (Math.abs(d) < 0.5 && d !== 0) { moved++; if (d < 0) inward++; } }
    expect(inward / moved).toBeGreaterThan(0.999);
  });
  it('colours the horizon molten for the white hole and cold for the black hole', () => {
    const tone = (arrow: number) => { const { sim } = make(whiteHoleFactory, { arrow }, 20_000); const s = shares(20_000), c = sim.readColors()!, i = s.lines + s.fill + 5; return [c[i * 3], c[i * 3 + 2]]; };
    expect(tone(0)[0]).toBeGreaterThan(tone(0)[1] * 3);
    expect(tone(1)[1]).toBeGreaterThan(tone(1)[0] * 2);
  });
  it('runs its clock at 2.3 M of the matter\'s own time per second, scaled by the speed knob', () => {
    const { sim, p } = make(whiteHoleFactory, { speed: 2 }, 5000);
    for (let k = 0; k < 100; k++) sim.step(0.016, p);
    expect(sim.readState()[0]).toBeCloseTo(100 * 0.016 * 2 * RATE, 9);
    expect(whiteHoleFactory.clock).toEqual({ scale: RATE, unit: 'M' });
  });
  it('builds and steps at the ends of every knob without a bad number, and is repeatable', () => {
    const f = whiteHoleFactory;
    const ends = f.params.map((s) => [s.min, s.max]);
    for (let mask = 0; mask < 1 << f.params.length; mask++) {
      const params: Record<string, number> = {};
      f.params.forEach((s, k) => { params[s.key] = ends[k][(mask >> k) & 1]; });
      const { sim, p } = make(f, params, 4000);
      for (let k = 0; k < 5; k++) sim.step(0.016, p);
      const pos = sim.readPositions(), col = sim.readColors()!;
      for (let i = 0; i < pos.length; i++) { expect(Number.isFinite(pos[i])).toBe(true); expect(Number.isFinite(col[i])).toBe(true); expect(Math.abs(pos[i])).toBeLessThan(2.5); }
    }
    const one = make(f, {}, 6000, 7), two = make(f, {}, 6000, 7), other = make(f, {}, 6000, 8);
    for (let k = 0; k < 20; k++) { one.sim.step(0.016, one.p); two.sim.step(0.016, two.p); other.sim.step(0.016, other.p); }
    expect(Array.from(one.sim.readPositions())).toEqual(Array.from(two.sim.readPositions()));
    expect(Array.from(one.sim.readPositions())).not.toEqual(Array.from(other.sim.readPositions()));
    expect(make(f, {}, 10).sim.particleCount).toBe(64);
  });
  it('follows the knobs while running: mass and the arrow of time rebuild, sideways motion re-lays the paths', () => {
    const { sim, p } = make(whiteHoleFactory, {}, 8000);
    for (let k = 0; k < 10; k++) sim.step(0.016, p);
    const tau = sim.readState()[0];
    sim.step(0.016, { ...p, mass: 0.3 });
    expect(sim.readState()[0]).toBe(tau); // the rebuild keeps the time
    const pos = sim.readPositions(), s = shares(8000);
    let rim = Infinity;
    for (let i = s.lines + s.fill; i < s.lines + s.fill + s.ring; i++) rim = Math.min(rim, Math.hypot(pos[i * 3], pos[i * 3 + 2]));
    expect(rim).toBeCloseTo(0.6, 2); // the horizon is now at 2 × 0.3
    sim.step(0.016, { ...p, mass: 0.3, spin: 5 });
    for (const [r] of matter(sim, 0.3)) expect(r).toBeLessThan(turnRadius(5) + 1e-3);
  });
  it('saves and restores its time, and ignores a state of the wrong size', () => {
    const a = make(whiteHoleFactory, {}, 6000), b = make(whiteHoleFactory, {}, 6000);
    for (let k = 0; k < 37; k++) a.sim.step(0.016, a.p);
    b.sim.loadState(a.sim.readState());
    expect(Array.from(b.sim.readPositions())).toEqual(Array.from(a.sim.readPositions()));
    b.sim.loadState(new Float64Array([1, 2, 3]));
    b.sim.loadState(new Float64Array([NaN]));
    expect(b.sim.readState()[0]).toBe(a.sim.readState()[0]);
  });
});
