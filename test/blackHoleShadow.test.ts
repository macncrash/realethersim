import { describe, expect, it } from 'vitest';
import { B_CRIT, R_ISCO, traceRay, discFlux, shift, imageOf, lensTables, blackHoleShadowFactory } from '../src/archetypes/blackHoleShadow';
import type { ArchetypeFactory } from '../src/core/archetype';

// Black Hole Shadow (v0.3.1): each test pins a figure its Learn notes quote.

const DEG = Math.PI / 180;
const make = (f: ArchetypeFactory, params: Record<string, number>, n = f.defaultParticleCount) => {
  const p: Record<string, number> = { dt: 0.016 };
  for (const s of f.params) p[s.key] = s.default;
  return { a: f.create({ particleCount: n, seed: 1, params: { ...p, ...params, dt: 0.016 } }), p: { ...p, ...params, dt: 0.016 } };
};

describe('light near a black hole', () => {
  it('rays closer than 3√3 M fall in, and the rest escape', () => {
    let lo = 5, hi = 5.4;
    for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (traceRay(mid, undefined, 4000) < 0) lo = mid; else hi = mid; }
    expect(lo).toBeCloseTo(3 * Math.sqrt(3), 6);
    expect(B_CRIT).toBeCloseTo(5.196, 3);
  });
  it('a distant ray bends by 4M/b, Einstein\'s 1915 value, plus the known next term', () => {
    for (const b of [100, 400]) {
      const bend = traceRay(b, undefined, 900, Math.PI / 720, 8) - Math.PI;
      expect(bend / (4 / b + (15 * Math.PI) / 4 / (b * b))).toBeCloseTo(1, 2); // the term after that is 0.1% at b = 100
    }
  });
  it('the tables put a ray where they say: shoot the ray back and it reaches the point', () => {
    const out = new Float32Array(721);
    for (const [r, deg] of [[6, 30], [8, 90], [12.5, 140], [20, 170], [27, 60]]) {
      const tilt = 10 * DEG, phi = Math.acos(Math.cos(deg * DEG) / Math.cos(tilt)); // the azimuth whose angle from the line of sight is `deg`
      const direct = imageOf(r, phi, tilt, false), ghost = imageOf(r, phi, tilt, true);
      traceRay(direct.b, out); expect(1 / out[Math.round(deg * 2)]).toBeCloseTo(r, 1);
      traceRay(ghost.b, out); expect(Math.abs(1 / out[720 - Math.round(deg * 2)] - r)).toBeLessThan(0.12 * r); // rays this close to 3√3 M are very sensitive to b
    }
  });
  it('at a fixed angle, a ray with a larger impact parameter is farther out', () => {
    const { b1 } = lensTables(), NG = 361;
    for (let k = 1; k < NG; k += 7) for (let i = 1; i < 97; i++) expect(b1[i * NG + k]).toBeGreaterThan(b1[(i - 1) * NG + k]);
  });
});

describe('the disc', () => {
  it('glows from 6 M, brightest near 9.55 M, falling as r⁻³ far out', () => {
    expect(discFlux(R_ISCO)).toBe(0);
    let peak = 0, at = 0;
    for (let r = 6; r < 30; r += 0.002) if (discFlux(r) > peak) { peak = discFlux(r); at = r; }
    expect(at).toBeCloseTo(9.55, 1);
    expect(discFlux(4000) / discFlux(2000)).toBeCloseTo(1 / 8, 2);
  });
  it('face on, light from the inner edge arrives at 1/√2 of its frequency; the innermost orbit takes 92.3 M', () => {
    expect(shift(6, 0)).toBeCloseTo(Math.SQRT1_2, 12);
    expect(imageOf(6, 1.1, 90 * DEG, false).g).toBeCloseTo(Math.SQRT1_2, 4);
    expect(2 * Math.PI * 6 ** 1.5).toBeCloseTo(92.3, 1);
    // in seconds: GM☉/c³ = 4.925 µs per solar mass
    expect((92.34 * 4.925e-6 * 6.5e9) / 86400).toBeCloseTo(34.2, 0); // M87*: about 34 days
    expect((92.34 * 4.925e-6 * 4.3e6) / 60).toBeCloseTo(32.6, 0); // Sgr A*: about half an hour
  });
});

