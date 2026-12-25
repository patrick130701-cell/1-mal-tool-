/* Holt alle Wetterquellen und bringt sie auf ein gemeinsames Stundenraster. */
(function (root) {
  'use strict';
  // [Kennung, Name, Familie] – verwandte Modelle teilen sich Gewicht
  const MODELS = [
    ['ecmwf_ifs', 'ECMWF IFS (Europa)', 'ifs'], ['ecmwf_aifs025_single', 'ECMWF AIFS (KI)', 'ki'],
    ['meteoswiss_icon_seamless', 'MeteoSchweiz ICON', 'icon'], ['dwd_icon_seamless', 'DWD ICON (Deutschland)', 'icon'],
    ['italia_meteo_arpae_icon_2i', 'ItaliaMeteo ICON 2I', 'icon'], ['meteofrance_seamless', 'Météo-France', 'mf'],
    ['ukmo_seamless', 'Met Office (UK)', 'uk'], ['ncep_gfs_seamless', 'GFS (USA)', 'gfs'], ['ncep_aigfs025', 'AIGFS (KI, USA)', 'ki'],
    ['cmc_gem_seamless', 'GEM (Kanada)', 'gem'], ['jma_seamless', 'JMA (Japan)', 'jma'], ['cma_grapes_global', 'CMA (China)', 'cma'],
    ['geosphere_arome_austria', 'GeoSphere (Österreich)', 'mf'], ['knmi_harmonie_arome_europe', 'KNMI (Niederlande)', 'harmonie'],
    ['dmi_harmonie_arome_europe', 'DMI (Dänemark)', 'harmonie'], ['metno_nordic', 'MET Nordic (Norwegen)', 'harmonie']
  ];
  const ENS = [['ecmwf_ifs025_ensemble', 'ECMWF'], ['ecmwf_aifs025_ensemble', 'ECMWF KI'], ['dwd_icon_seamless_eps', 'DWD ICON'], ['ncep_gefs_seamless', 'GFS'],
    ['gem_global_ensemble', 'GEM'], ['ukmo_global_ensemble_20km', 'Met Office'], ['meteoswiss_icon_ch2_ensemble', 'MeteoSchweiz']];
  const FAM = Object.fromEntries(MODELS.map(m => [m[0], m[2]])), NAME = Object.fromEntries(MODELS.map(m => [m[0], m[1]]));
  NAME.met = 'MET Norwegen (Yr)'; NAME.mosmix = 'DWD MOSMIX';
  const IDS = MODELS.map(m => m[0]), H = 3600;
  const num = x => (x === '' || x == null || !Number.isFinite(+x) ? null : +x);

  async function get(url, type = 'json', ms = 25000) {
    const c = new AbortController(), k = setTimeout(() => c.abort(), ms);
    try {
      const r = await fetch(url, { signal: c.signal });
      if (!r.ok) { let m = ''; try { m = (await r.json()).reason || ''; } catch { /* kein JSON */ } throw new Error(r.status === 429 ? 'Abfragelimit erreicht, später wieder' : m || 'Fehler ' + r.status); }
      return type === 'json' ? await r.json() : new TextDecoder('windows-1252').decode(await r.arrayBuffer()); // MeteoSchweiz liefert Windows-1252
    } catch (e) { throw e.name === 'AbortError' ? new Error('keine Antwort') : e; } finally { clearTimeout(k); }
  }
  const q = o => new URLSearchParams(o).toString();
  const km = (a, b, c, d) => { const r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r; return 6371 * Math.hypot(x, y); };
  const align = (time, ts, vs) => { const m = new Map(ts.map((t, i) => [t, vs ? vs[i] : null])); return time.map(t => m.get(t) ?? null); };
  const has = a => a.some(x => x != null);

  const search = async name => (await get('https://geocoding-api.open-meteo.com/v1/search?' + q({ name, count: 6, language: 'de' }))).results || [];

  async function models(p) {
    const vars = { t: 'temperature_2m', p: 'precipitation', w: 'wind_speed_10m', g: 'wind_gusts_10m', c: 'cloud_cover', h: 'relative_humidity_2m', s: 'snowfall', code: 'weather_code' };
    const r = await get('https://api.open-meteo.com/v1/forecast?' + q({ latitude: p.lat, longitude: p.lon, hourly: Object.values(vars).join(), models: IDS.join(), timezone: 'auto', timeformat: 'unixtime', forecast_days: 10 }));
    const time = r.hourly.time, det = {};
    for (const m of IDS) {
      const d = {}; for (const v in vars) d[v] = r.hourly[vars[v] + '_' + m] || time.map(() => null);
      if (has(d.t)) det[m] = d;
    }
    return { time, det, tz: r.timezone, elevation: r.elevation };
  }

  async function ensembles(p) {
    const r = await get('https://ensemble-api.open-meteo.com/v1/ensemble?' + q({ latitude: p.lat, longitude: p.lon, hourly: 'temperature_2m,precipitation', models: ENS.map(e => e[0]).join(), timezone: 'auto', timeformat: 'unixtime', forecast_days: 10 }), 'json', 40000);
    const ids = ENS.map(e => e[0]).sort((a, b) => b.length - a.length), out = {};
    for (const k in r.hourly) {
      const x = /^(temperature_2m|precipitation)(?:_member(\d+))?_(.+)$/.exec(k); if (!x || !has(r.hourly[k])) continue;
      const id = ids.find(i => x[3].startsWith(i)) || x[3];
      ((out[id] ||= {})[x[2] || '00'] ||= {})[x[1] === 'precipitation' ? 'p' : 't'] = r.hourly[k];
    }
    const ens = {}; for (const s in out) { const a = Object.values(out[s]).filter(m => m.t && m.p); if (a.length) ens[s] = a; }
    return { time: r.hourly.time, ens };
  }

  async function yr(p) {
    const r = await get('https://api.met.no/weatherapi/locationforecast/2.0/complete?' + q({ lat: p.lat.toFixed(3), lon: p.lon.toFixed(3) }));
    const o = { ts: [], t: [], w: [], p: [], pp: [] }, rain = new Map();
    for (const s of r.properties.timeseries) {
      const t = Date.parse(s.time) / 1000, d = s.data.instant.details, n = s.data.next_1_hours;
      o.ts.push(t); o.t.push(d.air_temperature ?? null); o.w.push(d.wind_speed == null ? null : d.wind_speed * 3.6);
      if (n) rain.set(t + H, [n.details.precipitation_amount ?? null, n.details.probability_of_precipitation]); // gilt für die Stunde danach
    }
    o.p = o.ts.map(t => rain.get(t)?.[0] ?? null); o.pp = o.ts.map(t => { const x = rain.get(t)?.[1]; return x == null ? null : x / 100; });
    return o;
  }

  const sky = (p, a, b, dist) => get('https://api.brightsky.dev/weather?' + q({ lat: p.lat, lon: p.lon, date: new Date(a * 1000).toISOString(), last_date: new Date(b * 1000).toISOString(), max_dist: dist, tz: 'UTC' }));
  async function mosmix(p, now) {
    const r = await sky(p, now, now + 10 * 86400, 20000), fc = new Set(r.sources.filter(s => s.observation_type === 'forecast').map(s => s.id));
    const w = r.weather.filter(x => fc.has(x.source_id)); if (!w.length) throw new Error('nicht für diesen Ort');
    return { ts: w.map(x => Date.parse(x.timestamp) / 1000), t: w.map(x => x.temperature), p: w.map(x => x.precipitation), w: w.map(x => x.wind_speed), pp: w.map(x => x.precipitation_probability == null ? null : x.precipitation_probability / 100) };
  }

  /* Nächste echte Messstation: Schweiz (MeteoSchweiz) oder Deutschland (DWD).
     Höhenunterschied zählt mit, weil er die Temperatur stark verändert. */
  const csv = s => { const l = s.trim().split(/\r?\n/), h = l[0].split(';'); return l.slice(1).map(x => { const c = x.split(';'); return Object.fromEntries(h.map((k, i) => [k, c[i]])); }); };
  const chTime = s => { const x = /(\d+)\.(\d+)\.(\d+) (\d+):(\d+)/.exec(s); return x ? Date.UTC(+x[3], x[2] - 1, +x[1], +x[4], +x[5]) / 1000 : NaN; };
  const SMN = 'https://data.geo.admin.ch/ch.meteoschweiz.ogd-smn/';
  async function station(p, now) {
    const score = s => s.dist + Math.abs(s.elev - p.elev) / 15, from = now - 30 * 86400;
    if (p.lat > 45.7 && p.lat < 47.9 && p.lon > 5.8 && p.lon < 10.6) {
      const list = csv(await get(SMN + 'ogd-smn_meta_stations.csv', 'text')).map(s => ({ id: s.station_abbr.toLowerCase(), name: s.station_name, elev: +s.station_height_masl, lat: +s.station_coordinates_wgs84_lat, lon: +s.station_coordinates_wgs84_lon }))
        .map(s => ({ ...s, dist: km(p.lat, p.lon, s.lat, s.lon) })).filter(s => score(s) < 45).sort((a, b) => score(a) - score(b));
      for (const s of list.slice(0, 3)) { // manche Stationen messen nur Wind
        const url = SMN + s.id + '/ogd-smn_' + s.id;
        const [rec, nowRows] = await Promise.all([get(url + '_h_recent.csv', 'text'), get(url + '_t_now.csv', 'text').then(csv).catch(() => [])]);
        const rows = csv(rec).map(r => ({ ts: chTime(r.reference_timestamp), t: num(r.tre200h0), p: num(r.rre150h0), w: r.fkl010h0 ? num(r.fkl010h0) * 3.6 : num(r.fu3010h0) })).filter(r => r.ts >= from);
        if (rows.filter(r => r.t != null).length < 168) continue;
        const last = nowRows.filter(r => num(r.tre200s0) != null).pop();
        return { ...s, by: 'MeteoSchweiz', mean: true, rows, obs: last ? { temp: +last.tre200s0, time: chTime(last.reference_timestamp) } : null };
      }
    }
    if (p.lat > 47 && p.lat < 55.3 && p.lon > 5.5 && p.lon < 15.3) {
      const r = await sky(p, from, now, 30000), obs = r.sources.filter(s => s.observation_type !== 'forecast').map(s => ({ id: s.id, name: s.station_name, lat: s.lat, lon: s.lon, elev: s.height, dist: s.distance / 1000 }));
      const cnt = {}; for (const x of r.weather) if (x.temperature != null) cnt[x.source_id] = (cnt[x.source_id] || 0) + 1;
      const s = obs.filter(o => cnt[o.id]).sort((a, b) => cnt[b.id] - cnt[a.id])[0];
      if (s && score(s) < 45) {
        const same = new Set(obs.filter(o => o.name === s.name).map(o => o.id));
        const rows = r.weather.filter(x => same.has(x.source_id)).map(x => ({ ts: Date.parse(x.timestamp) / 1000, t: x.temperature, p: x.precipitation, w: x.wind_speed }));
        if (rows.length > 168) {
          const c = await get('https://api.brightsky.dev/current_weather?' + q({ lat: p.lat, lon: p.lon, max_dist: 20000 })).catch(() => null), o = c && c.weather, cs = o && c.sources.find(x => x.id === o.source_id);
          return { ...s, by: 'DWD', mean: false, rows, obs: o && o.temperature != null ? { temp: o.temperature, time: Date.parse(o.timestamp) / 1000, elev: cs ? cs.height : s.elev } : null };
        }
      }
    }
    return null;
  }

  // Was sagten die Modelle vor 1, 3 und 5 Tagen – und was kam wirklich?
  async function history(p, st, now) {
    const at = st || p, V = { t: 'temperature_2m', p: 'precipitation', w: 'wind_speed_10m' }, L = root.Engine.LEADS;
    const hourly = Object.values(V).flatMap(v => [v, ...L.map(l => v + '_previous_day' + l)]);
    const o = { latitude: at.lat, longitude: at.lon, hourly: hourly.join(), models: IDS.join(), timeformat: 'unixtime', past_days: 30, forecast_days: 1 };
    if (st) o.elevation = st.elev;
    const r = await get('https://previous-runs-api.open-meteo.com/v1/forecast?' + q(o), 'json', 60000), h = r.hourly, all = h.time, n = all.filter(t => t < now - H).length, time = all.slice(0, n);
    const col = (v, m, l) => { const a = h[V[v] + (l ? '_previous_day' + l : '') + '_' + m]; return a && has(a) ? a.slice(0, n) : null; };
    const half = a => (a && st && st.mean ? a.map((x, i) => (i && x != null && a[i - 1] != null ? (x + a[i - 1]) / 2 : null)) : a); // Station misst Stundenmittel
    const f = {};
    for (const m of IDS) { const x = { t: {}, p: {}, w: {} }; let any = false; for (const v in V) for (const l of L) { const a = col(v, m, l); x[v][l] = v === 'p' ? a : half(a); any = any || !!a; } if (any) f[m] = x; }
    const truth = v => {
      if (st) { const a = align(time, st.rows.map(x => x.ts), st.rows.map(x => x[v])); if (a.filter(x => x != null).length > 168) return a; }
      const cs = IDS.map(m => (v === 'p' ? col(v, m) : half(col(v, m)))).filter(Boolean); return time.map((_, i) => root.Engine.median(cs.map(c => c[i])));
    };
    return { time, day: time.map(t => +(root.Engine.sunElevation(t - 1800, at.lat, at.lon) > 0)), T: truth('t'), P: truth('p'), W: truth('w'), f };
  }

  async function air(p) {
    const r = await get('https://air-quality-api.open-meteo.com/v1/air-quality?' + q({ latitude: p.lat, longitude: p.lon, hourly: 'european_aqi,uv_index,alder_pollen,birch_pollen,grass_pollen,ragweed_pollen', timezone: 'auto', timeformat: 'unixtime', forecast_days: 2 }));
    return r.hourly;
  }

  const store = { get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* Speicher voll oder gesperrt */ } } };

  /* Lädt alles. Fällt eine Quelle aus, rechnet der Rest weiter. */
  async function load(p, step = () => {}) {
    const now = Math.floor(Date.now() / 1000), status = [];
    const run = (name, pr) => pr.then(v => { status.push({ name, ok: true }); step(name); return v; }, e => { status.push({ name, ok: false, why: e instanceof TypeError ? 'nicht erreichbar' : e.message }); step(name); return null; });
    const later = [run('Ensembles', ensembles(p)), run('MET Norwegen', yr(p)), run('DWD MOSMIX', p.lat > 46 && p.lat < 56 && p.lon > 4 && p.lon < 17 ? mosmix(p, now) : Promise.reject(new Error('nicht für diesen Ort'))), run('Luft und UV', air(p))];
    const M = await run('Wettermodelle', models(p));
    if (!M) { await Promise.all(later); throw new Error('Die Wettermodelle sind nicht erreichbar (' + (status.find(s => s.name === 'Wettermodelle').why) + ').'); }
    if (p.elev == null) p.elev = M.elevation || 0;
    const stp = run('Messstation', station(p, now)), key = 'wetter.skill2.' + p.lat.toFixed(2) + ',' + p.lon.toFixed(2);
    const dayNo = Math.floor(now / 86400); let sk = store.get(key);
    const st = await stp;
    if (!sk || sk.day !== dayNo || (!sk.station && st)) {
      const rows = await run('Rückblick 30 Tage', history(p, st, now));
      if (rows) {
        sk = { day: dayNo, skill: root.Engine.train(rows, FAM), station: st && { name: st.name, by: st.by, dist: st.dist, elev: st.elev } };
        try { Object.keys(localStorage).filter(k => k.startsWith('wetter.skill') && (store.get(k)?.day ?? 0) < dayNo).forEach(k => localStorage.removeItem(k)); } catch { /* egal */ }
        store.set(key, sk);
      }
    } else status.push({ name: 'Rückblick 30 Tage', ok: true });
    const [E, Y, X, A] = await Promise.all(later), time = M.time, extra = {}, ens = {};
    for (const [k, s] of [['met', Y], ['mosmix', X]]) if (s) { extra[k] = {}; for (const v of ['t', 'p', 'w', 'pp']) extra[k][v] = align(time, s.ts, s[v]); }
    if (E) for (const s in E.ens) ens[s] = E.ens[s].map(m => ({ t: align(time, E.time, m.t), p: align(time, E.time, m.p) }));
    const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: M.tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    const obs = st && st.obs ? { time: st.obs.time, temp: st.obs.temp + ((st.obs.elev ?? st.elev) - p.elev) * 0.0065 } : null;
    const result = root.Engine.forecast({ time, now, lat: p.lat, lon: p.lon, dayKey: t => fmt.format(new Date(t * 1000)), fam: FAM, skill: sk && sk.skill, det: M.det, extra, ens, obs });
    return { ...result, tz: M.tz, loaded: now, status, skill: sk && sk.skill, station: sk && sk.station, obs: st && st.obs, air: A, systems: Object.keys(ens).length };
  }
  root.Daten = { load, search, station, history, NAME, store };
})(self);
