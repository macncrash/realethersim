import { describe, expect, it } from 'vitest';
import {
  COMET, DENT_GAIN, GRID, HALF, HEIGHT_PER_UNIT, MARKS, MOON, PLANETS, SUN_CORE, YEAR_SECONDS,
  bodies, cometAt, dent, gravityWellFactory, kepler, moonOffset, orbit, planetAt, potential, shares,
} from '../src/archetypes/gravityWell';
import type { ArchetypeFactory } from '../src/core/archetype';

// Gravity Well (reworked in v0.1.111): each test pins a figure its Learn notes quote.
// Lengths are in AU. Time is in years of 365.2569 days, counted from 1 January 2000, 12:00.

const YEAR_DAYS = 365.2568983, J2000 = Date.UTC(2000, 0, 1, 12);
const when = (t: number) => J2000 + t * YEAR_DAYS * 86_400_000;
const daysFrom = (t: number, y: number, m: number, d: number) => (when(t) - Date.UTC(y, m - 1, d, 12)) / 86_400_000;
const wrap = (a: number) => { let x = a % (2 * Math.PI); if (x > Math.PI) x -= 2 * Math.PI; if (x < -Math.PI) x += 2 * Math.PI; return x; };
const lon = (k: number, t: number) => { const [x, y] = planetAt(k, t); return Math.atan2(y, x); };
/** Times (years) in [from, to] when planet k and Earth share a heliocentric longitude. */
const lineUps = (k: number, from: number, to: number) => {
  const out: number[] = [], gap = (t: number) => wrap(lon(k, t) - lon(2, t));
  for (let t = from; t < to; t += 0.001) {
    if (Math.abs(gap(t)) < 0.5 && gap(t) * gap(t + 0.001) <= 0) {
      let lo = t, hi = t + 0.001;
      for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (gap(lo) * gap(mid) <= 0) hi = mid; else lo = mid; }
      out.push(lo);
    }
  }
  return out;
};

const make = (f: ArchetypeFactory, params: Record<string, number> = {}, n = f.defaultParticleCount, seed = 1) => {
  const p: Record<string, number> = { dt: 0.016 };
  for (const s of f.params) p[s.key] = s.default;
  const all = { ...p, ...params, dt: 0.016 };
  return { sim: f.create({ particleCount: n, seed, params: all }), p: all };
};
type Sim = { readPositions(): Float32Array; particleCount: number };
/** Centre of a run of particles, as [x, height, y] with y pointing to longitude 90°. */
const centre = (sim: Sim, from: number, count: number): [number, number, number] => {
  const pos = sim.readPositions();
  let x = 0, h = 0, z = 0;
  for (let i = from; i < from + count; i++) { x += pos[i * 3]; h += pos[i * 3 + 1]; z += pos[i * 3 + 2]; }
  return [x / count, h / count, -z / count];
};
const layout = (N: number, planets: number) => {
  const s = shares(N, planets);
  const planet = (k: number) => s.grid + s.sun + k * s.planet;
  const moon = s.grid + s.sun + planets * s.planet, comet = moon + s.moon, marks = comet + s.comet;
  return { s, planet, moon, comet, marks };
};

