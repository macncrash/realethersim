import { describe, expect, it } from 'vitest';
import {
  Cosmology, ExpansionHistory, flatLCDM, cosmologyFromKnobs, expandingUniverseFactory,
  HUBBLE_TIME_GYR, OMEGA_R_H2, MAP, COLOURS,
} from '../src/archetypes/expandingUniverse';
import type { Archetype, ArchetypeFactory } from '../src/core/archetype';

// Expanding Universe (Horizons): every number its Learn notes quote is pinned here, with the closed forms the
// integration is held to. Distances in Gly, times in Gyr, c = 1.

const make = (f: ArchetypeFactory, params: Record<string, number> = {}, n = f.defaultParticleCount) => {
  const p: Record<string, number> = { dt: 0.016 };
  for (const s of f.params) p[s.key] = s.default;
  return { sim: f.create({ particleCount: n, seed: 1, params: { ...p, ...params, dt: 0.016 } }), p: { ...p, ...params, dt: 0.016 } };
};
const finite = (a: Float32Array) => a.every((x) => Number.isFinite(x));
const rel = (x: number, y: number) => Math.abs(x / y - 1);
const H0 = 67.4, planck = () => cosmologyFromKnobs(67.4, 0.315, 0.685);

describe('units and radiation', () => {
  it('1/(km/s/Mpc) is 977.79 Gyr, so c/H0 = 14.51 Gly for H0 = 67.4', () => {
    const mpcKm = 3.0856775814913673e19, gyrS = 365.25 * 86400 * 1e9;
    expect(rel(HUBBLE_TIME_GYR, mpcKm / gyrS)).toBeLessThan(1e-12);
    expect(HUBBLE_TIME_GYR / H0).toBeCloseTo(14.507, 3);
  });
  it('Ωr h² = 4.184e-5 follows from a 2.7255 K sky and three massless neutrino species', () => {
    const G = 6.6743e-11, c = 299792458, sigma = 5.670374419e-8, H = 100e3 / 3.0856775814913673e22; // 100 km/s/Mpc in 1/s
    const photons = ((4 * sigma * 2.7255 ** 4) / c ** 3) / ((3 * H * H) / (8 * Math.PI * G));
    expect(photons).toBeCloseTo(2.473e-5, 8);
    expect(rel(photons * (1 + 3.046 * (7 / 8) * Math.pow(4 / 11, 4 / 3)), OMEGA_R_H2)).toBeLessThan(2e-4);
  });
  it('the default knobs are flat ΛCDM: Ωm = 0.315, Ωr = 9.2e-5, ΩΛ = 1 − Ωm − Ωr', () => {
    const c = planck(), f = flatLCDM(67.4, 0.315);
    expect(c.Ok).toBe(0);
    expect(c.Or).toBeCloseTo(9.21e-5, 7);
    expect(c.Om).toBe(0.315);
    expect(c.OL).toBeCloseTo(1 - 0.315 - c.Or, 12);
    expect(c.OL).toBeCloseTo(f.OL, 12);
    expect(c.fate).toBe('expands');
  });
});

