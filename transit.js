/* Tinoco DriveOS — Transporte público (Metro, Metrobús, Trolebús, Cablebús, Tren Ligero, Suburbano,
   Tren El Insurgente, RTP y corredores) con el GTFS oficial de la CDMX, calculado EN EL DISPOSITIVO,
   + opciones de Uber y DiDi.

   Tiempos de espera: el GTFS de la CDMX publica FRECUENCIAS (p. ej. "cada 4 min"), no horarios exactos
   ni posiciones en vivo; por eso la espera es un estimado (media frecuencia). */
'use strict';

const AGENCY = {
  METRO: { name: 'Metro', icon: 'train-front', prefix: 'L' },
  MB: { name: 'Metrobús', icon: 'bus-front', prefix: 'MB ' },
  TROLE: { name: 'Trolebús', icon: 'bus', prefix: 'T ' },
  CBB: { name: 'Cablebús', icon: 'cable-car', prefix: 'CB ' },
  TL: { name: 'Tren Ligero', icon: 'tram-front', prefix: 'TL' },
  SUB: { name: 'Suburbano', icon: 'train-front', prefix: 'S' },
  INTERURBANO: { name: 'El Insurgente', icon: 'train-front', prefix: '' },
  RTP: { name: 'RTP', icon: 'bus', prefix: 'RTP ' },
  CC: { name: 'Corredor', icon: 'bus', prefix: '' },
};
const WALK_MS = 1.25;            // velocidad a pie (m/s)
const MAX_ACCESS_M = 1100;       // caminar al inicio / final
const MAX_TRANSFER_M = 320;      // caminar entre andenes / paradas
let NET = null;                  // red cargada

async function loadNetwork() {
  if (NET) return NET;
  const raw = await (await fetch('data/transit_cdmx.json')).json();
  const stops = raw.stops;
  const patterns = [];
  raw.routes.forEach((r) => r.p.forEach((p) => patterns.push({ route: r, ...p })));
  const byStop = Array.from({ length: stops.length }, () => []);
  patterns.forEach((p, pi) => p.s.forEach((s, pos) => { if (pos < p.s.length - 1) byStop[s].push([pi, pos]); }));
  // Cuadrícula para buscar paradas cercanas rápido.
  const grid = new Map();
  const cellOf = (lat, lng) => `${Math.floor(lat / 0.004)}:${Math.floor(lng / 0.004)}`;
  stops.forEach((s, i) => { const k = cellOf(s[1], s[2]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
  NET = { stops, patterns, byStop, grid, cellOf, routes: raw.routes };
  return NET;
}
function nearbyStops(p, maxM) {
  const { stops, grid } = NET;
  const out = [];
  const r = Math.ceil(maxM / 440);
  const cy = Math.floor(p.lat / 0.004), cx = Math.floor(p.lng / 0.004);
  for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
    (grid.get(`${cy + dy}:${cx + dx}`) || []).forEach((i) => {
      const d = dist(p, { lat: stops[i][1], lng: stops[i][2] });
      if (d <= maxM) out.push([i, d]);
    });
  }
  return out;
}
function headwayAt(p, tSec) {
  const day = tSec % 86400;
  const w = p.w.find(([a, b]) => day >= a && day < b) || p.w[0];
  return w ? w[2] : 600;
}

// ---------------------------------------------------------------- Montículo binario
class Heap {
  constructor() { this.a = []; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i > 0) { const j = (i - 1) >> 1; if (a[j][0] <= a[i][0]) break; [a[i], a[j]] = [a[j], a[i]]; i = j; } }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m; } }
    return top;
  }
  get size() { return this.a.length; }
}

/**
 * Busca el mejor itinerario (Dijkstra sobre estados: a pie en parada / arriba de una línea).
 * opts.transferPenalty: castigo por transbordo (s); opts.banned: rutas prohibidas; opts.walkFactor.
 */