describe('the orbits', () => {
  it('use JPL\'s mean elements for Mercury, Venus, Earth and Mars at J2000, digit for digit', () => {
    expect(PLANETS.map((p) => [p.name, p.a, p.e, p.L, p.peri])).toEqual([
      ['Mercury', 0.38709927, 0.20563593, 252.2503235, 77.45779628],
      ['Venus', 0.72333566, 0.00677672, 181.9790995, 131.60246718],
      ['Earth', 1.00000261, 0.01671123, 100.46457166, 102.93768193],
      ['Mars', 1.52371034, 0.0933941, -4.55343205, -23.94362959],
    ]);
  });
  it('give the planets their real years by Kepler\'s third law, T² = a³: 88.0, 224.7, 365.3 and 687.0 days', () => {
    const days = PLANETS.map((p) => Math.pow(p.a, 1.5) * YEAR_DAYS);
    expect(days[0]).toBeCloseTo(87.97, 2);
    expect(days[1]).toBeCloseTo(224.70, 2);
    expect(days[2]).toBeCloseTo(365.26, 2);
    expect(days[3]).toBeCloseTo(686.98, 1);
    for (let k = 0; k < 4; k++) {
      const T = Math.pow(PLANETS[k].a, 1.5), a = planetAt(k, 0.37), b = planetAt(k, 0.37 + T), half = planetAt(k, 0.37 + T / 2);
      expect(b[0]).toBeCloseTo(a[0], 9);
      expect(b[1]).toBeCloseTo(a[1], 9);
      expect(Math.hypot(half[0] - a[0], half[1] - a[1])).toBeGreaterThan(PLANETS[k].a);
    }
  });
  it('are ellipses with the Sun at one focus: Mercury swings between 0.307 and 0.467 AU, Mars between 1.381 and 1.666', () => {
    const range = (k: number) => { let lo = 9, hi = 0; const T = Math.pow(PLANETS[k].a, 1.5); for (let i = 0; i < 20_000; i++) { const [x, y] = planetAt(k, (T * i) / 20_000), r = Math.hypot(x, y); lo = Math.min(lo, r); hi = Math.max(hi, r); } return [lo, hi]; };
    expect(range(0)[0]).toBeCloseTo(0.3075, 4);
    expect(range(0)[1]).toBeCloseTo(0.4667, 4);
    expect(range(3)[0]).toBeCloseTo(1.3814, 4);
    expect(range(3)[1]).toBeCloseTo(1.6660, 4);
    expect(range(3)[1]).toBeLessThan(HALF); // Mars never leaves the sheet
    expect(range(2)[1] - range(2)[0]).toBeCloseTo(2 * PLANETS[2].a * PLANETS[2].e, 5); // Earth: 0.033 AU nearer in January than July
    for (let k = 0; k < 4; k++) { // sum of distances to the two foci is 2a everywhere
      const p = PLANETS[k], fx = -2 * p.a * p.e * Math.cos((p.peri * Math.PI) / 180), fy = -2 * p.a * p.e * Math.sin((p.peri * Math.PI) / 180);
      for (const t of [0, 0.1, 0.33, 0.9, 1.7]) { const [x, y] = planetAt(k, t); expect(Math.hypot(x, y) + Math.hypot(x - fx, y - fy)).toBeCloseTo(2 * p.a, 10); }
    }
  });
  it('sweep equal areas in equal times (Kepler\'s second law), for the planets and the comet', () => {
    const areas = (at: (t: number) => [number, number], T: number) => { const out: number[] = []; for (let i = 0; i < 400; i++) { const a = at((T * i) / 400), b = at((T * (i + 1e-4)) / 400); out.push(Math.abs(a[0] * b[1] - a[1] * b[0])); } return out; };
    for (const [at, T] of [[(t: number) => planetAt(0, t), Math.pow(PLANETS[0].a, 1.5)], [(t: number) => planetAt(3, t), Math.pow(PLANETS[3].a, 1.5)], [(t: number) => cometAt(0.65, t), 1]] as const) {
      const a = areas(at, T);
      expect(Math.max(...a) / Math.min(...a)).toBeCloseTo(1, 5);
    }
  });
  it('turn the same way as the real planets: anticlockwise seen from the north', () => {
    for (let k = 0; k < 4; k++) expect(wrap(lon(k, 0.01) - lon(k, 0))).toBeGreaterThan(0);
  });
  it('solve Kepler\'s equation to machine accuracy', () => {
    for (const e of [0, 0.0167, 0.2056, 0.65]) for (const M of [-7, -1, 0, 0.3, 3.1, 3.2, 5.9, 40]) {
      const E = kepler(M, e);
      expect(wrap(E - e * Math.sin(E) - M)).toBeCloseTo(0, 12);
    }
    expect(orbit(1, 0, 0, 90, 0)[1]).toBeCloseTo(1, 12);
  });
});

