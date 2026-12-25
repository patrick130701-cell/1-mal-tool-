const test = require('node:test'), assert = require('node:assert');
const E = require('../engine.js');
let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd())) * Math.cos(2 * Math.PI * rnd());
const T0 = 1767225600; // 1.1.2026 UTC

function history(days = 30) {
  const N = days * 24, time = Array.from({ length: N }, (_, i) => T0 + i * 3600);
  const T = time.map((_, i) => 5 + 4 * Math.sin(i / 24 * 6.283) + gauss()), P = time.map((_, i) => (Math.floor(i / 9) % 4 === 0 ? 0.8 : 0)), W = time.map(() => 10);
  const mk = (bias, sd, miss) => { const f = { t: {}, p: {}, w: {} }; for (const L of E.LEADS) { f.t[L] = T.map(x => x + bias + gauss() * sd * Math.sqrt(L)); f.p[L] = P.map(x => (rnd() < miss * Math.sqrt(L) ? (x ? 0 : 0.5) : x)); f.w[L] = W.map(x => x + gauss()); } return f; };
  return { time, T, P, W, day: time.map(t => +(E.sunElevation(t, 47, 8) > 0)), f: { gut: mk(0, 0.6, 0.05), schief: mk(3, 0.6, 0.1), schlecht: mk(0, 3, 0.3) } };
}
test('Quantil und Mittel', () => {
  assert.equal(E.wmean([[1, 1], [3, 1]]), 2);
  assert.ok(Math.abs(E.wquant([[1, 1], [2, 1], [3, 1]], 0.5) - 2) < 1e-9);
  assert.equal(E.wquant([], 0.5), null);
});
test('Sonnenhöhe', () => {
  assert.ok(Math.abs(E.sunElevation(Date.UTC(2026, 5, 21, 12) / 1000, 47, 0) - 66.4) < 0.5);
  assert.ok(E.sunElevation(Date.UTC(2026, 5, 21, 0) / 1000, 47, 0) < 0);
});
test('Kalibrierung senkt überzogene Prozente', () => {
  const p = [], y = []; for (let i = 0; i < 700; i++) { p.push(0.9); y.push(+(rnd() < 0.6)); p.push(0.1); y.push(+(rnd() < 0.35)); }
  const c = E.fitCal(p, y, 1); assert.ok(E.applyCal(0.9, c) < 0.75); assert.ok(E.applyCal(0.1, c) > 0.2);
});
test('Training: gute Modelle zählen mehr, Kombination schlägt Einzelmodelle', () => {
  const k = E.train(history(), {}), w = E.weights(k.leads[1].st, ['gut', 'schief', 'schlecht'], 't', {});
  assert.ok(w.gut > 3 * w.schlecht);
  assert.ok(k.leads[1].st.schief.t.bias[0] > 2);
  assert.ok(k.test.mae < k.test.single[0].mae);
});
test('Vorhersage: Bereich, Prozent, Messwert, Lücken', () => {
  const N = 240, time = Array.from({ length: N }, (_, i) => T0 + i * 3600), now = T0 + 6 * 3600, arr = f => time.map((_, i) => f(i));
  const det = (o, n = N) => ({ t: arr(i => (i < n ? 5 + o : null)), p: arr(i => (i < n ? (i % 48 < 24 ? 1 : 0) : null)), w: arr(() => 10), g: arr(() => 20), c: arr(() => 50), h: arr(() => 80), s: arr(() => 0), code: arr(() => 3) });
  const inp = { time, now, lat: 47, lon: 8, fam: {}, skill: null, dayKey: t => Math.floor(t / 86400), det: { a: det(0), b: det(1), kurz: det(0, 48) }, extra: { x: { t: arr(() => 5), p: arr(() => null) } },
    ens: { e: Array.from({ length: 20 }, () => ({ t: arr(() => 9 + gauss()), p: arr(i => (i % 48 < 24 ? 1 : 0)) })) }, obs: null };
  const r = E.forecast(inp);
  assert.equal(r.days.length, 10);
  for (const h of r.hours) { assert.ok(h.lo <= h.temp && h.temp <= h.hi); assert.ok(h.rain > 0 && h.rain < 1); }
  assert.ok(r.hours[7].rain > 0.8 && r.hours[30].rain < 0.2);
  assert.ok(r.days[0].rain > 0.8 && r.days[1].rain < 0.25);
  assert.ok(Math.abs(r.hours[8].temp - 5.4) < 0.8, 'Ensemble zentriert');
  const o = E.forecast({ ...inp, obs: { temp: 9, time: now } });
  assert.ok(o.hours[6].temp > r.hours[6].temp + 1.5 && Math.abs(o.hours[60].temp - r.hours[60].temp) < 0.1);
});
