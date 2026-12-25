/* Rechenkern: gewichtet Wettermodelle nach ihrer Trefferquote am Ort und
   bildet daraus Wahrscheinlichkeiten. Keine DOM- oder Netzzugriffe. */
(function (root) {
  'use strict';
  const LEADS = [1, 3, 5];          // Vorlaufzeiten (Tage), für die Fehler gemessen werden
  const WET = 0.1;                  // mm pro Stunde, ab denen eine Stunde als nass zählt
  const WET_DAY = 0.3;              // mm pro Tag
  const ok = x => x != null && Number.isFinite(x);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const logit = p => Math.log(p / (1 - p));
  const sig = z => 1 / (1 + Math.exp(-z));
  const median = a => { const s = a.filter(ok).sort((x, y) => x - y), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : null; };

  // Paare [Wert, Gewicht]
  function wmean(ps) { let s = 0, w = 0; for (const [x, g] of ps) { s += x * g; w += g; } return w > 0 ? s / w : null; }
  function wsd(ps, m) { let s = 0, w = 0; for (const [x, g] of ps) { s += g * (x - m) ** 2; w += g; } return w > 0 ? Math.sqrt(s / w) : 0; }
  function wquant(ps, q) {
    const s = ps.filter(p => p[1] > 0).sort((a, b) => a[0] - b[0]);
    if (!s.length) return null;
    const tot = s.reduce((a, p) => a + p[1], 0); let c = 0, pc = 0, px = s[0][0];
    for (const [x, g] of s) { // Mittelpunkt-Interpolation
      const mid = (c + g / 2) / tot;
      if (mid >= q) return mid === pc ? x : px + (x - px) * clamp((q - pc) / (mid - pc), 0, 1);
      pc = mid; px = x; c += g;
    }
    return px;
  }

  // Sonnenhöhe in Grad
  function sunElevation(ts, lat, lon) {
    const r = Math.PI / 180, d = ts / 86400 - 10957.5;
    const g = (357.529 + 0.98560028 * d) * r, q = 280.459 + 0.98564736 * d;
    const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r, e = 23.439 * r;
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
    const h = ((280.46061837 + 360.98564736629 * d) + lon) * r - ra;
    return Math.asin(Math.sin(lat * r) * Math.sin(dec) + Math.cos(lat * r) * Math.cos(dec) * Math.cos(h)) / r;
  }

  // Logistische Kalibrierung mit Vorannahme "Rohwert stimmt" (a=0, b=1).
  // Stunden hängen zusammen, darum zählt jede nur zu einem Teil (rel).
  function fitCal(ps, ys, rel) {
    let a = 0, b = 1; const pa = 1 / 0.5 ** 2, pb = 1 / 0.35 ** 2;
    if (ps.length < 10) return [0, 1];
    for (let k = 0; k < 25; k++) {
      let ga = -pa * a, gb = -pb * (b - 1), haa = pa, hab = 0, hbb = pb;
      for (let i = 0; i < ps.length; i++) {
        const x = logit(clamp(ps[i], 0.02, 0.98)), p = sig(a + b * x), e = (ys[i] - p) * rel, v = p * (1 - p) * rel;
        ga += e; gb += e * x; haa += v; hab += v * x; hbb += v * x * x;
      }
      const det = haa * hbb - hab * hab, da = (hbb * ga - hab * gb) / det, db = (haa * gb - hab * ga) / det;
      a += clamp(da, -1, 1); b += clamp(db, -1, 1);
      if (Math.abs(da) + Math.abs(db) < 1e-6) break;
    }
    return [a, Math.max(0.2, b)];
  }
  const applyCal = (p, c) => sig(c[0] + c[1] * logit(clamp(p, 0.02, 0.98)));

  /* Fehlerstatistik je Modell und Vorlauf.
     rows = {time[], day[] (0/1), T[], P[], W[], f:{modell:{t:{1:[],3:[],5:[]},p:{},w:{}}}} */
  function stats(rows, idx, lead, fam) {
    const out = {}, res = { t: {}, w: {} };
    for (const m in rows.f) {
      const f = rows.f[m], r = {};
      for (const [v, tr] of [['t', rows.T], ['w', rows.W]]) {
        const fc = f[v][lead], e = [[], []];
        if (fc) for (const i of idx) if (ok(fc[i]) && ok(tr[i])) e[rows.day[i]].push(fc[i] - tr[i]);
        const n = e[0].length + e[1].length;
        if (n < 48) continue;
        const bias = e.map(x => { const d = x.length / 12; return x.length ? x.reduce((a, b) => a + b, 0) / x.length * d / (d + 5) : 0; });
        let s = 0; e.forEach((x, k) => x.forEach(y => { s += (y - bias[k]) ** 2; }));
        r[v] = { bias, mse: s / n, n };
        res[v][m] = idx.map(i => (ok(fc[i]) && ok(tr[i]) ? fc[i] - tr[i] - bias[rows.day[i]] : null));
      }
      const fc = f.p[lead]; let s = 0, n = 0;
      if (fc) for (const i of idx) if (ok(fc[i]) && ok(rows.P[i])) { s += ((fc[i] >= WET) - (rows.P[i] >= WET)) ** 2; n++; }
      if (n >= 48) r.p = { brier: s / n, n };
      if (r.t || r.p || r.w) out[m] = r;
    }
    // Wie ähnlich irren sich je zwei Modelle?
    out._cov = {};
    for (const v in res) {
      const ids = Object.keys(res[v]), C = {};
      for (const a of ids) { C[a] = {}; for (const b of ids) {
        let s = 0, n = 0; const x = res[v][a], y = res[v][b];
        for (let i = 0; i < x.length; i++) if (x[i] != null && y[i] != null) { s += x[i] * y[i]; n++; }
        C[a][b] = n >= 48 ? +(s / n).toFixed(4) : null;
      } }
      out._cov[v] = C;
    }
    return out;
  }

  /* Gewichte mit dem kleinsten erwarteten Fehler: minimiert w'Cw mit w >= 0
     und Summe 1. Ein Zug zur Startverteilung w0 verhindert Überanpassung. */
  function optimal(C, ids, w0) {
    const known = ids.filter(m => C[m]); if (known.length < 3) return w0;
    const dv = median(known.map(m => C[m][m])) * 1.2, off = [];
    for (const a of known) for (const b of known) if (a < b && ok(C[a][b])) off.push(C[a][b]);
    const co = Math.max(0, median(off) ?? 0), c = (a, b) => (C[a] && ok(C[a][b]) ? C[a][b] : a === b ? dv : co);
    const M = ids.map(a => ids.map(b => c(a, b))), p = ids.map(m => w0[m]), n = ids.length, lam = 0.15 * dv, big = Math.max(...M.map((r, i) => r[i])) + lam;
    let w = p.slice();
    for (let k = 0; k < 600; k++) {
      const g = w.map((_, i) => { let s = 0; for (let j = 0; j < n; j++) s += M[i][j] * w[j]; return s + lam * (w[i] - p[i]); });
      const m = g.reduce((a, x, i) => a + x * w[i], 0); let t = 0;
      w = w.map((x, i) => { const y = x * Math.exp(clamp(-1.5 * (g[i] - m) / big, -1, 1)); t += y; return y; }).map(x => x / t);
    }
    return Object.fromEntries(ids.map((m, i) => [m, w[i]]));
  }

  // Gewicht: kleiner Fehler = viel Gewicht; verwandte Modelle teilen sich Gewicht.
  function weights(st, ids, v, fam) {
    const err = m => { const s = st[m] && st[m][v]; return s ? (v === 'p' ? s.brier + 0.02 : s.mse + (v === 't' ? 0.3 : 2)) : null; };
    const def = (median(ids.map(err)) ?? 1) * 1.3, cnt = {}, w = {};
    for (const m of ids) cnt[fam[m] || m] = (cnt[fam[m] || m] || 0) + 1;
    for (const m of ids) w[m] = 1 / (err(m) ?? def) / Math.sqrt(cnt[fam[m] || m]);
    const tot = Object.values(w).reduce((a, b) => a + b, 0);
    for (const m in w) w[m] /= tot;
    const C = st._cov && st._cov[v];
    return C ? optimal(C, ids, w) : w;
  }
  const biasOf = (st, m, v, day) => (st[m] && st[m][v] ? st[m][v].bias[day] : 0);

  function combine(rows, st, lead, i, fam, cache) {
    const g = (v) => {
      const ids = Object.keys(rows.f).filter(m => rows.f[m][v][lead] && ok(rows.f[m][v][lead][i]));
      if (!ids.length) return null;
      const key = v + ids.join(); const w = cache[key] || (cache[key] = weights(st, ids, v, fam));
      return wmean(ids.map(m => { const x = rows.f[m][v][lead][i]; return [v === 'p' ? +(x >= WET) : x - biasOf(st, m, v, rows.day[i]), w[m]]; }));
    };
    return { t: g('t'), p: g('p') };
  }

  /* Trainiert auf allen Tagen; prüft vorher ehrlich: Gewichte aus den ersten
     zwei Dritteln, Messung auf dem letzten Drittel. */
  function train(rows, fam) {
    const all = rows.time.map((_, i) => i).filter(i => ok(rows.T[i]) || ok(rows.P[i]));
    const res = { leads: {}, test: null, hours: all.length };
    if (all.length < 24 * 7) return res;
    for (const L of LEADS) {
      const st = stats(rows, all, L, fam), c = {}, ps = [], ys = []; let se = 0, n = 0;
      for (const i of all) {
        const x = combine(rows, st, L, i, fam, c);
        if (ok(x.t) && ok(rows.T[i])) { se += (x.t - rows.T[i]) ** 2; n++; }
        if (ok(x.p) && ok(rows.P[i])) { ps.push(x.p); ys.push(+(rows.P[i] >= WET)); }
      }
      res.leads[L] = { st, cal: fitCal(ps, ys, 0.2), rmse: n ? Math.sqrt(se / n) : null };
    }
    const cut = Math.floor(all.length * 2 / 3), tr = all.slice(0, cut), te = all.slice(cut), L = 1;
    const st = stats(rows, tr, L, fam), c = {}, ps = [], ys = [];
    for (const i of tr) { const x = combine(rows, st, L, i, fam, c); if (ok(x.p) && ok(rows.P[i])) { ps.push(x.p); ys.push(+(rows.P[i] >= WET)); } }
    const cal = fitCal(ps, ys, 0.2);
    let ae = 0, n = 0, hit = 0, br = 0, np = 0;
    for (const i of te) {
      const x = combine(rows, st, L, i, fam, c);
      if (ok(x.t) && ok(rows.T[i])) { ae += Math.abs(x.t - rows.T[i]); n++; }
      if (ok(x.p) && ok(rows.P[i])) { const p = applyCal(x.p, cal), y = +(rows.P[i] >= WET); hit += +((p >= 0.5) === !!y); br += (p - y) ** 2; np++; }
    }
    const single = [];
    for (const m in rows.f) {
      let a = 0, k = 0, h = 0, q = 0; const f = rows.f[m];
      for (const i of te) {
        const t = f.t[L] && f.t[L][i], p = f.p[L] && f.p[L][i];
        if (ok(t) && ok(rows.T[i])) { a += Math.abs(t - rows.T[i]); k++; }
        if (ok(p) && ok(rows.P[i])) { h += +((p >= WET) === (rows.P[i] >= WET)); q++; }
      }
      if (k > te.length * 0.8) single.push({ id: m, mae: a / k, hit: q > te.length * 0.8 ? h / q : null });
    }
    if (n && single.length) res.test = { mae: ae / n, hit: np ? hit / np : null, brier: np ? br / np : null, days: Math.round(te.length / 24), single: single.sort((a, b) => a.mae - b.mae) };
    return res;
  }

  // Lineare Mischung zwischen den gemessenen Vorläufen
  function leadMix(hours) {
    const d = clamp(hours / 24, 1, 5);
    return d <= 3 ? [[1, (3 - d) / 2], [3, (d - 1) / 2]] : [[3, (5 - d) / 2], [5, (d - 3) / 2]];
  }
  const ensShare = h => clamp(0.15 + 0.6 * h / 192, 0.15, 0.75);

  /* inp = {time[], now, lat, lon, dayKey(ts), fam, skill,
            det:{id:{t,p,w,g,c,h,s,code}}, extra:{id:{t,p,w,pp}}, ens:{sys:[{t,p}]},
            obs:{temp,time}|null} */
  function forecast(inp) {
    const { time, now, skill, fam } = inp, N = time.length;
    const day = time.map(t => +(sunElevation(t - 1800, inp.lat, inp.lon) > 0));
    const leads = skill && skill.leads && skill.leads[1] ? skill.leads : null;
    const mixAt = time.map(t => leadMix((t - now) / 3600));
    const st = L => (leads ? leads[L].st : {});
    const wcache = {};
    const detW = (i, v, ids) => {
      const w = {}; for (const m of ids) w[m] = 0;
      for (const [L, s] of mixAt[i]) if (s > 0) {
        const k = L + v + ids.join(), x = wcache[k] || (wcache[k] = weights(st(L), ids, v, fam));
        for (const m of ids) w[m] += s * x[m];
      }
      return w;
    };
    const mix = (i, fn) => mixAt[i].reduce((a, [L, s]) => a + s * fn(L), 0);

    // Einzelmodelle, Fehler am Ort herausgerechnet
    const src = {};
    for (const m in inp.det) {
      const d = inp.det[m];
      src[m] = { ...d, t: d.t.map((x, i) => ok(x) ? x - mix(i, L => biasOf(st(L), m, 't', day[i])) : null),
        w: d.w.map((x, i) => ok(x) ? Math.max(0, x - mix(i, L => biasOf(st(L), m, 'w', day[i]))) : null) };
    }
    for (const m in inp.extra) src[m] = inp.extra[m];
    const val = (m, v, i) => (src[m][v] ? src[m][v][i] : null);
    const have = (v, i) => Object.keys(src).filter(m => ok(val(m, v, i)));

    // Messwert von jetzt zieht die ersten Stunden mit
    const base = i => { const ids = have('t', i); if (!ids.length) return null; const w = detW(i, 't', ids); return wmean(ids.map(m => [src[m].t[i], w[m]])); };
    let nudge = 0;
    if (inp.obs && ok(inp.obs.temp) && now - inp.obs.time < 5400) {
      const k = time.findIndex(t => t >= inp.obs.time);
      if (k >= 0 && ok(base(k))) nudge = clamp((inp.obs.temp - base(k)) * 0.7, -5, 5);
    }
    const nud = time.map(t => (t < inp.now - 5400 ? 0 : nudge * Math.exp(-Math.max(0, t - now) / 3600 / 5)));

    // Ensembles auf das Modellmittel der ersten 48 h zentrieren
    const ens = {};
    for (const s in inp.ens) {
      const mem = inp.ens[s]; if (!mem.length) continue;
      const off = [[], []];
      for (let i = 0; i < N && time[i] < now + 48 * 3600; i++) {
        const b = base(i), xs = mem.map(x => x.t[i]).filter(ok);
        if (ok(b) && xs.length) off[day[i]].push(b - xs.reduce((a, c) => a + c, 0) / xs.length);
      }
      const o = off.map(x => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : 0));
      ens[s] = mem.map(x => ({ p: x.p, t: x.t.map((y, i) => ok(y) ? y + o[day[i]] : null) }));
    }

    // Gemeinsame Stichprobe: [Wert, Gewicht] aus Modellen und Ensembles
    function pool(i, v, dget, eget, wv) {
      const ids = Object.keys(src).filter(m => ok(dget(m))), sys = [];
      for (const s in ens) { const xs = ens[s].map(eget).filter(ok); if (xs.length >= 5) sys.push(xs); }
      const share = !sys.length ? 0 : !ids.length ? 1 : ensShare((time[i] - now) / 3600);
      const w = ids.length ? detW(i, wv || v, ids) : {};
      return { det: ids.map(m => [dget(m), w[m]]), ens: sys.flatMap(xs => xs.map(x => [x, 1 / sys.length / xs.length])), share };
    }
    const flat = q => q.det.map(([x, w]) => [x, w * (1 - q.share)]).concat(q.ens.map(([x, w]) => [x, w * q.share]));
    function spread(ps, i) {
      const m = wmean(ps); if (m == null) return null;
      const sd = wsd(ps, m), rm = leads ? mix(i, L => leads[L].rmse ?? 1.5) : 1.3;
      const add = Math.sqrt(Math.max(0.25, rm * rm - sd * sd)); // fehlende Streuung ergänzen
      const k = Math.sqrt(sd * sd + (rm > sd ? add * add : 0)) / (sd || 1);
      if (sd < 0.15) return { m, lo: m - 1.28 * Math.max(rm, 0.5), hi: m + 1.28 * Math.max(rm, 0.5) };
      return { m, lo: m + k * (wquant(ps, 0.1) - m), hi: m + k * (wquant(ps, 0.9) - m) };
    }
    function rain(q, thr, cal, experts) {
      const v = wmean(q.det.map(([x, w]) => [+(x >= thr), w])), e = wmean(q.ens.map(([x, w]) => [+(x >= thr), w]));
      let p = v == null ? e : e == null ? cal(v) : cal(v) * (1 - q.share) + e * q.share;
      if (p == null) return null;
      if (experts.length) p = 0.75 * p + 0.25 * experts.reduce((a, b) => a + b, 0) / experts.length;
      return clamp(p, 0.01, 0.99);
    }
    const calAt = i => v => (leads ? mix(i, L => applyCal(v, leads[L].cal)) : applyCal(v, [0, 0.8]));

    const hours = time.map((t, i) => {
      const T = spread(flat(pool(i, 't', m => val(m, 't', i), x => x.t[i])), i);
      if (!T) return null;
      const qp = pool(i, 'p', m => val(m, 'p', i), x => x.p[i]), fp = flat(qp);
      const pr = rain(qp, WET, calAt(i), Object.keys(src).map(m => val(m, 'pp', i)).filter(ok));
      const avg = (v, wv) => { const ids = have(v, i); if (!ids.length) return null; const w = detW(i, wv, ids); return wmean(ids.map(m => [src[m][v][i], w[m]])); };
      const ids = have('code', i), cw = ids.length ? detW(i, 'p', ids) : {};
      const share = f => (ids.length ? wmean(ids.map(m => [+f(src[m].code[i]), cw[m]])) : 0);
      const wetS = have('s', i).filter(m => val(m, 'p', i) >= WET);
      const snow = wetS.length ? wetS.filter(m => src[m].s[i] > 0).length / wetS.length : +(T.m < 0.5);
      const wind = avg('w', 'w'), gust = avg('g', 'w');
      return { t, day: day[i], sun: sunElevation(t, inp.lat, inp.lon), temp: T.m + nud[i], lo: T.lo + nud[i], hi: T.hi + nud[i],
        rain: pr, mm: wmean(fp) ?? 0, mmHi: wquant(fp, 0.9) ?? 0, yes: qp.det.filter(d => d[0] >= WET).length, of: qp.det.length, members: qp.ens.length,
        snow: snow >= 0.5, thunder: share(c => c >= 95), fog: share(c => c === 45 || c === 48), wind, gust: ok(gust) ? Math.max(gust, wind || 0) : null, cloud: avg('c', 'p'), hum: avg('h', 't') };
    });

    const groups = new Map();
    time.forEach((t, i) => { const k = inp.dayKey(t); (groups.get(k) || groups.set(k, []).get(k)).push(i); });
    const days = [];
    for (const [key, all] of groups) {
      if (all.length < 20) continue;
      const idx = all.filter(i => time[i] >= now); if (!idx.length) continue;
      const mid = idx[idx.length >> 1];
      const agg = (arr, set, f) => { if (!arr) return null; const xs = set.map(i => arr[i]).filter(ok); return xs.length >= set.length * 0.95 ? f(xs) : null; };
      const mx = a => Math.max(...a), mn = a => Math.min(...a), sm = a => a.reduce((x, y) => x + y, 0);
      const hi = spread(flat(pool(mid, 't', m => agg(src[m].t, all, mx), x => agg(x.t, all, mx))), mid);
      const lo = spread(flat(pool(mid, 't', m => agg(src[m].t, all, mn), x => agg(x.t, all, mn))), mid);
      if (!hi || !lo) continue;
      const q = pool(mid, 'p', m => agg(src[m].p, idx, sm), x => agg(x.p, idx, sm)), fp = flat(q), hs = idx.map(i => hours[i]).filter(Boolean);
      const top = Math.max(...hs.map(h => h.rain ?? 0));
      const light = hs.filter(h => h.day), cl = (light.length ? light : hs).map(h => h.cloud).filter(ok);
      const wet = hs.filter(h => h.mm > 0.05);
      days.push({ key, t: time[all[0]], first: all[0], idx: all, hi, lo, rain: Math.max(top, rain(q, WET_DAY, calAt(mid), []) ?? 0), mm: wmean(fp) ?? 0, mmLo: wquant(fp, 0.1) ?? 0, mmHi: wquant(fp, 0.9) ?? 0,
        cloud: cl.length ? sm(cl) / cl.length : null, gust: Math.max(...hs.map(h => h.gust ?? h.wind ?? 0)), snow: wet.length ? wet.filter(h => h.snow).length / wet.length > 0.5 : hi.m < 1, thunder: Math.max(...hs.map(h => h.thunder)) });
    }
    const k0 = Math.max(0, time.findIndex(t => t >= now)), ids = have('t', k0);
    return { hours, days, now: k0, weights: ids.length ? detW(k0, 't', ids) : {}, nudge, members: Object.values(ens).reduce((a, x) => a + x.length, 0) };
  }

  const api = { LEADS, WET, train, forecast, fitCal, applyCal, wquant, wmean, median, sunElevation, weights };
  if (typeof module !== 'undefined') module.exports = api; else root.Engine = api;
})(typeof self !== 'undefined' ? self : this);