describe('limiting cases, against closed forms', () => {
  it('Einstein–de Sitter: a ∝ t^(2/3), age = 2/(3 H0), particle horizon = 2c/H0 = 3ct, no event horizon', () => {
    const c = new Cosmology(H0, 1, 0, 0), tH = HUBBLE_TIME_GYR / H0;
    expect(rel(c.age(1), (2 / 3) * tH)).toBeLessThan(1e-9);
    expect(c.age(1)).toBeCloseTo(9.67, 2);
    for (const a of [0.01, 0.25, 3, 40]) expect(rel(c.age(a) / c.age(1), Math.pow(a, 1.5))).toBeLessThan(1e-9);
    expect(rel(c.particleHorizon(1), 2 * tH)).toBeLessThan(1e-9);
    expect(rel(c.particleHorizon(1), 3 * c.age(1))).toBeLessThan(1e-9);
    expect(c.eventHorizon(1)).toBe(Infinity);
    for (const a of [1e2, 1e4]) expect(rel(c.eta(a), 2 * tH * Math.sqrt(a))).toBeLessThan(1e-9); // light's reach grows without limit
    expect(rel(c.hubbleRadius(0.3), 1.5 * c.age(0.3))).toBeLessThan(1e-9); // c/H = 3ct/2
    // light sent at us today from three Hubble radii away (receding at 3c) arrives when a = (5/2)², having peaked on the Hubble sphere at a = (5/3)²
    expect(c.recession(1, 3 * tH)).toBeCloseTo(3, 12);
    expect(rel(c.arrival(1, 3 * tH), 6.25)).toBeLessThan(1e-9);
    expect(rel(c.photonDistance(1, 3 * tH, 25 / 9), c.hubbleRadius(25 / 9))).toBeLessThan(1e-9);
    expect(c.photonDistance(1, 3 * tH, 25 / 9) / tH).toBeCloseTo(125 / 27, 9);
  });
  it('de Sitter: exponential expansion, and an event horizon fixed at c/H', () => {
    const c = new Cosmology(H0, 0, 1, 0), tH = HUBBLE_TIME_GYR / H0;
    for (const [a1, a2] of [[1, Math.E], [0.01, 5], [3, 3000]]) expect(rel(c.time(a1, a2), tH * Math.log(a2 / a1))).toBeLessThan(1e-12);
    for (const a of [1e-3, 0.1, 1, 7, 1e3]) { expect(rel(c.eventHorizon(a), tH)).toBeLessThan(1e-10); expect(rel(c.hubbleRadius(a), tH)).toBeLessThan(1e-12); }
    expect(c.age(1)).toBe(Infinity); // no beginning
    expect(c.eta(1)).toBe(Infinity); // and no particle horizon
    expect(c.arrival(1, 0.999 * tH)).toBeLessThan(Infinity);
    expect(c.arrival(1, 1.001 * tH)).toBe(Infinity);
  });
  it('radiation only: a ∝ t^(1/2), age = 1/(2 H0), particle horizon = c/H0 = 2ct', () => {
    const c = new Cosmology(H0, 0, 0, 1), tH = HUBBLE_TIME_GYR / H0;
    expect(rel(c.age(1), tH / 2)).toBeLessThan(1e-9);
    expect(rel(c.age(0.25) / c.age(1), 1 / 16)).toBeLessThan(1e-9);
    expect(rel(c.particleHorizon(1), tH)).toBeLessThan(1e-9);
  });
  it('empty (Milne): a ∝ t, age = 1/H0', () => {
    const c = new Cosmology(H0, 0, 0, 0);
    expect(c.Ok).toBe(1);
    expect(rel(c.age(1), HUBBLE_TIME_GYR / H0)).toBeLessThan(1e-9);
    expect(rel(c.age(0.2) / c.age(1), 0.2)).toBeLessThan(1e-9);
  });
  it('flat matter + Λ: age = (2 / 3√ΩΛ) asinh √(ΩΛ/Ωm) / H0', () => {
    for (const om of [0.1, 0.315, 0.7]) {
      const c = new Cosmology(H0, om, 1 - om, 0);
      expect(rel(c.age(1), ((2 / (3 * Math.sqrt(1 - om))) * Math.asinh(Math.sqrt((1 - om) / om)) * HUBBLE_TIME_GYR) / H0)).toBeLessThan(1e-9);
    }
  });
  it('matter + radiation: η = (2c/H0Ωm)(√(Ωm a + Ωr) − √Ωr) and the matching age', () => {
    const om = 0.9999, or = 1e-4, c = new Cosmology(H0, om, 0, or), tH = c.tH;
    for (const a of [1e-6, 1e-4, 0.01, 1]) {
      expect(rel(c.eta(a), ((2 * tH) / om) * (Math.sqrt(om * a + or) - Math.sqrt(or)))).toBeLessThan(1e-8);
      expect(rel(c.age(a), ((2 * tH) / (3 * om * om)) * ((om * a - 2 * or) * Math.sqrt(om * a + or) + 2 * Math.pow(or, 1.5)))).toBeLessThan(1e-6);
    }
  });
  it('the pieces add up: time and light travel between two epochs, event horizon either side of today', () => {
    const c = planck();
    expect(rel(c.time(0.2, 1), c.age(1) - c.age(0.2))).toBeLessThan(1e-9);
    expect(rel(c.lightTravel(0.2, 1), c.eta(1) - c.eta(0.2))).toBeLessThan(1e-9);
    expect(rel(c.etaAhead(0.3), c.etaAhead(1) + c.eta(1) - c.eta(0.3))).toBeLessThan(1e-9);
    expect(rel(c.etaAhead(1) - c.etaAhead(4), c.eta(4) - c.eta(1))).toBeLessThan(1e-9);
  });
  it('knows which universes are out of range', () => {
    expect(new Cosmology(H0, 2, 0, 0).fate).toBe('recollapses');
    expect(new Cosmology(H0, 0.3, -0.1, 0).fate).toBe('recollapses');
    expect(new Cosmology(H0, 0.1, 1.5, 0).fate).toBe('noBigBang');
    expect(new Cosmology(H0, 0.3, 0, 0).fate).toBe('expands');
    // the corners of the knobs' range all expand for ever
    for (const om of [0.05, 0.315, 1]) for (const ol of [0, 0.005, 0.685, 1]) for (const h of [50, 90]) {
      const c = cosmologyFromKnobs(h, om, ol);
      expect(c.fate).toBe('expands');
      expect(c.Ok).toBeCloseTo(1 - om - ol, 9); // curvature is what the two knobs say
    }
  });
});