function plan(from, to, { transferPenalty = 240, banned = new Set(), walkFactor = 1.3, nowSec } = {}) {
  const { stops, patterns, byStop } = NET;
  const best = new Map();
  const prev = new Map();
  const heap = new Heap();
  const relax = (key, cost, parent, info) => {
    if (cost >= (best.get(key) ?? Infinity)) return;
    best.set(key, cost); prev.set(key, [parent, info]); heap.push([cost, key]);
  };
  nearbyStops(from, MAX_ACCESS_M).forEach(([i, d]) => relax(`a${i}`, (d * walkFactor) / WALK_MS, 'O', { walk: d }));
  const destStops = new Map(nearbyStops(to, MAX_ACCESS_M).map(([i, d]) => [i, d]));
  let bestDest = Infinity, bestDestKey = null;
  const direct = dist(from, to);
  if (direct < 2000) { bestDest = (direct * walkFactor) / WALK_MS; bestDestKey = 'O'; }

  while (heap.size) {
    const [cost, key] = heap.pop();
    if (cost > (best.get(key) ?? Infinity) || cost >= bestDest) continue;
    const kind = key[0];
    if (kind === 'r') {
      const [pi, pos] = key.slice(1).split(':').map(Number);
      const p = patterns[pi];
      if (pos + 1 < p.s.length) relax(`r${pi}:${pos + 1}`, cost + Math.max(20, p.t[pos + 1] - p.t[pos]), key, null);
      relax(`b${p.s[pos]}`, cost, key, { alight: true });
      continue;
    }
    const stop = Number(key.slice(1));
    // a = llegué a pie desde el origen (sin abordar); b = me bajé de una línea; c = caminé entre paradas
    if (destStops.has(stop) && kind !== 'a') {
      const total = cost + (destStops.get(stop) * walkFactor) / WALK_MS;
      if (total < bestDest) { bestDest = total; bestDestKey = key; }
    }
    byStop[stop].forEach(([pi, pos]) => {
      const p = patterns[pi];
      if (banned.has(p.route.id)) return;
      const wait = headwayAt(p, (nowSec + cost) | 0) / 2;
      relax(`r${pi}:${pos}`, cost + wait + 30 + (kind === 'a' ? 0 : transferPenalty), key, { board: pi, wait, pos });
    });
    if (kind === 'b') {
      nearbyStops({ lat: stops[stop][1], lng: stops[stop][2] }, MAX_TRANSFER_M).forEach(([j, d]) => {
        if (j !== stop) relax(`c${j}`, cost + (d * walkFactor) / WALK_MS + 45, key, { walk: d });
      });
    }
  }
  if (!bestDestKey) return null;
  if (bestDestKey === 'O') return { legs: [{ type: 'walk', meters: direct, secs: direct * walkFactor / WALK_MS, a: from, b: to }], total: bestDest, transfers: 0, walkM: direct };

  // Reconstrucción
  const chain = [];
  let k = bestDestKey;
  while (k && k !== 'O') { const [par, info] = prev.get(k); chain.push([k, info]); k = par; }
  chain.reverse();
  const legs = [];
  const firstStop = Number(chain[0][0].slice(1));
  const accessM = chain[0][1].walk;
  legs.push({ type: 'walk', meters: accessM, secs: accessM * walkFactor / WALK_MS, a: from, b: stopLL(firstStop), toName: stops[firstStop][0] });
  let ride = null;
  chain.forEach(([key, info]) => {
    if (info?.board != null) {
      ride = { type: 'ride', pi: info.board, fromPos: info.pos, toPos: info.pos, wait: info.wait };
    } else if (key[0] === 'r' && ride) {
      ride.toPos = Number(key.split(':')[1]);
    } else if (info?.alight && ride) {
      legs.push(finishRide(ride));
      ride = null;
    } else if (key[0] === 'c') {
      const s = Number(key.slice(1));
      const last = legs[legs.length - 1];
      legs.push({ type: 'walk', meters: info.walk, secs: info.walk * walkFactor / WALK_MS + 45, a: last.b, b: stopLL(s), toName: stops[s][0], transfer: true });
    }
  });
  const lastStop = Number(bestDestKey.slice(1));
  const egress = destStops.get(lastStop);
  legs.push({ type: 'walk', meters: egress, secs: egress * walkFactor / WALK_MS, a: stopLL(lastStop), b: to, toName: 'tu destino' });
  const rides = legs.filter((l) => l.type === 'ride');
  return {
    legs: legs.filter((l) => l.type === 'ride' || l.meters > 25),
    total: legs.reduce((t, l) => t + l.secs + (l.wait || 0), 0),
    transfers: Math.max(0, rides.length - 1),
    walkM: legs.filter((l) => l.type === 'walk').reduce((t, l) => t + l.meters, 0),
  };
}
const stopLL = (i) => ({ lat: NET.stops[i][1], lng: NET.stops[i][2] });
function finishRide(r) {
  const p = NET.patterns[r.pi];
  const a = p.s[r.fromPos], b = p.s[r.toPos];
  return {
    type: 'ride', route: p.route, headsign: p.h, wait: r.wait, headway: r.wait * 2,
    secs: p.t[r.toPos] - p.t[r.fromPos], nStops: r.toPos - r.fromPos,
    fromName: NET.stops[a][0], toName: NET.stops[b][0], a: stopLL(a), b: stopLL(b),
    geom: sliceShape(p.g, stopLL(a), stopLL(b)),
  };
}
function sliceShape(g, a, b) {
  const near = (pt) => { let bi = 0, bd = Infinity; g.forEach((c, i) => { const d = dist(pt, { lng: c[0], lat: c[1] }); if (d < bd) { bd = d; bi = i; } }); return bi; };
  const i = near(a), j = near(b);
  const seg = i <= j ? g.slice(i, j + 1) : g.slice(j, i + 1).reverse();
  return seg.length > 1 ? seg : [[a.lng, a.lat], [b.lng, b.lat]];
}