describe('the real sky', () => {
  it('starts on 1 January 2000 with Earth three days short of its nearest point to the Sun (0.983 AU)', () => {
    let best = [9, 0];
    for (let t = -0.05; t < 0.05; t += 0.00002) { const [x, y] = planetAt(2, t), r = Math.hypot(x, y); if (r < best[0]) best = [r, t]; }
    expect(best[0]).toBeCloseTo(0.9833, 4);
    expect(Math.abs(daysFrom(best[1], 2000, 1, 3))).toBeLessThan(1.5); // the real perihelion was on 3 January 2000
  });
  it('lines Earth up with Mars on the real opposition dates: 28 August 2003, 27 July 2018, 13 October 2020', () => {
    const ups = lineUps(3, 0, 21.5);
    const near = (y: number, m: number, d: number) => Math.min(...ups.map((t) => Math.abs(daysFrom(t, y, m, d))));
    expect(near(2003, 8, 28)).toBeLessThan(1);
    expect(near(2018, 7, 27)).toBeLessThan(1);
    expect(near(2020, 10, 13)).toBeLessThan(1);
    expect(ups.length).toBe(10);
    expect(1 / (1 - 1 / Math.pow(PLANETS[3].a, 1.5))).toBeCloseTo(2.135, 3); // on average one every 2.135 years
    expect(Math.abs((ups[9] - ups[0]) / 9 - 2.135)).toBeLessThan(0.02);
  });
  it('puts Mars 0.371 AU from Earth in August 2003, the closest of those line-ups', () => {
    const gaps = lineUps(3, 0, 21.5).map((t) => { const e = planetAt(2, t), m = planetAt(3, t); return Math.hypot(m[0] - e[0], m[1] - e[1]); });
    expect(Math.min(...gaps)).toBe(gaps[1]);
    expect(gaps[1]).toBeCloseTo(0.371, 3);
    expect(Math.max(...gaps)).toBeCloseTo(0.673, 3); // March 2012: nearly twice as far
  });
  it('passes Venus between Earth and the Sun on the dates of its two transits: 8 June 2004 and 6 June 2012', () => {
    const ups = lineUps(1, 0, 13);
    const near = (y: number, m: number, d: number) => Math.min(...ups.map((t) => Math.abs(daysFrom(t, y, m, d))));
    expect(near(2004, 6, 8)).toBeLessThan(1);
    expect(near(2012, 6, 6)).toBeLessThan(1);
    expect((ups[ups.length - 1] - ups[0]) / (ups.length - 1)).toBeCloseTo(1.599, 2); // every 584 days
  });
  it('gives the Moon its real month: 13.37 laps of Earth a year, drawn 0.14 AU out (really 0.00257)', () => {
    expect(1 / MOON.month).toBeCloseTo(13.37, 2);
    const a = moonOffset(0.2), b = moonOffset(0.2 + MOON.month), half = moonOffset(0.2 + MOON.month / 2);
    expect(b[0]).toBeCloseTo(a[0], 9);
    expect(half[0]).toBeCloseTo(-a[0], 9);
    expect(Math.hypot(a[0], a[1])).toBeCloseTo(0.14, 12);
    expect(MOON.drawnAt / 0.00257).toBeCloseTo(54.5, 0);
  });
});

describe('the comet', () => {
  it('takes exactly one year however squashed its orbit is (the year depends only on the long axis)', () => {
    expect(COMET.a).toBe(1);
    for (const e of [0, 0.3, 0.6, 0.65]) for (const t of [0.1, 0.77]) {
      const a = cometAt(e, t), b = cometAt(e, t + 1);
      expect(b[0]).toBeCloseTo(a[0], 10);
      expect(b[1]).toBeCloseTo(a[1], 10);
    }
  });
  it('at 0.6 comes within 0.4 AU of the Sun, goes out to 1.6, and moves four times faster at the near end', () => {
    const e = 0.6, speed = (t: number) => { const a = cometAt(e, t - 1e-6), b = cometAt(e, t + 1e-6); return Math.hypot(b[0] - a[0], b[1] - a[1]) / 2e-6; };
    const far = cometAt(e, 0), near = cometAt(e, 0.5);
    expect(Math.hypot(far[0], far[1])).toBeCloseTo(1.6, 9); // it starts at its far point
    expect(Math.hypot(near[0], near[1])).toBeCloseTo(0.4, 9);
    expect(speed(0.5) / speed(0)).toBeCloseTo(4, 4); // (1 + e) / (1 − e)
    expect(Math.atan2(near[1], near[0])).toBeCloseTo((COMET.peri * Math.PI) / 180, 9);
    for (const t of [0, 0.2, 0.41, 0.5, 0.8]) { // vis-viva, in AU and years: v² = 4π²(2/r − 1/a)
      const [x, y] = cometAt(e, t);
      expect(speed(t) ** 2).toBeCloseTo(4 * Math.PI ** 2 * (2 / Math.hypot(x, y) - 1), 3);
    }
  });
  it('spends 1/2 + e/π of its year beyond 1 AU: 69% at 0.6, so 24 of its 36 equal-time marks lie out there', () => {
    const share = (e: number) => { let n = 0; for (let i = 0; i < 100_000; i++) { const [x, y] = cometAt(e, (i + 0.5) / 100_000); if (Math.hypot(x, y) > 1) n++; } return n / 100_000; };
    expect(share(0.6)).toBeCloseTo(0.5 + 0.6 / Math.PI, 4);
    expect(share(0.6)).toBeCloseTo(0.691, 3);
    expect(share(0.3)).toBeCloseTo(0.5 + 0.3 / Math.PI, 4);
    let out = 0;
    for (let j = 0; j < MARKS; j++) { const [x, y] = cometAt(0.6, (j + 0.5) / MARKS); if (Math.hypot(x, y) > 1) out++; }
    expect(MARKS).toBe(36);
    expect(out).toBe(24);
  });
  it('stays on the sheet and outside the Sun\'s core at every setting', () => {
    for (const e of [0, 0.65]) for (let i = 0; i < 1000; i++) {
      const [x, y] = cometAt(e, i / 1000);
      expect(Math.max(Math.abs(x), Math.abs(y))).toBeLessThan(HALF);
      expect(Math.hypot(x, y)).toBeGreaterThan(SUN_CORE);
    }
  });
});