describe('Planck 2018 universe: H0 = 67.4, Ωm = 0.315, flat', () => {
  const c = planck();
  it('age 13.79 Gyr (the Planck 2018 estimate is 13.787 ± 0.020)', () => {
    expect(c.age(1)).toBeCloseTo(13.791, 3);
    expect(Math.abs(c.age(1) - 13.787)).toBeLessThan(0.02);
  });
  it('Hubble radius 14.51 Gly, particle horizon 46.13 Gly, event horizon 16.68 Gly', () => {
    expect(c.hubbleRadius(1)).toBeCloseTo(14.507, 3);
    expect(c.particleHorizon(1)).toBeCloseTo(46.133, 3);
    expect(c.eventHorizon(1)).toBeCloseTo(16.679, 3);
  });
  it('the Hubble sphere and the event horizon both end at c/(H0 √ΩΛ) = 17.53 Gly; light ever covers 62.81 Gly comoving', () => {
    expect(c.tH / Math.sqrt(c.OL)).toBeCloseTo(17.53, 2);
    expect(rel(c.hubbleRadius(1e4), c.tH / Math.sqrt(c.OL))).toBeLessThan(1e-9);
    expect(rel(c.eventHorizon(1e4), c.tH / Math.sqrt(c.OL))).toBeLessThan(1e-4);
    expect(c.eta(1) + c.etaAhead(1)).toBeCloseTo(62.812, 3);
  });
  it('leaving radiation out moves the particle horizon by 2% (to 47.0) and the age and event horizon hardly at all', () => {
    const n = new Cosmology(67.4, 0.315, 0.685, 0);
    expect(n.particleHorizon(1)).toBeCloseTo(47.006, 3);
    expect(n.age(1)).toBeCloseTo(13.796, 3);
    expect(n.eventHorizon(1)).toBeCloseTo(16.678, 3);
  });
  it('recession today: 3.18c at the particle horizon, 1.15c at the event horizon, c at redshift 1.48; the event horizon is at redshift 1.87', () => {
    expect(c.recession(1, c.particleHorizon(1))).toBeCloseTo(3.18, 2);
    expect(c.recession(1, c.eventHorizon(1))).toBeCloseTo(1.15, 2);
    expect(1 / c.scaleAtDistance(c.hubbleRadius(1)) - 1).toBeCloseTo(1.482, 2);
    expect(1 / c.scaleAtDistance(c.eventHorizon(1)) - 1).toBeCloseTo(1.87, 2);
  });
  it('the microwave background (redshift 1090): sent from 41 million light years away, from gas receding at 66c; that gas is now 45.2 Gly away, receding at 3.1c', () => {
    const a = 1 / 1091, chi = c.eta(1) - c.eta(a);
    expect(chi).toBeCloseTo(45.22, 2);
    expect(chi * a * 1000).toBeCloseTo(41.4, 1);
    expect(c.recession(a, chi * a)).toBeCloseTo(66.4, 1);
    expect(c.recession(1, chi)).toBeCloseTo(3.12, 2);
    expect(c.age(a) * 1e6).toBeCloseTo(371, 0); // 371 thousand years after the Big Bang
  });
  it('deceleration ends at a = (Ωm/2ΩΛ)^(1/3) = 0.61, 7.7 Gyr after the Big Bang; the comoving Hubble radius peaks there at 16.5 Gly', () => {
    const a = Math.cbrt(c.Om / (2 * c.OL));
    expect(a).toBeCloseTo(0.613, 3);
    expect(c.age(a)).toBeCloseTo(7.69, 2);
    let top = 0, at = 0;
    for (let x = 0.2; x < 1.5; x += 1e-4) { const r = c.hubbleRadius(x) / x; if (r > top) { top = r; at = x; } }
    expect(top).toBeCloseTo(16.52, 2); // galaxies now farther than this have receded faster than light at every moment
    expect(at).toBeCloseTo(a, 2);
    expect(top).toBeLessThan(c.particleHorizon(1)); // and we see many of them
  });
});