/** Varias opciones: la mejor, con menos transbordos y sin la línea principal (alternativas reales). */
async function planAll(from, to) {
  await loadNetwork();
  const now = new Date();
  const nowSec = now.getHours() * 3600 + now.getMinutes() * 60;
  const out = [];
  const seen = new Set();
  const add = (it, tag) => {
    if (!it) return;
    const sig = it.legs.filter((l) => l.type === 'ride').map((l) => l.route.id).join('>') || 'walk';
    if (seen.has(sig)) return;
    seen.add(sig); it.tag = tag; out.push(it);
  };
  const base = plan(from, to, { nowSec });
  add(base, 'Más rápida');
  add(plan(from, to, { nowSec, transferPenalty: 900 }), 'Menos transbordos');
  add(plan(from, to, { nowSec, walkFactor: 2.4 }), 'Menos caminata');
  let banned = new Set();
  let cur = base;
  for (let k = 0; k < 3 && cur; k++) {
    const main = cur.legs.filter((l) => l.type === 'ride').sort((x, y) => y.secs - x.secs)[0];
    if (!main) break;
    banned = new Set([...banned, main.route.id]);
    cur = plan(from, to, { nowSec, banned });
    add(cur, 'Alternativa');
  }
  return out.sort((a, b) => a.total - b.total);
}

// ---------------------------------------------------------------- UI: pestañas en la hoja de rutas
let mode = S.travelMode || 'drive';
let transitResults = [];
let transitSel = 0;
const tabs = document.createElement('div');
tabs.className = 'mode-tabs';
tabs.innerHTML = `<button data-m="drive"><i data-lucide="car"></i> ${isMoto() ? 'Moto' : 'Auto'}</button>
  <button data-m="transit"><i data-lucide="train-front"></i> Transporte</button>
  <button data-m="ride"><i data-lucide="smartphone"></i> Uber / DiDi</button>`;
$('routesTitle').parentElement.before(tabs);
const transitBox = document.createElement('div');
transitBox.className = 'transit-box hidden';
$('routeCards').after(transitBox);
tabs.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setMode(b.dataset.m); });