describe('the sheet', () => {
  it('is −GM/d outside a body\'s core: twice as far, half as deep', () => {
    for (const d of [0.25, 0.4, 1, 1.5]) {
      expect(dent(1, SUN_CORE, d * d)).toBeCloseTo(-1 / d, 12);
      expect(dent(1, SUN_CORE, 4 * d * d) / dent(1, SUN_CORE, d * d)).toBeCloseTo(0.5, 12);
    }
  });
  it('inside a core is the potential of an evenly filled ball: joins smoothly, and is 1.5 times deeper at the centre than at the edge', () => {
    const R = SUN_CORE, h = 1e-6;
    expect(dent(1, R, (R - h) ** 2)).toBeCloseTo(dent(1, R, (R + h) ** 2), 4);
    const slopeIn = (dent(1, R, (R - h) ** 2) - dent(1, R, (R - 2 * h) ** 2)) / h, slopeOut = (dent(1, R, (R + 2 * h) ** 2) - dent(1, R, (R + h) ** 2)) / h;
    expect(slopeIn).toBeCloseTo(slopeOut, 3);
    expect(slopeOut).toBeCloseTo(1 / (R * R), 3); // the pull at the edge
    expect(dent(1, R, 0) / dent(1, R, R * R)).toBeCloseTo(1.5, 12);
    expect(dent(1, R, 0)).toBeCloseTo(-6, 12);
  });
  it('dents for the planets in their real mass ratios, all multiplied by 50,000: Earth 0.150, Venus 0.122, Mars 0.016, Mercury 0.008 of the Sun', () => {
    const b = bodies(4, 0);
    expect(DENT_GAIN).toBe(50_000);
    expect(b.length).toBe(6); // Sun, four planets, Moon
    expect(b[0].mu).toBe(1);
    expect(b[3].mu).toBeCloseTo(0.150, 3);
    expect(b[2].mu).toBeCloseTo(0.122, 3);
    expect(b[4].mu).toBeCloseTo(0.0161, 4);
    expect(b[1].mu).toBeCloseTo(0.0083, 4);
    expect(b[3].mu / b[5].mu).toBeCloseTo(81.3, 1); // the Moon's dent is 81 times weaker than Earth's
    expect(b[2].mu / b[3].mu).toBeCloseTo(0.815, 3);
    expect(PLANETS[2].mass * 1e6).toBeCloseTo(3.0, 1); // Earth really is 3 millionths of the Sun
    expect(bodies(2, 0).length).toBe(3); // no Earth, no Moon
  });
  it('is what the sim draws: every sheet point sits at the summed potential of the bodies where they are now', () => {
    for (const [planets, depth, steps] of [[4, 0.55, 90], [3, 1.2, 10], [2, 0.2, 300]]) {
      const { sim, p } = make(gravityWellFactory, { planets, depth }, 30_000);
      for (let k = 0; k < steps; k++) sim.step(0.016, p);
      const t = sim.readState()[0], list = bodies(planets, t), pos = sim.readPositions(), s = shares(30_000, planets);
      expect(t).toBeCloseTo((steps * 0.016) / YEAR_SECONDS, 12);
      for (let i = 0; i < s.grid; i += 7) {
        const want = potential(pos[i * 3], -pos[i * 3 + 2], list) * depth * HEIGHT_PER_UNIT;
        expect(pos[i * 3 + 1]).toBeCloseTo(want, 4);
        expect(Math.max(Math.abs(pos[i * 3]), Math.abs(pos[i * 3 + 2]))).toBeLessThanOrEqual(HALF);
      }
    }
  });
  it('has grid lines 0.2 AU apart', () => {
    const { sim } = make(gravityWellFactory, {}, 30_000);
    const pos = sim.readPositions(), col = sim.readColors()!, s = shares(30_000, 4);
    let bright = 0;
    for (let i = 0; i < s.grid; i++) {
      if (col[i * 3 + 2] < 0.4) continue;
      const off = (v: number) => Math.abs(v / GRID - Math.round(v / GRID)) * GRID;
      expect(Math.min(off(pos[i * 3]), off(pos[i * 3 + 2]))).toBeLessThan(0.03);
      bright++;
    }
    expect(bright).toBeGreaterThan(2000);
  });
});