describe('Davis and Lineweaver (2004), their parameters: Ωm = 0.3, ΩΛ = 0.7, H0 = 70, no radiation', () => {
  const c = new Cosmology(70, 0.3, 0.7, 0);
  it('reproduces the figures they quote: 13.5 Gyr, 46 Glyr, superluminal beyond z ≈ 1.46, event horizon at z ≈ 1.8', () => {
    expect(c.age(1)).toBeCloseTo(13.47, 2);
    expect(c.particleHorizon(1)).toBeCloseTo(46.17, 2);
    expect(c.eventHorizon(1)).toBeCloseTo(15.93, 2);
    expect(1 / c.scaleAtDistance(c.hubbleRadius(1)) - 1).toBeCloseTo(1.457, 2);
    expect(1 / c.scaleAtDistance(c.eventHorizon(1)) - 1).toBeCloseTo(1.805, 2);
  });
  it('and their microwave-background speeds: 58c at emission (taking z = 1100), 3.2c now', () => {
    const a = 1 / 1101, chi = c.eta(1) - c.eta(a);
    expect(Math.abs(c.recession(a, chi * a) - 58.1)).toBeLessThan(0.2);
    expect(c.recession(1, chi)).toBeCloseTo(3.2, 1);
  });
});

describe('the widely quoted 46.5 Gly, from older parameters: H0 = 71, Ωm = 0.27, Ωr = 8.25e-5, flat', () => {
  const c = new Cosmology(71, 0.27, 0.73 - 8.25e-5, 8.25e-5), GPC = 3.2615638; // Gly per Gpc
  it('gives a particle horizon of 14.28 Gpc (46.6 Gly), a Hubble radius of 4.22 Gpc and an ultimate reach of 19.0 Gpc (62 Gly)', () => {
    expect(c.particleHorizon(1) / GPC).toBeCloseTo(14.283, 3);
    expect(rel(c.particleHorizon(1) / GPC, 14.26)).toBeLessThan(0.002); // the figure usually quoted
    expect(c.tH / GPC).toBeCloseTo(4.222, 3);
    expect((c.eta(1) + c.etaAhead(1)) / GPC).toBeCloseTo(19.03, 2);
    expect(c.eventHorizon(1)).toBeCloseTo(15.47, 2);
    // so the 0.8% between that 46.5 and this sim's 46.1 is the change of parameters, not the method
    expect(rel(planck().particleHorizon(1), 46.5)).toBeLessThan(0.01);
  });
});