function setMode(m, fromRequest = false) {
  mode = m; S.travelMode = m; saveSettings();
  tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.m === m));
  const drive = m === 'drive';
  ['routeCards', 'chkTolls'].forEach((id) => { const el = id === 'chkTolls' ? $(id).parentElement : $(id); el.classList.toggle('hidden', !drive); });
  document.querySelector('.sort-chips')?.classList.toggle('hidden', !drive);
  transitBox.classList.toggle('hidden', drive);
  $('btnSimulate').classList.toggle('hidden', !drive);
  map.getSource('transit')?.setData(EMPTY);
  if (drive) { drawRoutes(); if (!fromRequest) $('routesTitle').textContent = `${state.routes.length} rutas`; return; }
  map.getSource('routes')?.setData(EMPTY); map.getSource('route-sel')?.setData(EMPTY);
  if (m === 'transit') runTransit(); else renderRide();
}

async function runTransit() {
  if (!state.dest) return;
  $('routesTitle').textContent = 'Buscando en Metro, Metrobús, Trolebús…';
  transitBox.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>';
  try {
    const t0 = performance.now();
    transitResults = await planAll(origin(), state.dest);
    transitSel = 0;
    $('routesTitle').textContent = transitResults.length ? `${transitResults.length} opciones en transporte · ${Math.round(performance.now() - t0)} ms` : 'Sin opciones en transporte';
    renderTransit();
  } catch (e) {
    $('routesTitle').textContent = 'No pude calcular el transporte';
    transitBox.innerHTML = '<p class="muted">Revisa tu conexión (la red de transporte se descarga una vez, ~1.4 MB).</p>';
  }
}

function badge(route) {
  const a = AGENCY[route.a] || AGENCY.CC;
  const label = route.a === 'METRO' ? `L${route.n}` : route.a === 'CC' || route.a === 'RTP' ? route.n : `${a.prefix}${route.n}`.trim();
  return `<span class="line-badge" style="background:${route.c};color:${route.tc}"><i data-lucide="${a.icon}"></i>${label}</span>`;
}
function renderTransit() {
  transitBox.innerHTML = '';
  const now = Date.now();
  transitResults.forEach((it, i) => {
    const card = document.createElement('div');
    card.className = `route-card transit${i === transitSel ? ' sel' : ''}`;
    card.style.setProperty('--i', i);
    const rides = it.legs.filter((l) => l.type === 'ride');
    const chain = it.legs.map((l) => (l.type === 'ride' ? badge(l.route) : `<span class="walk-chip"><i data-lucide="footprints"></i>${Math.max(1, Math.round(l.secs / 60))}</span>`)).join('<i data-lucide="chevron-right" class="sep"></i>');
    const firstRide = rides[0];
    card.innerHTML = `
      <div class="row between"><div class="time">${fmtMin(it.total)}</div><span class="tag good">${it.tag}</span></div>
      <div class="eta">Llegas ${fmtClock(new Date(now + it.total * 1000))} · ${it.transfers} ${it.transfers === 1 ? 'transbordo' : 'transbordos'} · ${fmtDist(it.walkM)} a pie</div>
      <div class="chain">${chain}</div>
      ${firstRide ? `<div class="next-dep"><i data-lucide="clock"></i> ${AGENCY[firstRide.route.a]?.name || ''} pasa cada ~${Math.max(1, Math.round(firstRide.headway / 60))} min · espera aprox. ${Math.max(1, Math.round(firstRide.wait / 60))} min</div>` : ''}
      <ol class="steps hidden"></ol>`;
    const ol = card.querySelector('.steps');
    it.legs.forEach((l) => {
      const li = document.createElement('li');
      li.innerHTML = l.type === 'ride'
        ? `${badge(l.route)} <span></span>`
        : '<i data-lucide="footprints"></i> <span></span>';
      li.lastChild.textContent = l.type === 'ride'
        ? `Toma dirección ${l.headsign}. Sube en ${l.fromName} y baja en ${l.toName} (${l.nStops} ${l.nStops === 1 ? 'parada' : 'paradas'}, ${fmtMin(l.secs)}).`
        : `Camina ${fmtDist(l.meters)} (${fmtMin(l.secs)}) a ${l.toName || 'la parada'}.`;
      ol.appendChild(li);
    });
    card.addEventListener('click', () => {
      transitSel = i;
      transitBox.querySelectorAll('.route-card').forEach((c, k) => { c.classList.toggle('sel', k === i); c.querySelector('.steps').classList.toggle('hidden', k !== i); });
      drawTransit(it);
    });
    transitBox.appendChild(card);
  });
  if (transitResults[0]) { transitBox.querySelector('.steps')?.classList.remove('hidden'); drawTransit(transitResults[0]); }
  const note = document.createElement('p');
  note.className = 'muted small';
  note.textContent = 'Datos: GTFS oficial de la CDMX (SEMOVI). Las esperas son estimadas con la frecuencia publicada: el gobierno no publica llegadas en tiempo real. Mexibús y Mexicable (Edomex) aún no tienen datos abiertos.';
  transitBox.appendChild(note);
}