describe('the picture', () => {
  it('puts each planet, the Moon, the comet and its marks where the orbits say, resting in their dents', () => {
    const N = 60_000, { sim, p } = make(gravityWellFactory, {}, N), L = layout(N, 4);
    for (let k = 0; k < 137; k++) sim.step(0.016, p);
    const t = sim.readState()[0];
    for (let k = 0; k < 4; k++) {
      const [x, h, y] = centre(sim, L.planet(k), L.s.planet), want = planetAt(k, t);
      expect(x).toBeCloseTo(want[0], 2);
      expect(y).toBeCloseTo(want[1], 2);
      expect(h).toBeLessThan(potential(want[0] + 0.3, want[1], bodies(4, t).slice(0, 1)) * 0.55 * HEIGHT_PER_UNIT + 0.2); // down in the well
    }
    const earth = planetAt(2, t), off = moonOffset(t), moon = centre(sim, L.moon, L.s.moon);
    expect(moon[0]).toBeCloseTo(earth[0] + off[0], 2);
    expect(moon[2]).toBeCloseTo(earth[1] + off[1], 2);
    const comet = centre(sim, L.comet, L.s.comet), cWant = cometAt(0.6, t);
    expect(comet[0]).toBeCloseTo(cWant[0], 2);
    expect(comet[2]).toBeCloseTo(cWant[1], 2);
    const per = L.s.marks / MARKS;
    expect(per).toBeGreaterThanOrEqual(20);
    for (let j = 0; j < MARKS; j++) {
      const m = centre(sim, L.marks + j * per, per), want = cometAt(0.6, (j + 0.5) / MARKS);
      expect(m[0]).toBeCloseTo(want[0], 2);
      expect(m[2]).toBeCloseTo(want[1], 2);
    }
    const sun = centre(sim, L.s.grid, L.s.sun);
    expect(Math.hypot(sun[0], sun[2])).toBeLessThan(0.005);
  });
  it('runs at ten seconds a year, scaled by the speed knob, and never jumps when the knob moves', () => {
    const { sim, p } = make(gravityWellFactory, {}, 20_000), L = layout(20_000, 4);
    for (let k = 0; k < 625; k++) sim.step(0.016, p);
    expect(sim.readState()[0]).toBeCloseTo(1, 9); // ten seconds: one year
    const before = centre(sim, L.planet(0), L.s.planet);
    sim.step(1e-6, { ...p, speed: 3 });
    const after = centre(sim, L.planet(0), L.s.planet);
    expect(Math.hypot(after[0] - before[0], after[2] - before[2])).toBeLessThan(1e-4);
    expect(gravityWellFactory.clock).toEqual({ scale: 0.1, unit: 'yr' });
    for (let k = 0; k < 100; k++) sim.step(0.016, { ...p, speed: 3 });
    expect(sim.readState()[0]).toBeCloseTo(1 + 1e-7 * 3 + 0.48, 6);
  });
  it('treats sheet depth as drawing only: heights scale, nothing moves sideways', () => {
    const a = make(gravityWellFactory, { depth: 0.3 }, 20_000), b = make(gravityWellFactory, { depth: 0.9 }, 20_000);
    for (let k = 0; k < 50; k++) { a.sim.step(0.016, a.p); b.sim.step(0.016, b.p); }
    const pa = a.sim.readPositions(), pb = b.sim.readPositions(), s = shares(20_000, 4);
    for (let i = 0; i < 20_000; i += 3) { expect(pb[i * 3]).toBe(pa[i * 3]); expect(pb[i * 3 + 2]).toBe(pa[i * 3 + 2]); }
    for (let i = 0; i < s.grid; i += 11) expect(pb[i * 3 + 1] / pa[i * 3 + 1]).toBeCloseTo(3, 4);
  });
  it('follows the comet knob while running: at 0 the comet shares Earth\'s distance, at 0.65 its marks reach 1.65 AU', () => {
    const N = 20_000, { sim, p } = make(gravityWellFactory, {}, N), L = layout(N, 4), per = L.s.marks / MARKS;
    const reach = () => { let lo = 9, hi = 0; for (let j = 0; j < MARKS; j++) { const m = centre(sim, L.marks + j * per, per), r = Math.hypot(m[0], m[2]); lo = Math.min(lo, r); hi = Math.max(hi, r); } return [lo, hi]; };
    sim.step(0.016, { ...p, comet: 0 });
    expect(reach()[0]).toBeCloseTo(1, 2);
    expect(reach()[1]).toBeCloseTo(1, 2);
    sim.step(0.016, { ...p, comet: 0.65 });
    expect(reach()[1]).toBeCloseTo(1.65, 2);
    expect(reach()[0]).toBeCloseTo(0.35, 1);
    sim.step(0.016, { ...p, comet: 5 }); // out of range: held at 0.65
    expect(reach()[1]).toBeCloseTo(1.65, 2);
  });
  it('with fewer planets drops Mars, then Earth and its Moon', () => {
    const N = 20_000;
    for (const planets of [2, 3, 4]) {
      const { sim, p } = make(gravityWellFactory, { planets }, N), L = layout(N, planets);
      sim.step(0.016, p);
      const s = L.s;
      expect(s.grid + s.sun + s.planet * planets + s.moon + s.comet + s.marks).toBe(N);
      const moon = centre(sim, L.moon, s.moon);
      if (planets < 3) expect(moon[1]).toBe(-46); else expect(moon[1]).toBeGreaterThan(-2);
    }
    const { sim, p } = make(gravityWellFactory, {}, N);
    sim.step(0.016, p);
    const t = sim.readState()[0];
    sim.step(0.016, { ...p, planets: 2 }); // rebuilds, keeps the date
    expect(sim.readState()[0]).toBe(t);
    expect(make(gravityWellFactory, { planets: 9 }, N).sim.particleCount).toBe(N); // out of range: held at 4
  });
  it('builds and steps at the ends of every knob without a bad number, and is repeatable', () => {
    const f = gravityWellFactory;
    for (let mask = 0; mask < 1 << f.params.length; mask++) {
      const params: Record<string, number> = {};
      f.params.forEach((s, k) => { params[s.key] = (mask >> k) & 1 ? s.max : s.min; });
      const { sim, p } = make(f, params, 3000);
      for (let k = 0; k < 5; k++) sim.step(0.016, p);
      const pos = sim.readPositions(), col = sim.readColors()!;
      for (let i = 0; i < pos.length; i++) { expect(Number.isFinite(pos[i])).toBe(true); expect(Number.isFinite(col[i])).toBe(true); }
    }
    const one = make(f, {}, 6000, 7), two = make(f, {}, 6000, 7), other = make(f, {}, 6000, 8);
    for (let k = 0; k < 20; k++) { one.sim.step(0.016, one.p); two.sim.step(0.016, two.p); other.sim.step(0.016, other.p); }
    expect(Array.from(one.sim.readPositions())).toEqual(Array.from(two.sim.readPositions()));
    expect(Array.from(one.sim.readPositions())).not.toEqual(Array.from(other.sim.readPositions()));
    expect(make(f, {}, 10).sim.particleCount).toBe(256);
  });
  it('saves and restores its date, and ignores a state of the wrong size', () => {
    const a = make(gravityWellFactory, {}, 6000), b = make(gravityWellFactory, {}, 6000);
    for (let k = 0; k < 37; k++) a.sim.step(0.016, a.p);
    b.sim.loadState(a.sim.readState());
    expect(Array.from(b.sim.readPositions())).toEqual(Array.from(a.sim.readPositions()));
    b.sim.loadState(new Float64Array([1, 2]));
    b.sim.loadState(new Float64Array([Infinity]));
    expect(b.sim.readState()[0]).toBe(a.sim.readState()[0]);
  });
});