describe('light aimed at us', () => {
  const c = planck();
  it('today’s light cone is a teardrop: widest, 5.85 Gly, 4.05 Gyr after the Big Bang (z = 1.59), where it crosses the Hubble sphere', () => {
    const D = (a: number) => a * (c.eta(1) - c.eta(a)); // proper distance, at scale factor a, of the light arriving today
    let lo = 0.05, hi = 0.95;
    for (let i = 0; i < 80; i++) { const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3; if (D(m1) < D(m2)) lo = m1; else hi = m2; }
    const a = 0.5 * (lo + hi);
    expect(D(a)).toBeCloseTo(5.851, 3);
    expect(c.age(a)).toBeCloseTo(4.05, 2);
    expect(1 / a - 1).toBeCloseTo(1.59, 2);
    expect(rel(D(a), c.hubbleRadius(a))).toBeLessThan(1e-6);
    expect(D(1e-6)).toBeLessThan(0.001); // and it began at no distance at all
  });
  it('from outside the Hubble sphere but inside the event horizon: carried away first, then it arrives', () => {
    const a0 = 0.3, dH = c.hubbleRadius(a0), dE = c.eventHorizon(a0), d = 0.5 * (dH + dE);
    expect(c.age(a0)).toBeCloseTo(2.8, 2);
    expect(dH).toBeCloseTo(4.13, 2);
    expect(dE).toBeCloseTo(10.64, 2);
    expect(c.recession(a0, d)).toBeCloseTo(1.79, 2); // its source recedes at 1.79c
    expect(c.photonDistance(a0, d, a0 * 1.01)).toBeGreaterThan(d); // and the light itself moves away from us
    let top = 0, at = a0;
    for (let a = a0; a < 2; a *= 1.0005) { const x = c.photonDistance(a0, d, a); if (x > top) { top = x; at = a; } }
    expect(top).toBeCloseTo(8.46, 2); // from 7.39 out to 8.46 Gly
    expect(d).toBeCloseTo(7.39, 2);
    expect(rel(top, c.hubbleRadius(at))).toBeLessThan(1e-3); // it turns round on the Hubble sphere
    expect(c.age(at)).toBeCloseTo(6.15, 1);
    const arrives = c.arrival(a0, d);
    expect(c.age(arrives)).toBeCloseTo(21.1, 1); // and arrives 21.1 Gyr after the Big Bang
    expect(Math.abs(c.photonDistance(a0, d, arrives))).toBeLessThan(1e-6);
    for (let a = at * 1.01; a < arrives; a *= 1.02) expect(c.photonDistance(a0, d, a * 1.02)).toBeLessThan(c.photonDistance(a0, d, a)); // falling all the way in
  });
  it('sent today from 15.6 Gly, where galaxies recede at 1.07c: it hovers, peaks at 15.7 Gly 3 Gyr from now, and arrives 61 Gyr after the Big Bang', () => {
    const d = 0.5 * (c.hubbleRadius(1) + c.eventHorizon(1));
    expect(d).toBeCloseTo(15.59, 2);
    expect(c.recession(1, d)).toBeCloseTo(1.075, 3);
    let top = 0, at = 1;
    for (let a = 1; a < 3; a *= 1.0005) { const x = c.photonDistance(1, d, a); if (x > top) { top = x; at = a; } }
    expect(top).toBeCloseTo(15.70, 2);
    expect(c.age(1) + c.time(1, at)).toBeCloseTo(16.9, 1);
    const h = new ExpansionHistory(40); h.build(c);
    expect(c.photonDistance(1, d, h.aAt(40))).toBeCloseTo(12.35, 1); // still 12.3 Gly away when the loop ends
    expect(c.age(1) + c.time(1, c.arrival(1, d))).toBeCloseTo(61.4, 1);
    // from well inside the Hubble sphere (8.7 Gly, receding at 0.6c) it never loses ground, and arrives at 26.5 Gyr
    const near = 0.6 * c.hubbleRadius(1);
    expect(near).toBeCloseTo(8.70, 2);
    expect(c.photonDistance(1, near, 1.01)).toBeLessThan(near);
    expect(c.age(1) + c.time(1, c.arrival(1, near))).toBeCloseTo(26.5, 1);
  });
  it('sent today from beyond the event horizon: never arrives', () => {
    const d = 1.3 * c.eventHorizon(1);
    expect(d).toBeCloseTo(21.68, 2);
    expect(c.arrival(1, d)).toBe(Infinity);
    let last = d;
    for (const a of [2, 10, 100, 1e4, 1e6]) { const x = c.photonDistance(1, d, a); expect(x).toBeGreaterThan(last); last = x; } // its distance only grows
    expect(d - c.etaAhead(1)).toBeCloseTo(5.0, 1); // in comoving terms it stalls 5.0 Gly short of us
    expect(rel(c.photonDistance(1, d, 1e6) / 1e6, d - c.etaAhead(1))).toBeLessThan(1e-3);
    // the event horizon is the dividing line, to one part in a thousand either way
    expect(c.arrival(1, 0.999 * c.eventHorizon(1))).toBeLessThan(Infinity);
    expect(c.arrival(1, 1.001 * c.eventHorizon(1))).toBe(Infinity);
  });
});