function drawTransit(it) {
  if (!map.getSource('transit')) return;
  const feats = it.legs.map((l) => ({
    type: 'Feature', properties: { kind: l.type, color: l.type === 'ride' ? l.route.c : '#C9D1D9' },
    geometry: { type: 'LineString', coordinates: l.type === 'ride' ? l.geom : [[l.a.lng, l.a.lat], [l.b.lng, l.b.lat]] },
  }));
  it.legs.filter((l) => l.type === 'ride').forEach((l) => {
    feats.push({ type: 'Feature', properties: { kind: 'stop', color: l.route.c }, geometry: { type: 'Point', coordinates: [l.a.lng, l.a.lat] } });
    feats.push({ type: 'Feature', properties: { kind: 'stop', color: l.route.c }, geometry: { type: 'Point', coordinates: [l.b.lng, l.b.lat] } });
  });
  map.getSource('transit').setData({ type: 'FeatureCollection', features: feats });
  const b = new mapboxgl.LngLatBounds();
  feats.forEach((f) => (f.geometry.type === 'Point' ? [f.geometry.coordinates] : f.geometry.coordinates).forEach((c) => b.extend(c)));
  map.fitBounds(b, { padding: { top: 150, bottom: Math.min(innerHeight * 0.5, 420), left: innerWidth > 900 ? 470 : 40, right: 70 }, pitch: 0, duration: 900 });
}
map.on('style.load', () => {
  if (map.getSource('transit')) return;
  map.addSource('transit', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'transit-walk', type: 'line', source: 'transit', slot: 'top', filter: ['==', ['get', 'kind'], 'walk'],
    layout: { 'line-cap': 'round' }, paint: { 'line-color': '#C9D1D9', 'line-width': 4, 'line-dasharray': [0.6, 1.6], 'line-emissive-strength': 1 } });
  map.addLayer({ id: 'transit-ride-casing', type: 'line', source: 'transit', slot: 'top', filter: ['==', ['get', 'kind'], 'ride'],
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#0A0A0A', 'line-width': 11, 'line-emissive-strength': 1 } });
  map.addLayer({ id: 'transit-ride', type: 'line', source: 'transit', slot: 'top', filter: ['==', ['get', 'kind'], 'ride'],
    layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 7, 'line-emissive-strength': 1 } });
  map.addLayer({ id: 'transit-stops', type: 'circle', source: 'transit', slot: 'top', filter: ['==', ['get', 'kind'], 'stop'],
    paint: { 'circle-radius': 7, 'circle-color': '#fff', 'circle-stroke-color': ['get', 'color'], 'circle-stroke-width': 4, 'circle-emissive-strength': 1 } });
});

