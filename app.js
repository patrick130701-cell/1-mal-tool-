{
  const $ = i => document.getElementById(i), E = self.Engine, D = self.Daten, store = D.store;
  const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  const pc = p => Math.round(p * 100) + ' %', deg = x => (Math.round(x) || 0) + '°', dec = (x, n = 1) => x.toFixed(n).replace('.', ',');
  let place = store.get('wetter.ort'), places = store.get('wetter.orte') || [], R = null, view = null, sel = 0, seq = 0;
  const f = (t, o) => new Intl.DateTimeFormat('de-CH', { timeZone: R.tz, ...o }).format(new Date(t * 1000));
  const hr = t => +f(t, { hour: '2-digit', hourCycle: 'h23' }).replace(/\D/g, ''), hh = t => hr(t) + ' Uhr';
  const wd = t => f(t, { weekday: 'long' });

  // Zoomen aus (iOS beachtet das Viewport-Verbot nicht)
  for (const e of ['gesturestart', 'gesturechange']) document.addEventListener(e, x => x.preventDefault(), { passive: false });
  document.addEventListener('touchmove', x => { if (x.touches.length > 1) x.preventDefault(); }, { passive: false });

  function drawPlaces() {
    $('orte').innerHTML = places.map((p, i) => `<button data-i="${i}" ${place && p.name === place.name ? 'aria-current="true"' : ''}>${esc(p.name)}</button>`).join('');
  }
  $('orte').onclick = e => { const b = e.target.closest('button'); if (b) go(places[b.dataset.i]); };

  function go(p) {
    place = { name: p.name, lat: +p.lat, lon: +p.lon, elev: p.elev ?? null };
    places = [place, ...places.filter(x => x.name !== place.name)].slice(0, 6);
    store.set('wetter.ort', place); store.set('wetter.orte', places);
    $('treffer').hidden = true; $('ort').value = ''; $('ort').blur(); view = null; R = null; $('inhalt').hidden = true; load();
  }

  async function load() {
    const my = ++seq; drawPlaces(); let n = 0;
    if (!R) { $('satz').textContent = place.name; $('unter').textContent = 'Quellen werden abgefragt.'; }
    try {
      const r = await D.load(place, name => { if (my === seq && !R) $('unter').textContent = `${++n} von 7 Quellen da, zuletzt: ${name}`; });
      if (my !== seq) return;
      R = r; store.set('wetter.ort', place); $('inhalt').hidden = false; draw();
    } catch (e) {
      if (my !== seq) return;
      if (R) { $('unter').textContent = 'Aktualisieren ging nicht. Stand ' + f(R.loaded, { hour: '2-digit', minute: '2-digit' }) + '.'; return; }
      $('satz').textContent = 'Keine Wetterdaten'; $('unter').innerHTML = esc(e.message) + ' Prüfe die Verbindung. <button id="nochmal"><u>Nochmal laden</u></button>'; $('nochmal').onclick = load;
    }
  }

  // Suche
  let timer, sq = 0;
  async function find() {
    const s = $('ort').value.trim(), my = ++sq, box = $('treffer'); if (s.length < 2) { box.hidden = true; return; }
    let html;
    try {
      const r = await D.search(s); if (my !== sq) return; find.r = r;
      html = r.length ? r.map((x, i) => `<button type="button" data-i="${i}">${esc(x.name)} <small>${esc([x.admin1, x.country].filter(Boolean).join(', '))}</small></button>`).join('') : '<p>Kein Ort gefunden. Prüfe die Schreibweise.</p>';
    } catch { if (my !== sq) return; html = '<p>Die Ortssuche ist nicht erreichbar.</p>'; }
    box.innerHTML = html; box.hidden = false;
  }
  $('ort').oninput = () => { clearTimeout(timer); timer = setTimeout(find, 300); };
  $('suche').onsubmit = async e => { e.preventDefault(); clearTimeout(timer); await find(); const b = $('treffer').querySelector('button'); if (b) b.click(); };
  $('treffer').onclick = e => { const b = e.target.closest('button'); if (b) { const x = find.r[b.dataset.i]; go({ name: x.name, lat: x.latitude, lon: x.longitude, elev: x.elevation }); } };
  document.addEventListener('pointerdown', e => { if (!$('suche').contains(e.target)) $('treffer').hidden = true; });
  $('hier').onclick = () => {
    const say = t => { $('unter').textContent = t; };
    if (!navigator.geolocation) return say('Dieser Browser gibt keinen Standort her. Such den Ort oben.');
    say('Standort wird bestimmt.');
    navigator.geolocation.getCurrentPosition(p => go({ name: 'Mein Standort', lat: p.coords.latitude.toFixed(4), lon: p.coords.longitude.toFixed(4) }), () => say('Kein Standort erhalten. Erlaube ihn im Browser oder such den Ort oben.'), { timeout: 12000, maximumAge: 300000 });
  };

  // Kernaussage in Worten
  function sentence() {
    const hs = R.hours.slice(R.now, R.now + 24).filter(Boolean), w = h => (h.snow ? 'Schnee' : 'Regen'); if (!hs.length) return place.name;
    const today = f(R.loaded, { day: 'numeric' }), at = h => { const start = h.t - 3600; return (f(start, { day: 'numeric' }) === today ? '' : 'morgen ') + 'gegen ' + hh(start); };
    if (hs[0].rain >= 0.55) {
      const e = hs.findIndex((h, i) => i && h.rain < 0.4);
      return `${w(hs[0])}, ${e < 0 ? 'auch in den nächsten 24 Stunden' : 'wahrscheinlich bis ' + at(hs[e]).replace('gegen ', '')}`;
    }
    const a = hs.find(h => h.rain >= 0.5); if (a) return `${w(a)} wahrscheinlich ab ${at(a).replace('gegen ', '')}`;
    const m = hs.reduce((x, y) => (y.rain > x.rain ? y : x));
    return m.rain >= 0.25 ? `Vielleicht ${w(m)}, am ehesten ${at(m)}` : 'Die nächsten 24 Stunden bleiben wahrscheinlich trocken';
  }

  function draw() {
    const h = R.hours[R.now] || R.hours.find(Boolean);
    $('satz').textContent = sentence();
    $('unter').textContent = `${place.name}, jetzt etwa ${deg(h.temp)}. Stand ${f(R.loaded, { hour: '2-digit', minute: '2-digit' })}.`;
    if (!R.days.some(d => d.key === view)) view = null;
    pick(); drawDays(); drawAir(); drawSkill();
  }
  const range = () => { const d = R.days.find(x => x.key === view); return (d ? d.idx : Array.from({ length: 25 }, (_, i) => R.now + i)).filter(i => R.hours[i]); };
  function pick() { sel = 0; if (view) { const k = range().findIndex(i => i >= R.now + (view === R.days[0].key ? 0 : 1e9)); sel = k >= 0 ? k : Math.min(13, range().length - 1); } sky(); hour(); }

  // Himmel: Farbe aus Sonnenstand und Bewölkung, Regenstriche nach Wahrscheinlichkeit
  const mixc = (a, b, k) => a.map((x, i) => Math.round(x + (b[i] - x) * k));
  function skyColor(h, low) {
    const c = (h.cloud ?? 50) / 100, s = h.sun, k = Math.min(1, Math.max(0, (s + 8) / 16));
    const clear = mixc(low ? [30, 52, 120] : [14, 28, 78], low ? [120, 186, 240] : [38, 122, 214], k), grey = mixc(low ? [40, 54, 96] : [26, 38, 78], low ? [160, 181, 206] : [98, 126, 164], k);
    let x = mixc(clear, grey, c * 0.85); const dusk = Math.max(0, 1 - Math.abs(s) / 7) * (1 - c * 0.7); if (low) x = mixc(x, [255, 170, 110], dusk * 0.8);
    return `rgb(${x})`;
  }
  let geo = null;
  function sky() {
    const svg = $('himmel').querySelector('svg'), W = $('himmel').clientWidth, H = $('himmel').clientHeight, ix = range(), hs = ix.map(i => R.hours[i]), n = hs.length; if (!W || n < 2) return;
    const pad = W > 1100 ? (W - 1044) / 2 : 22, X = i => pad + i * (W - 2 * pad) / (n - 1), foot = 92, top = 74, bot = H - foot - 34;
    let mn = Math.min(...hs.map(h => h.lo)), mx = Math.max(...hs.map(h => h.hi)); if (mx - mn < 8) { const m = (mx + mn) / 2; mn = m - 4; mx = m + 4; }
    const Y = t => bot - (t - mn) / (mx - mn) * (bot - top), step = X(1) - X(0); geo = { pad, step, n };
    const stops = low => hs.map((h, i) => `<stop offset="${(X(i) / W).toFixed(4)}" stop-color="${skyColor(h, low)}"/>`).join('');
    const path = k => hs.map((h, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(h[k]).toFixed(1)).join('');
    let r = 11; const rnd = () => (r = r * 16807 % 2147483647) / 2147483647;
    let clouds = '', drops = '', bars = '', labs = '', stars = '';
    hs.forEach((h, i) => {
      const c = (h.cloud ?? 0) / 100, x = X(i), lum = h.sun > 0 ? 255 : 150;
      if (c > 0.12) clouds += `<ellipse cx="${x.toFixed(1)}" cy="${(rnd() * 8 - 4).toFixed(1)}" rx="${(step * (0.9 + c * 0.9) + 8).toFixed(1)}" ry="${(12 + c * 48 + rnd() * 10).toFixed(1)}" fill="rgb(${lum},${lum},${Math.min(255, lum + 20)})" opacity="${(0.12 + c * 0.2).toFixed(2)}"/>`;
      if (h.sun < -8 && c < 0.6) for (let k = 0; k < 3; k++) stars += `<circle cx="${(x + (rnd() - 0.5) * step).toFixed(1)}" cy="${(rnd() * (H - foot) * 0.6 + 8).toFixed(1)}" r="${(0.7 + rnd()).toFixed(1)}" fill="#fff" opacity="${(0.8 * (1 - c)).toFixed(2)}"/>`;
      if (i && h.rain > 0.15) {
        const cnt = Math.round(h.rain ** 1.5 * step * 0.85), len = 9 + Math.min(20, h.mm * 9);
        for (let k = 0; k < cnt; k++) { const a = X(i - 1) + rnd() * step, y = 46 + rnd() * (H - foot - 90); drops += h.snow ? `<circle cx="${a.toFixed(1)}" cy="${y.toFixed(1)}" r="2" fill="#fff"/>` : `<path d="M${a.toFixed(1)} ${y.toFixed(1)}l${(-len * 0.25).toFixed(1)} ${len.toFixed(1)}"/>`; }
      }
      const bh = Math.max(2, (h.rain ?? 0) * 38);
      if (i) bars += `<rect x="${(X(i - 1) + 1).toFixed(1)}" y="${(H - 24 - bh).toFixed(1)}" width="${Math.max(1, step - 2).toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${h.rain >= 0.5 ? '#7fb2ff' : '#4f74bd'}"/>`;
      const every = W < 600 ? 4 : 3;
      if (i % every === 0 && i < n) {
        const an = i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle', q = i === 0 ? x - 6 : i === n - 1 ? x + 6 : x;
        labs += `<text x="${q}" y="${H - 7}" text-anchor="${an}" font-size="13" fill="#b9c8ee">${i === 0 && !view ? 'jetzt' : hr(h.t)}</text><text class="t" x="${q}" y="${(Y(h.hi) - 9).toFixed(1)}" text-anchor="${an}">${deg(h.temp)}</text>`;
        if (i) labs += `<text x="${X(i) - step / 2}" y="${H - 29 - bh}" text-anchor="middle" font-size="13" fill="#fff">${Math.round((h.rain ?? 0) * 100)}</text>`;
      }
    });
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.innerHTML = `<defs><linearGradient id="g1">${stops(0)}</linearGradient><linearGradient id="g2">${stops(1)}</linearGradient><linearGradient id="m" x2="0" y2="1"><stop stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient><mask id="mm"><rect width="${W}" height="${H - foot}" fill="url(#m)"/></mask><filter id="w" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="7"/></filter></defs>
<style>.t{font-size:17px;font-weight:800;fill:#fff;paint-order:stroke;stroke:#14275c;stroke-opacity:.55;stroke-width:4px;stroke-linejoin:round}</style>
<rect width="${W}" height="${H - foot}" fill="url(#g1)"/><rect width="${W}" height="${H - foot}" fill="url(#g2)" mask="url(#mm)"/>${stars}<g filter="url(#w)">${clouds}</g><g stroke="#e3efff" stroke-width="1.6" stroke-linecap="round" opacity=".75">${drops}</g>
<path d="${path('hi')}${hs.map((h, i) => 'L' + X(n - 1 - i).toFixed(1) + ' ' + Y(hs[n - 1 - i].lo).toFixed(1)).join('')}Z" fill="#fff" opacity=".3"/><path d="${path('temp')}" fill="none" stroke="#14275c" stroke-opacity=".35" stroke-width="7" stroke-linejoin="round"/><path d="${path('temp')}" fill="none" stroke="#ffd23f" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>
<rect y="${H - foot}" width="${W}" height="${foot}" fill="#14275c"/><text x="${pad - 6}" y="${H - foot + 17}" font-size="13" fill="#b9c8ee">Regenwahrscheinlichkeit in %</text>${bars}${labs}<g id="zeiger"></g>`;
    geo.Y = Y; geo.H = H; cursor();
  }
  function cursor() {
    const h = R.hours[range()[sel]], z = $('zeiger'); if (!z || !h) return; const x = geo.pad + sel * geo.step;
    z.innerHTML = `<path d="M${x} 0V${geo.H - 24}" stroke="#fff" stroke-width="1.5" opacity=".8"/><circle cx="${x}" cy="${geo.Y(h.temp)}" r="7" fill="#ffd23f" stroke="#14275c" stroke-width="3"/>`;
    const s = $('himmel'); s.setAttribute('aria-valuemin', 0); s.setAttribute('aria-valuemax', geo.n - 1); s.setAttribute('aria-valuenow', sel); s.setAttribute('aria-valuetext', `${wd(h.t)} ${hh(h.t)}, ${deg(h.temp)}, Regen ${pc(h.rain ?? 0)}`);
  }
  function hour() {
    const h = R.hours[range()[sel]]; if (!h) return;
    const w = h.snow ? 'Schnee' : 'Regen', more = [];
    if (h.thunder >= 0.15) more.push(`Gewitter: ${pc(h.thunder)} der Modellstimmen`); if (h.fog >= 0.3) more.push(`Nebel: ${pc(h.fog)} der Modellstimmen`);
    $('stunde').innerHTML = `<p class="wann">${wd(h.t)}, ${hh(h.t)}${more.length ? '. ' + more.join('. ') : ''}</p>
<p><b>${deg(h.temp)}</b><span>80 % sicher zwischen ${deg(h.lo)} und ${deg(h.hi)}</span></p>
<p><b>${pc(h.rain ?? 0)} ${w}</b><span>${h.yes} von ${h.of} Modellen sagen ${w}${h.mmHi >= 0.1 ? `, kaum mehr als ${dec(h.mmHi)} mm` : ''}</span></p>
<p><b>${h.wind == null ? '–' : Math.round(h.wind) + ' km/h'}</b><span>Wind${h.gust == null ? '' : `, Böen bis ${Math.round(h.gust)} km/h`}</span></p>
<p><b>${h.cloud == null ? '–' : Math.round(h.cloud) + ' %'}</b><span>Wolken${h.hum == null ? '' : `, Luftfeuchte ${Math.round(h.hum)} %`}</span></p>`;
  }
  const move = x => { if (!geo) return; const k = Math.min(geo.n - 1, Math.max(0, Math.round((x - $('himmel').getBoundingClientRect().left - geo.pad) / geo.step))); if (k !== sel) { sel = k; cursor(); hour(); } };
  $('himmel').onpointerdown = e => move(e.clientX); $('himmel').onpointermove = e => { if (e.pointerType === 'mouse' || e.buttons) move(e.clientX); };
  $('himmel').onkeydown = e => { const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (d && geo) { e.preventDefault(); sel = Math.min(geo.n - 1, Math.max(0, sel + d)); cursor(); hour(); } };

  function icon(d) {
    const c = d.cloud ?? 50, wet = d.rain >= 0.5 && d.mm >= 0.2;
    return `<svg viewBox="0 0 34 34" aria-hidden="true">${c < 80 ? `<circle cx="${c < 30 ? 17 : 21}" cy="${c < 30 ? 17 : 12}" r="${c < 30 ? 9 : 7}" fill="#ffc928"/>` : ''}${c >= 30 ? `<path d="M9 25a6 6 0 0 1 0-12 8 8 0 0 1 15 1 5.5 5.5 0 0 1 1 11z" fill="light-dark(#8ea3c9,#b4c4e8)"/>` : ''}${wet ? (d.snow ? '<g fill="var(--regen)"><circle cx="11" cy="30" r="1.8"/><circle cx="17" cy="31" r="1.8"/><circle cx="23" cy="30" r="1.8"/></g>' : '<path d="M12 27l-2 6M18 27l-2 6M24 27l-2 6" stroke="var(--regen)" stroke-width="2.2" stroke-linecap="round"/>') : ''}${d.thunder > 0.3 ? '<path d="M18 17l-5 8h4l-2 7 7-10h-4l3-5z" fill="#ffc928"/>' : ''}</svg>`;
  }
  function drawDays() {
    const mn = Math.min(...R.days.map(d => d.lo.lo)) - 1, mx = Math.max(...R.days.map(d => d.hi.hi)) + 1, P = x => Math.min(96, Math.max(4, (x - mn) / (mx - mn) * 100));
    $('tage').innerHTML = R.days.map((d, k) => {
      const mm = d.mmHi < 0.2 ? 'trocken' : d.mmLo < 0.2 ? `bis ${dec(d.mmHi, d.mmHi < 10 ? 1 : 0)} mm` : `${dec(d.mmLo, 0)}–${dec(d.mmHi, 0)} mm`;
      return `<button data-k="${d.key}" aria-pressed="${view === d.key}"><span><strong>${k === 0 ? 'Heute' : k === 1 ? 'Morgen' : wd(d.t)}</strong><small>${f(d.t, { day: 'numeric', month: 'numeric' })}${d.gust >= 50 ? ` Böen ${Math.round(d.gust)}` : ''}</small></span><span class="pr">${pc(d.rain)}<small>${mm}</small></span><span class="spur"><i class="weit" style="left:${P(d.lo.lo)}%;right:${100 - P(d.hi.hi)}%"></i><i class="kern" style="left:${P(d.lo.m)}%;right:${100 - P(d.hi.m)}%"></i><em style="left:${P(d.lo.m)}%">${deg(d.lo.m)}</em>${P(d.hi.m) - P(d.lo.m) > 13 ? `<em style="left:${P(d.hi.m)}%">${deg(d.hi.m)}</em>` : `<em style="left:${P(d.hi.m)}%;top:26px">${deg(d.hi.m)}</em>`}</span>${icon(d)}</button>`;
    }).join('');
  }
  $('tage').onclick = e => { const b = e.target.closest('button'); if (!b) return; view = view === b.dataset.k ? null : b.dataset.k; pick(); drawDays(); $('himmel').scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' }); };

  function drawAir() {
    const a = R.air, box = $('luft'); box.hidden = !a; if (!a) return;
    const i = Math.max(0, a.time.findIndex(t => t >= R.loaded)), aq = a.european_aqi?.[i], uv = Math.max(...(a.uv_index || []).slice(i, i + 24).filter(x => x != null), 0);
    const word = aq == null ? '' : aq <= 20 ? 'gut' : aq <= 40 ? 'ordentlich' : aq <= 60 ? 'mässig' : aq <= 80 ? 'schlecht' : 'sehr schlecht';
    const pol = [['alder', 'Erle'], ['birch', 'Birke'], ['grass', 'Gräser'], ['ragweed', 'Ambrosia']].map(([k, n]) => [n, Math.max(...(a[k + '_pollen'] || []).slice(i, i + 24).filter(x => x != null), 0)]).filter(x => x[1] >= 1).sort((x, y) => y[1] - x[1]);
    box.innerHTML = `<h2>Luft, UV und Pollen</h2><div class="zahlen">${aq == null ? '' : `<p><b>${Math.round(aq)}</b>Luftindex, ${word}</p>`}<p><b>${dec(uv)}</b>höchster UV-Index in 24 Stunden</p><p><b>${pol.length ? pol[0][0] : 'Keine'}</b>${pol.length ? `Pollen, bis ${Math.round(pol[0][1])} pro m³${pol[1] ? ', dazu ' + pol.slice(1).map(x => x[0]).join(', ') : ''}` : 'nennenswerten Pollen gemeldet'}</p></div>`;
  }

  function drawSkill() {
    const T = R.skill && R.skill.test, s = R.station, w = Object.entries(R.weights).sort((a, b) => b[1] - a[1]), mx = w.length ? w[0][1] : 1;
    const avg = T && T.single.reduce((a, x) => a + x.mae, 0) / T.single.length;
    let h = `<h2>Wie genau das hier ist</h2>`;
    if (T) h += `<p class="leise">${s ? `Verglichen mit echten Messungen der Station ${esc(s.name)} (${s.by}, ${dec(s.dist, 0)} km entfernt).` : 'Hier gibt es keine angebundene Messstation. Verglichen wird mit dem Mittel der neuesten Modellläufe, die echten Fehler sind also eher grösser.'} Getestet an ${T.days} Tagen, die nicht ins Lernen eingeflossen sind, jeweils einen Tag im Voraus.</p>
<div class="zahlen"><p><b>${dec(T.mae)}°</b>mittlerer Temperaturfehler dieser App</p><p><b>${dec(T.single[0].mae)}°</b>bestes Einzelmodell: ${esc(D.NAME[T.single[0].id])}</p><p><b>${dec(avg)}°</b>Durchschnitt aller Modelle</p>${T.hit == null ? '' : `<p><b>${pc(T.hit)}</b>der Stunden richtig als nass oder trocken erkannt</p>`}</div>`;
    else h += '<p class="leise">Der Rückblick der letzten 30 Tage fehlt gerade. Alle Modelle zählen deshalb ähnlich viel.</p>';
    h += `<h3>So viel zählt jede Quelle gerade für die Temperatur</h3><p class="leise">Wer hier zuletzt besser lag, zählt mehr. Dazu kommen ${R.members} Ensemble-Läufe aus ${R.systems} Systemen; ihr Anteil wächst, je weiter die Vorhersage reicht.${w.some(x => x[1] < 0.005) ? ' Zurzeit unter 1 %: ' + w.filter(x => x[1] < 0.005).map(x => esc(D.NAME[x[0]])).join(', ') + '.' : ''}</p>` + w.filter(x => x[1] >= 0.005).map(([m, x]) => `<div class="modell"><span>${esc(D.NAME[m])}</span><i style="width:${x / mx * 100}%"></i><span>${pc(x)}</span></div>`).join('');
    const bad = R.status.filter(x => !x.ok); if (bad.length) h += `<p class="aus">Gerade ohne: ${bad.map(x => esc(`${x.name} (${x.why})`)).join(', ')}.</p>`;
    $('guete').innerHTML = h;
  }

  const ro = new ResizeObserver(() => { if (R) sky(); }); ro.observe($('himmel'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && place && R && Date.now() / 1000 - R.loaded > 900) load(); });
  setInterval(() => { if (!document.hidden && place && R && Date.now() / 1000 - R.loaded > 900) load(); }, 60000);
  drawPlaces(); if (place) load();
}