describe('the tabulated history the picture runs on', () => {
  it('agrees with the quadrature: a(today) = 1, η(today), and the far end of the table', () => {
    const c = planck(), h = new ExpansionHistory(40);
    h.build(c);
    expect(h.t0).toBeCloseTo(13.791, 3);
    expect(Math.abs(h.aAt(h.t0) - 1)).toBeLessThan(1e-6);
    expect(rel(h.etaAt(h.t0), h.eta0)).toBeLessThan(1e-6);
    expect(rel(h.etaInf, 62.812)).toBeLessThan(1e-4);
    const a40 = h.aAt(40);
    expect(a40).toBeCloseTo(4.76, 2);
    expect(rel(c.age(a40), 40)).toBeLessThan(1e-6);
    expect(rel(h.etaAt(40), c.eta(a40))).toBeLessThan(1e-6);
    for (const t of [0.5, 2, 8, 25]) { expect(rel(c.age(h.aAt(t)), t)).toBeLessThan(1e-5); expect(rel(h.etaAt(t), c.eta(h.aAt(t)))).toBeLessThan(1e-5); }
    expect(rel(h.timeOfEta(h.eta0), h.t0)).toBeLessThan(1e-6);
  });
  it('Einstein–de Sitter on the table: a = (t/t0)^(2/3)', () => {
    const c = new Cosmology(H0, 1, 0, 0), h = new ExpansionHistory(40);
    h.build(c);
    for (const t of [0.3, 1, 5, 9.67, 20, 40]) expect(rel(h.aAt(t), Math.pow(t / h.t0, 2 / 3))).toBeLessThan(1e-5);
    expect(h.etaInf).toBe(Infinity);
  });
  it('the five rings of light on their way from the start arrive at 1.7, 5.6, 13.8 and 34.1 Gyr; the fifth never does', () => {
    const h = new ExpansionHistory(40);
    h.build(planck());
    expect(h.timeOfEta(0.5 * h.eta0)).toBeCloseTo(1.71, 2);
    expect(h.timeOfEta(0.75 * h.eta0)).toBeCloseTo(5.62, 2);
    expect(h.timeOfEta(h.eta0)).toBeCloseTo(13.79, 2);
    expect(h.timeOfEta(1.25 * h.eta0)).toBeCloseTo(34.13, 1);
    expect(1.5 * h.eta0).toBeGreaterThan(h.etaInf);
  });
});