describe('the picture, from 10° above the disc', () => {
  const tilt = 10 * DEG;
  it('the far side of the disc stands up as an arch', () => {
    expect(imageOf(20, Math.PI, tilt, false).y).toBeCloseTo(11.9, 1); // a flat picture would put it at 20 sin 10° = 3.47
    expect(20 * Math.sin(tilt)).toBeCloseTo(3.47, 2);
    expect(imageOf(6, Math.PI, tilt, false).y).toBeCloseTo(6.67, 1); // the inner edge: 1.04 without bending
    expect(imageOf(20, 0, tilt, false).y).toBeCloseTo(-3.47, 1); // the near side is hardly moved
  });
  it('the side turning toward us is blueshifted and about 56 times brighter than the side turning away', () => {
    const toward = imageOf(6, -Math.PI / 2, tilt, false), away = imageOf(6, Math.PI / 2, tilt, false);
    expect(toward.x).toBeLessThan(0); // on the left
    expect(toward.g).toBeCloseTo(1.32, 2);
    expect(away.g).toBeCloseTo(0.483, 2);
    expect((toward.g / away.g) ** 4).toBeGreaterThan(53);
    expect((toward.g / away.g) ** 4).toBeLessThan(59);
  });
  it('the ghost image is a ring from about 5.3 M to 9.3 M, just outside the shadow\'s edge, and the disc hides part of it', () => {
    let lo = 99, hi = 0, blocked = 0, all = 0;
    for (let r = 6; r <= 20; r += 0.5) for (let d = 0; d < 360; d += 5) {
      const g = imageOf(r, d * DEG, tilt, true, 20); all++;
      if (g.blocked) blocked++; else { lo = Math.min(lo, g.b); hi = Math.max(hi, g.b); }
    }
    expect(lo).toBeGreaterThan(B_CRIT);
    expect(lo).toBeCloseTo(5.3, 1);
    expect(hi).toBeCloseTo(9.3, 1);
    expect(blocked / all).toBeGreaterThan(0.2);
    expect(blocked / all).toBeLessThan(0.35);
  });
  it('seen from straight above, bending still enlarges the disc a little', () => {
    const p = imageOf(6, 0.3, 90 * DEG, false);
    expect(Math.hypot(p.x, p.y)).toBeCloseTo(6.93, 1);
  });
});

describe('the sim', () => {
  const sides = (pos: Float32Array) => { let l = 0, r = 0; for (let i = 0; i < pos.length; i += 3) if (pos[i + 1] > -40) { if (pos[i] < 0) l++; else r++; } return { l, r }; };
  it('shows more of the approaching side; with beaming off the two sides match', () => {
    const { a, p } = make(blackHoleShadowFactory, {});
    for (let i = 0; i < 20; i++) a.step(0.016, p);
    const on = sides(a.readPositions());
    expect(on.l / on.r).toBeGreaterThan(2.5);
    const { a: b, p: q } = make(blackHoleShadowFactory, { physics: 1 });
    for (let i = 0; i < 20; i++) b.step(0.016, q);
    const off = sides(b.readPositions());
    expect(Math.abs(off.l / off.r - 1)).toBeLessThan(0.1);
  });
  it('without gravity it is a plain ellipse', () => {
    const { a, p } = make(blackHoleShadowFactory, { physics: 2, tilt: 30 });
    a.step(0.016, p);
    const pos = a.readPositions(), k = (a as unknown as { stats(): { scale: number } }).stats().scale;
    let maxX = 0, maxY = 0;
    for (let i = 0; i < pos.length; i += 3) { maxX = Math.max(maxX, Math.abs(pos[i] / k)); maxY = Math.max(maxY, Math.abs(pos[i + 1] / k)); }
    expect(maxX).toBeCloseTo(20, 0);
    expect(maxY).toBeCloseTo(10, 0);
  });
  it('builds and steps at every knob extreme, stays in frame, and is repeatable', () => {
    for (const tilt of [3, 10, 87]) for (const outer of [10, 30]) for (const physics of [0, 1, 2]) for (const image of [0, 1, 2]) {
      const { a, p } = make(blackHoleShadowFactory, { tilt, outer, physics, image, speed: 4 }, 45_000);
      for (let i = 0; i < 4; i++) a.step(0.016, p);
      const pos = a.readPositions(); let shown = 0, bad = 0, out = 0;
      for (let i = 0; i < pos.length; i += 3) {
        if (!Number.isFinite(pos[i] + pos[i + 1])) bad++;
        if (pos[i + 1] > -40) { shown++; if (Math.abs(pos[i]) > 1.75 || Math.abs(pos[i + 1]) > 1.05) out++; }
      }
      expect(bad).toBe(0);
      expect(out).toBe(0);
      if (!(physics === 2 && image === 2)) expect(shown).toBeGreaterThan(100); // flat space has no ghost image
    }
    const one = make(blackHoleShadowFactory, {}, 45_000), two = make(blackHoleShadowFactory, {}, 45_000);
    for (let i = 0; i < 30; i++) { one.a.step(0.016, one.p); two.a.step(0.016, two.p); }
    expect(one.a.readPositions()).toEqual(two.a.readPositions());
    const three = make(blackHoleShadowFactory, {}, 45_000);
    three.a.loadState(one.a.readState());
    expect(three.a.readPositions()).toEqual(one.a.readPositions());
  });
});