// ---------------------------------------------------------------- Uber / DiDi
function renderRide() {
  const d = state.dest;
  const car = state.routes.reduce((a, b) => (!a || b.duration < a.duration ? b : a), null);
  $('routesTitle').textContent = 'Viaje en app';
  const o = origin();
  const uber = `https://m.uber.com/ul/?action=setPickup&pickup[latitude]=${o.lat}&pickup[longitude]=${o.lng}&dropoff[latitude]=${d.lat}&dropoff[longitude]=${d.lng}&dropoff[nickname]=${encodeURIComponent(d.name)}`;
  const didi = /android/i.test(navigator.userAgent)
    ? 'intent://#Intent;package=com.didiglobal.passenger;S.browser_fallback_url=https%3A%2F%2Fweb.didiglobal.com%2Fmx%2F;end'
    : 'https://web.didiglobal.com/mx/';
  transitBox.innerHTML = `
    <div class="ride-info">${car ? `<b>${fmtMin(car.duration)}</b> en auto con el tráfico de ahora · ${fmtDist(car.distance)}` : 'Calcula primero la ruta en auto para ver el tiempo.'}</div>
    <div class="ride-grid">
      <a class="ride-btn uber" href="${uber}" target="_blank" rel="noopener"><span class="rb-logo">Uber</span><span>Pedir con el destino ya puesto</span></a>
      <a class="ride-btn didi" href="${didi}" target="_blank" rel="noopener"><span class="rb-logo">DiDi</span><span>Abrir la app (pega el destino)</span></a>
    </div>
    <button id="copyDest" class="btn"><i data-lucide="copy"></i> Copiar dirección del destino</button>
    <p class="muted small">El precio y la llegada del conductor los da cada app. DiDi no permite abrir su app con el destino ya escrito; copia la dirección y pégala.</p>`;
  $('copyDest').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(`${d.name}${d.address ? `, ${d.address}` : ''}`); toast('Dirección copiada'); } catch { toast('No pude copiar'); }
  });
}

// ---------------------------------------------------------------- Guía en transporte ("Iniciar")
let guide = null;
$('btnStart').addEventListener('click', (e) => {
  if (mode === 'drive') return;
  e.stopImmediatePropagation();
  if (mode === 'ride') { transitBox.querySelector('.ride-btn')?.click(); return; }
  const it = transitResults[transitSel];
  if (!it) return;
  guide = { it, leg: 0, warned: false };
  setView('map');
  announceLeg();
  toast('Guía de transporte activa: te aviso cuándo bajar.', 4000);
}, true);
function legText(l) {
  if (l.type === 'walk') return `Camina ${fmtDistSpoken(l.meters)} a ${l.toName || 'la parada'}.`;
  const a = AGENCY[l.route.a]?.name || '';
  const line = l.route.a === 'METRO' ? `la Línea ${l.route.n} del Metro` : `${a} ${l.route.n}`;
  return `Toma ${line}, dirección ${l.headsign}, en ${l.fromName}. Baja en ${l.toName}, en ${l.nStops} ${l.nStops === 1 ? 'parada' : 'paradas'}.`;
}
function announceLeg() {
  const l = guide?.it.legs[guide.leg];
  if (!l) return;
  say(legText(l), true, 'nav');
  $('navInstr').textContent = legText(l);
}
setInterval(() => {
  if (!guide || !state.pos) return;
  const l = guide.it.legs[guide.leg];
  if (!l) { guide = null; return; }
  const d = dist(state.pos, l.b);
  if (l.type === 'ride' && d < 900 && !guide.warned) {
    guide.warned = true;
    say(`Prepárate: tu bajada es ${l.toName}. Ya casi llegas.`, true, 'radar');
    toast(`Bájate en ${l.toName}`, 6000);
  }
  if (d < (l.type === 'ride' ? 150 : 50)) {
    guide.leg++; guide.warned = false;
    if (guide.leg >= guide.it.legs.length) { say('Llegaste a tu destino. ¡Buen viaje!', true, 'ok'); splash('¡LLEGASTE!', state.dest?.name || ''); guide = null; return; }
    announceLeg();
  }
}, 3000);

// Al abrir rutas, respeta el modo elegido.
const transitBaseRequest = requestRoutes;
requestRoutes = async function requestRoutesWithMode() {
  await transitBaseRequest();
  setMode(mode, true);
};
tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('sel', b.dataset.m === mode));