describe('the picture', () => {
  type Seen = { amber: number[]; green: number[]; red: number[]; dust: number[]; hubble: number[]; event: number[]; particle: number[]; flash: number };
  // read proper or comoving distances (Gly) back off the map, by colour
  const look = (sim: Archetype, scale: number): Seen => {
    const pos = sim.readPositions(), col = sim.readColors()!, out: Seen = { amber: [], green: [], red: [], dust: [], hubble: [], event: [], particle: [], flash: 0 };
    const is = (i: number, c: number[]) => Math.abs(col[i * 3] - c[0]) < 1e-4 && Math.abs(col[i * 3 + 1] - c[1]) < 1e-4 && Math.abs(col[i * 3 + 2] - c[2]) < 1e-4;
    for (let i = 0; i < sim.particleCount; i++) {
      if (pos[i * 3 + 1] < -40) continue; // parked
      const r = Math.hypot(pos[i * 3] - MAP.x, pos[i * 3 + 1] - MAP.y);
      if (is(i, COLOURS.flash)) { out.flash++; continue; }
      if (r > MAP.radius + 0.02) continue; // the chart
      const d = (r / MAP.radius) * scale;
      for (const k of ['amber', 'green', 'red', 'dust', 'hubble', 'event', 'particle'] as const) if (is(i, COLOURS[k])) out[k].push(d);
    }
    return out;
  };
  const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
  const run = (sim: Archetype, p: Record<string, number>, toT: number) => { while (sim.readState()[0] < toT) sim.step(0.016, { ...p, dt: 0.016 }); };

  it('the clock: model time is cosmic time, T_START + Σ dt × speed, wrapping at 40 Gyr', () => {
    const { sim, p } = make(expandingUniverseFactory, { speed: 6 });
    expect(sim.readState()[0]).toBe(expandingUniverseFactory.clock!.offset);
    for (let i = 0; i < 300; i++) sim.step(0.016, p);
    expect(sim.readState()[0]).toBeCloseTo(0.5 + 300 * 0.016 * 6, 9);
    for (let i = 0; i < 300; i++) sim.step(0.016, p);
    expect(sim.readState()[0]).toBeCloseTo((0.5 + 600 * 0.016 * 6) % expandingUniverseFactory.clock!.cycle!, 9);
  });
  it('today, the three rings sit at 14.5, 16.7 and 46.1 Gly, and the rim flashes', () => {
    const { sim, p } = make(expandingUniverseFactory, { speed: 1, scale: 50 });
    run(sim, p, 13.79);
    const s = look(sim, 50);
    expect(mean(s.hubble)).toBeCloseTo(14.5, 0);
    expect(mean(s.event)).toBeCloseTo(16.7, 0);
    expect(mean(s.particle)).toBeCloseTo(46.1, 0);
    expect(s.flash).toBeGreaterThan(1000);
    run(sim, p, 15);
    expect(look(sim, 50).flash).toBe(0);
  });
  it('light is coloured by its fate: green inside the Hubble sphere, amber between it and the event horizon, red beyond; dust only beyond the particle horizon', () => {
    for (const view of [0, 1]) {
      const { sim, p } = make(expandingUniverseFactory, { speed: 1, view, scale: 50 });
      const c = planck(), h = new ExpansionHistory(40); h.build(c);
      const seen = { amber: 0, green: 0, red: 0 };
      for (const t of [1, 3, 6, 10, 14, 20, 30, 39]) {
        run(sim, p, t);
        const now = sim.readState()[0], a = h.aAt(now), f = view ? 1 / a : 1, s = look(sim, 50), tol = 0.6; // tol: a photon is drawn as a small cluster
        const hub = c.hubbleRadius(a) * f, ev = c.eventHorizon(a) * f, ph = c.particleHorizon(a) * f;
        for (const d of s.green) expect(d).toBeLessThan(hub + tol);
        for (const d of s.amber) { expect(d).toBeGreaterThan(hub - tol); expect(d).toBeLessThan(ev + tol); }
        for (const d of s.red) expect(d).toBeGreaterThan(ev - tol);
        for (const d of s.dust) expect(d).toBeGreaterThan(ph - 0.05);
        seen.amber += s.amber.length; seen.green += s.green.length; seen.red += s.red.length;
      }
      expect(Math.min(seen.amber, seen.green, seen.red)).toBeGreaterThan(300);
    }
  });
  it('the ring of light that arrives today swells to 5.85 Gly, then closes on us (the teardrop, read off the map)', () => {
    const { sim, p } = make(expandingUniverseFactory, { speed: 0.5, scale: 20 });
    const c = planck(), h = new ExpansionHistory(40); h.build(c);
    let top = 0, topT = 0, last = 0, n = 0;
    while (sim.readState()[0] < 13.7) {
      sim.step(0.016, p);
      if (++n % 6 && sim.readState()[0] < 13.65) continue; // read the map every sixth step (0.05 Gyr), and at the end
      const t = sim.readState()[0], want = h.aAt(t) * (h.eta0 - h.etaAt(t)), s = look(sim, 20);
      const mine = [...s.amber, ...s.green].filter((d) => Math.abs(d - want) < 0.25); // this ring's photons
      if (t > 0.6 && t < 13.5) expect(mine.length).toBeGreaterThan(100);
      if (mine.length) { last = mean(mine); if (last > top) { top = last; topT = t; } }
    }
    expect(top).toBeCloseTo(5.85, 1);
    expect(topT).toBeCloseTo(4.05, 0);
    expect(last).toBeLessThan(0.3);
  });
  it('matter is uniform over the curved space: counts in rings of comoving distance follow sinh² (open), χ² (flat) and sin² (closed, ending at the antipode)', () => {
    const rings = (omegaM: number, omegaL: number, edges: number[]) => {
      const { sim } = make(expandingUniverseFactory, { omegaM, omegaL, view: 1, scale: 120 }, 260_000);
      const d = look(sim, 120).dust, n = edges.slice(1).map((hi, k) => d.filter((x) => x >= edges[k] && x < hi).length);
      return { n, far: d.reduce((m, x) => Math.max(m, x), 0), R: cosmologyFromKnobs(67.4, omegaM, omegaL).curvatureRadius };
    };
    const share = (f: (x: number) => number, e: number[]) => (f(e[1]) - f(e[0])) / (f(e[2]) - f(e[1]));
    const flat = rings(0.315, 0.685, [20, 40, 60]);
    expect(flat.R).toBe(Infinity);
    expect(rel(flat.n[0] / flat.n[1], share((x) => x * x, [20, 40, 60]))).toBeLessThan(0.1);
    const open = rings(0.3, 0, [20, 40, 60]);
    expect(open.R).toBeCloseTo(17.34, 2); // c/(H0 √Ωk) with Ωk = 0.7
    expect(rel(open.n[0] / open.n[1], share((x) => Math.sinh(x / (2 * open.R)) ** 2, [20, 40, 60]))).toBeLessThan(0.1);
    expect(open.n[1] / open.n[0]).toBeGreaterThan(3); // against 5/3 when flat
    const closed = rings(1, 1, [15, 30, 46]);
    expect(closed.R).toBeCloseTo(14.51, 2);
    expect(rel(closed.n[0] / closed.n[1], share((x) => Math.sin(Math.min(x, Math.PI * closed.R) / (2 * closed.R)) ** 2, [15, 30, 46]))).toBeLessThan(0.2);
    expect(closed.far).toBeLessThan(Math.PI * closed.R + 0.1); // nothing beyond the antipode, 45.6 Gly away
    expect(Math.PI * closed.R).toBeCloseTo(45.58, 1);
  });
  it('in proper distance the dust is shown only once its finite sample fills the map: never a ball with an edge', () => {
    const { sim, p } = make(expandingUniverseFactory, { speed: 6 });
    let hidden = 0, filled = 0;
    for (let i = 0; i < 440; i++) { // once round the loop and through the Big Bang again
      sim.step(0.016, p);
      const t = sim.readState()[0], d = look(sim, 30).dust;
      if (t < 0.2) { expect(d.length).toBe(0); hidden++; }
      else if (t > 0.3 && t < 5) { expect(d.reduce((m, x) => Math.max(m, x), 0)).toBeGreaterThan(29); filled++; } // out to the rim, 30 Gly
    }
    expect(hidden).toBeGreaterThan(0);
    expect(filled).toBeGreaterThan(40);
    expect(planck().age(30 / 500)).toBeCloseTo(0.25, 2); // the 500 Gly sample reaches the 30 Gly rim at a = 0.06, 0.25 Gyr after the Big Bang
  });
  it('with no dark energy there is no event horizon and no red light', () => {
    const { sim, p } = make(expandingUniverseFactory, { omegaM: 1, omegaL: 0, speed: 2, scale: 50 });
    for (const t of [2, 9.7, 20, 39]) { run(sim, p, t); const s = look(sim, 50); expect(s.red.length).toBe(0); expect(s.event.length).toBe(0); }
    expect(sim.getHierarchy()[0].label).toContain('event none');
  });
  it('builds and steps at the ends of every knob, in both views, and is repeatable', () => {
    for (const omegaM of [0.05, 1]) for (const omegaL of [0, 1]) for (const h0 of [50, 90]) for (const view of [0, 1]) {
      const { sim, p } = make(expandingUniverseFactory, { omegaM, omegaL, h0, view, scale: view ? 120 : 20, speed: 6 }, 100_000);
      for (let i = 0; i < 420; i++) sim.step(0.016, p); // once round the loop
      expect(finite(sim.readPositions())).toBe(true);
      expect(sim.particleCount).toBe(100_000);
    }
    const a = make(expandingUniverseFactory), b = make(expandingUniverseFactory);
    for (let i = 0; i < 50; i++) { a.sim.step(0.016, a.p); b.sim.step(0.016, b.p); }
    expect(Array.from(a.sim.readPositions())).toEqual(Array.from(b.sim.readPositions()));
    expect(a.sim.getHierarchy()[0].label).toMatch(/today 13\.8/);
  });
  it('the knobs are read live: changing the universe mid-run moves today', () => {
    const { sim, p } = make(expandingUniverseFactory);
    for (let i = 0; i < 20; i++) sim.step(0.016, p);
    sim.step(0.016, { ...p, omegaM: 1, omegaL: 0 });
    expect(sim.getHierarchy()[0].label).toMatch(/today 9\.7/);
    expect(finite(sim.readPositions())).toBe(true);
  });
  it('saves and restores its time, and ignores a state of the wrong size', () => {
    const { sim, p } = make(expandingUniverseFactory);
    for (let i = 0; i < 100; i++) sim.step(0.016, p);
    const saved = sim.readState(), pos = Float32Array.from(sim.readPositions());
    for (let i = 0; i < 100; i++) sim.step(0.016, p);
    sim.loadState(new Float64Array(7));
    expect(sim.readState()[0]).not.toBe(saved[0]);
    sim.loadState(saved);
    expect(sim.readState()[0]).toBe(saved[0]);
    expect(Array.from(sim.readPositions())).toEqual(Array.from(pos));
  });
});
