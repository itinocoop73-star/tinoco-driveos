/* Tinoco DriveOS — manejo en primera persona, semáforos sobre la ruta y vueltas precisas.
   - Cámara: Primera persona (desde el asiento, cámara libre de Mapbox) / 3D detrás del auto / 2D.
   - Semáforos: los que marca Mapbox en cada cruce de la ruta + los de OpenStreetMap (Overpass),
     unidos por cruce. Se dibujan sobre el mapa y se cuentan en las indicaciones:
     "En 300 metros, en el segundo semáforo, gira a la derecha en Avenida Insurgentes".
   - Vuelta precisa: flecha pintada sobre el asfalto en el punto exacto, carriles que debes usar
     y el número de semáforo donde está la vuelta. */

// ============================================================ Cámara
if (!S.camMode) S.camMode = S.view3d ? 'fpv' : '2d';
const CAM_LABEL = { fpv: '1ª', '3d': '3D', '2d': '2D' };
const CAM_NAME = { fpv: 'Primera persona', '3d': '3D detrás del auto', '2d': 'Mapa 2D' };
function camLabel() {
  const b = $('btn3d');
  b.textContent = CAM_LABEL[S.camMode] || '3D';
  b.title = `Cámara: ${CAM_NAME[S.camMode]}`;
}
camLabel();

function cycleCamMode() {
  S.camMode = { fpv: '3d', '3d': '2d', '2d': 'fpv' }[S.camMode] || 'fpv';
  S.view3d = S.camMode !== '2d';
  saveSettings();
  camLabel();
  toast(`Cámara: ${CAM_NAME[S.camMode]}${S.camMode === 'fpv' && !state.nav ? ' (al manejar)' : ''}`, 2200);
  if (!(state.nav && state.follow)) map.easeTo({ pitch: S.view3d ? 58 : 0, duration: 700 });
  fpvState();
}

const fpvOn = () => !!(state.nav && state.follow && S.camMode === 'fpv' && document.body.dataset.view !== 'home');
/** En primera persona el auto no se dibuja (vas adentro). */
function fpvState() {
  const on = fpvOn();
  puckEl.style.visibility = on ? 'hidden' : '';
  document.body.classList.toggle('fpv', on);
}

function offsetLL(p, brg, m) {
  const h = rad(brg);
  return { lng: p.lng + (m * Math.sin(h)) / (111320 * Math.cos(rad(p.lat))), lat: p.lat + (m * Math.cos(h)) / 111320 };
}

/** Mueve la cámara con el vehículo (la llama el bucle de animación a 60 fps). */
function followCam(cur, rot) {
  if (S.camMode === 'fpv') {
    const kmh = state.pos?.speed ?? 0;
    // A la altura de los ojos del conductor, mirando al frente (casi horizontal).
    const h = 2.1 + Math.min(1.4, kmh / 45);
    const pitch = 83.5 - Math.min(2.5, kmh / 30);
    const camLL = offsetLL(cur, rot + 180, 1.5);
    let elev = 0;
    try { if (map.getTerrain()) elev = map.queryTerrainElevation([camLL.lng, camLL.lat]) ?? 0; } catch { /* sin terreno */ }
    const p = map.getPadding();
    if (p.top || p.bottom) map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    const cam = map.getFreeCameraOptions();
    cam.position = mapboxgl.MercatorCoordinate.fromLngLat([camLL.lng, camLL.lat], elev + h);
    cam.setPitchBearing(pitch, rot);
    map.setFreeCameraOptions(cam);
    return;
  }
  map.jumpTo({
    center: [cur.lng, cur.lat], bearing: rot, zoom: anim.zoom, pitch: S.camMode === '3d' ? 62 : 0,
    padding: { top: innerHeight * 0.42, bottom: 90, left: 0, right: 0 },
  });
}

// ============================================================ Semáforos
function nearestOnRoute(coords, cum, p, from = 0, to = coords.length - 1) {
  let best = { d: Infinity, k: from, at: 0 };
  for (let k = Math.max(0, from); k < Math.min(coords.length - 1, to); k++) {
    const a = ll(coords[k]), b = ll(coords[k + 1]);
    const d = distToSeg(p, a, b);
    if (d < best.d) {
      const seg = cum[k + 1] - cum[k];
      best = { d, k, at: cum[k] + Math.min(seg, dist(a, p)) };
    }
  }
  return best;
}

/** Semáforos que Mapbox marca en las intersecciones de la ruta. */
function signalsFromLeg(leg, coords, cum) {
  const out = [];
  (leg.steps || []).forEach((s) => (s.intersections || []).forEach((x) => {
    if (!x.traffic_signal) return;
    const p = { lng: x.location[0], lat: x.location[1] };
    let k = x.geometry_index;
    if (k == null || k >= coords.length || dist(ll(coords[k]), p) > 15) k = nearestOnRoute(coords, cum, p).k;
    out.push({ lng: p.lng, lat: p.lat, at: cum[Math.min(k, cum.length - 1)], src: 'mb' });
  }));
  return mergeSignals(out);
}

/** Un semáforo por cruce: une los que están a menos de 35 m entre sí sobre la ruta. */
function mergeSignals(list) {
  const sorted = list.filter((s) => Number.isFinite(s.at)).sort((a, b) => a.at - b.at);
  const out = [];
  sorted.forEach((s) => { if (!out.length || s.at - out.at(-1).at > 35) out.push(s); });
  return out;
}

const osmCache = new Map();
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
async function osmSignals(box) {
  const key = box.map((v) => v.toFixed(3)).join(',');
  if (osmCache.has(key)) return osmCache.get(key);
  const q = `[out:json][timeout:20];node["highway"="traffic_signals"](${box[1]},${box[0]},${box[3]},${box[2]});out skel;`;
  // Se pregunta a varios servidores públicos de Overpass a la vez y gana el primero que conteste.
  const job = (async () => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    try {
      return await Promise.any(OVERPASS.map(async (host) => {
        const res = await fetch(`${host}?data=${encodeURIComponent(q)}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(String(res.status));
        const j = await res.json();
        return (j.elements || []).map((e) => ({ lng: e.lon, lat: e.lat }));
      }));
    } catch { return []; } finally { clearTimeout(t); ctrl.abort(); }
  })();
  osmCache.set(key, job);
  const r = await job;
  if (!r.length) osmCache.delete(key);
  return r;
}

/** Agrega a cada ruta los semáforos de OpenStreetMap que quedan sobre su trazo (< 10 m). */
async function attachOsmSignals(routes) {
  if (!routes?.length) return;
  let box = [180, 90, -180, -90];
  routes.forEach((r) => r.coords.forEach(([x, y]) => { box = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)]; }));
  box = [box[0] - 0.001, box[1] - 0.001, box[2] + 0.001, box[3] + 0.001];
  if (box[2] - box[0] > 0.5 || box[3] - box[1] > 0.5) return; // viaje muy largo: sólo los de Mapbox
  const nodes = await osmSignals(box);
  if (!nodes.length) return;
  const CELL = 0.0012;
  const cellOf = (x, y) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
  routes.forEach((r) => {
    const grid = new Map();
    for (let k = 0; k < r.coords.length - 1; k++) {
      const a = r.coords[k], b = r.coords[k + 1];
      const n = Math.max(1, Math.ceil((r.cum[k + 1] - r.cum[k]) / 60));
      for (let i = 0; i <= n; i++) {
        const c = cellOf(a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n);
        if (!grid.has(c)) grid.set(c, new Set());
        grid.get(c).add(k);
      }
    }
    const found = [];
    nodes.forEach((p) => {
      const cx = Math.floor(p.lng / CELL), cy = Math.floor(p.lat / CELL);
      let best = { d: Infinity };
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const set = grid.get(`${cx + dx},${cy + dy}`);
        if (!set) continue;
        set.forEach((k) => {
          const a = ll(r.coords[k]), b = ll(r.coords[k + 1]);
          const d = distToSeg(p, a, b);
          if (d < best.d) best = { d, at: r.cum[k] + Math.min(r.cum[k + 1] - r.cum[k], dist(a, p)) };
        });
      }
      if (best.d < 10) found.push({ ...p, at: best.at, src: 'osm' });
    });
    r.signals = mergeSignals([...(r.signals || []), ...found]);
  });
  drawSignals();
  if (state.nav) state.nav.preciseKey = null;
}

const _findRoutesBase = findRoutes;
findRoutes = async function (...args) {
  const res = await _findRoutesBase(...args);
  res.routes.forEach((r) => { r.signals ||= []; });
  attachOsmSignals(res.routes).catch(() => {});
  return res;
};

const ORD = ['', 'primer', 'segundo', 'tercer', 'cuarto', 'quinto', 'sexto'];
const ORD_SHORT = (n) => `${n}º`;
/** ¿En qué semáforo es la vuelta? → { n: semáforos que faltan hasta la vuelta, atTurn: la vuelta es en un semáforo } */
function turnSignals(r, step, along) {
  const at = r.cum[step.idx];
  const sig = (r.signals || []).filter((s) => s.at > along + 8);
  const atTurn = sig.some((s) => Math.abs(s.at - at) <= 30);
  const n = sig.filter((s) => s.at <= at + 30).length;
  return { n, atTurn };
}

/** Indicación hablada precisa: distancia + semáforo + maniobra. */
function preciseSpeech(r, step, along, hit, insTu, ins) {
  // Se cuenta desde el punto exacto del aviso (no desde donde vas): así la frase es idéntica a la que
  // la voz neuronal ya preparó por adelantado y suena sin retraso.
  const from = r.cum[step.idx] - hit;
  const { n, atTurn } = step.type === 'arrive' ? { n: 0, atTurn: false } : turnSignals(r, step, from);
  if (hit === 45) return atTurn && n === 1 ? `${insTu.replace(/[.\s]+$/, '')}, aquí en el semáforo.` : insTu;
  let where = '';
  if (atTurn && n >= 1 && n <= 6) where = n === 1 ? 'en el próximo semáforo' : `en el ${ORD[n]} semáforo`;
  else if (!atTurn && n >= 1 && n <= 6) where = n === 1 ? 'pasando el semáforo' : `después de ${n} semáforos`;
  return where ? `En ${fmtDistSpoken(hit)}, ${where}, ${ins}` : `En ${fmtDistSpoken(hit)}, ${ins}`;
}

// ============================================================ Capas: semáforos y flecha de vuelta
function signalImage() {
  const W = 44, H = 104, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#0B0C0E'; g.strokeStyle = '#E8ECF1'; g.lineWidth = 3;
  g.beginPath(); g.roundRect(3, 3, W - 6, 78, 10); g.fill(); g.stroke();
  g.fillStyle = '#E8ECF1'; g.fillRect(W / 2 - 2.5, 81, 5, H - 81);
  [['#FF3B30', 20], ['#FFC400', 42], ['#22E07A', 64]].forEach(([col, y]) => {
    g.beginPath(); g.arc(W / 2, y, 8.5, 0, Math.PI * 2);
    g.fillStyle = col; g.shadowColor = col; g.shadowBlur = 8; g.fill(); g.shadowBlur = 0;
  });
  return g.getImageData(0, 0, W, H);
}
function arrowHeadImage() {
  const S2 = 64, c = document.createElement('canvas');
  c.width = S2; c.height = S2;
  const g = c.getContext('2d');
  g.fillStyle = '#FFFFFF'; g.strokeStyle = '#04161A'; g.lineWidth = 5; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(S2 / 2, 4); g.lineTo(S2 - 6, S2 - 10); g.lineTo(6, S2 - 10); g.closePath();
  g.stroke(); g.fill();
  return g.getImageData(0, 0, S2, S2);
}

function addDriveLayers() {
  if (map.getSource('signals')) return;
  if (!map.hasImage('tinoco-signal')) map.addImage('tinoco-signal', signalImage(), { pixelRatio: 2 });
  if (!map.hasImage('tinoco-arrowhead')) map.addImage('tinoco-arrowhead', arrowHeadImage(), { pixelRatio: 2 });
  const EMPTY_FC = { type: 'FeatureCollection', features: [] };
  map.addSource('maneuver', { type: 'geojson', data: EMPTY_FC });
  map.addSource('maneuver-head', { type: 'geojson', data: EMPTY_FC });
  map.addSource('signals', { type: 'geojson', data: EMPTY_FC });
  const zw = (a, b, c) => ['interpolate', ['exponential', 1.6], ['zoom'], 14, a, 18, b, 21, c];
  map.addLayer({ id: 'maneuver-casing', type: 'line', source: 'maneuver', slot: 'top', minzoom: 13,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#04161A', 'line-width': zw(5, 16, 60), 'line-emissive-strength': 1 } });
  map.addLayer({ id: 'maneuver', type: 'line', source: 'maneuver', slot: 'top', minzoom: 13,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#FFFFFF', 'line-width': zw(3, 10, 40), 'line-emissive-strength': 1 } });
  map.addLayer({ id: 'maneuver-head', type: 'symbol', source: 'maneuver-head', slot: 'top', minzoom: 13,
    layout: { 'icon-image': 'tinoco-arrowhead', 'icon-rotate': ['get', 'b'], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map',
      'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-size': zw(0.7, 1.7, 6.5) },
    paint: { 'icon-emissive-strength': 1 } });
  map.addLayer({ id: 'signals', type: 'symbol', source: 'signals', slot: 'top', minzoom: 13,
    layout: { 'icon-image': 'tinoco-signal', 'icon-anchor': 'bottom', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
      'icon-pitch-alignment': 'viewport', 'icon-rotation-alignment': 'viewport',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.35, 16, 0.6, 19, 1.1, 21, 1.6] },
    paint: { 'icon-emissive-strength': 1 } });
  drawSignals();
}
map.on('style.load', addDriveLayers);
if (map.isStyleLoaded()) addDriveLayers();

function drawSignals() {
  const r = state.nav?.route || state.routes[state.sel];
  const src = map.getSource('signals');
  if (!src) return;
  src.setData({ type: 'FeatureCollection', features: (r?.signals || []).map((s) => ({
    type: 'Feature', properties: { at: s.at }, geometry: { type: 'Point', coordinates: [s.lng, s.lat] } })) });
  try { map.setFilter('signals', null); } catch { /* */ }
}
const _drawRoutesBase = drawRoutes;
drawRoutes = function (...a) { const out = _drawRoutesBase(...a); drawSignals(); return out; };

/** Trozo de la ruta entre dos distancias (m) — para pintar la flecha de la vuelta. */
function sliceAlong(r, a, b) {
  const pt = (m) => {
    let k = r.cum.findIndex((c) => c >= m);
    if (k <= 0) k = Math.max(1, k === 0 ? 1 : r.coords.length - 1);
    const p = r.coords[k - 1], q = r.coords[k];
    const seg = r.cum[k] - r.cum[k - 1] || 1;
    const t = Math.max(0, Math.min(1, (m - r.cum[k - 1]) / seg));
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  };
  const out = [pt(a)];
  r.cum.forEach((c, k) => { if (c > a && c < b) out.push(r.coords[k]); });
  out.push(pt(b));
  return out;
}

function drawManeuver(r, step) {
  const line = map.getSource('maneuver'), head = map.getSource('maneuver-head');
  if (!line || !head) return;
  const turn = step && step.type !== 'arrive' && step.modifier && step.modifier !== 'straight';
  if (!turn) {
    line.setData({ type: 'FeatureCollection', features: [] });
    head.setData({ type: 'FeatureCollection', features: [] });
    return;
  }
  const at = r.cum[step.idx];
  const total = r.cum.at(-1);
  const coords = sliceAlong(r, Math.max(0, at - 32), Math.min(total, at + 24));
  const tip = coords.at(-1), prev = coords.at(-2) || coords[0];
  line.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } });
  head.setData({ type: 'Feature', properties: { b: bearing(ll(prev), ll(tip)) }, geometry: { type: 'Point', coordinates: tip } });
}

// ============================================================ Banner: semáforo + carriles
const LANE_ICON = { straight: 'arrow-up', left: 'corner-up-left', right: 'corner-up-right', 'slight left': 'arrow-up-left', 'slight right': 'arrow-up-right',
  'sharp left': 'corner-up-left', 'sharp right': 'corner-up-right', uturn: 'undo-2' };
const SIGNAL_SVG = '<svg class="sig-ico" viewBox="0 0 12 24" aria-hidden="true"><rect x="1" y="1" width="10" height="22" rx="3" fill="#0B0C0E" stroke="currentColor" stroke-width="1.4"/><circle cx="6" cy="6" r="2.3" fill="#FF3B30"/><circle cx="6" cy="12" r="2.3" fill="#FFC400"/><circle cx="6" cy="18" r="2.3" fill="#22E07A"/></svg>';

function ensurePreciseUI() {
  if (!$('navPrecise')) {
    const row = document.createElement('div');
    row.id = 'navPrecise';
    row.className = 'nav-precise hidden';
    ($('navBanner').querySelector('.nav-text') || $('navBanner')).appendChild(row);
  }
  if (!$('sigChip')) {
    const chip = document.createElement('div');
    chip.id = 'sigChip';
    chip.className = 'sig-chip glass hidden';
    document.body.appendChild(chip);
  }
}

function driveUpdate(nav, r, along, step, toStep) {
  ensurePreciseUI();
  // Velocidad real sobre la ruta (m/s), suavizada: sirve para avisar con anticipación.
  const now = performance.now();
  if (nav.gsRoute === r && nav.gsT && now > nav.gsT) {
    const inst = Math.max(0, (along - nav.gsAlong) / ((now - nav.gsT) / 1000));
    if (inst < 120) nav.gs = nav.gs == null ? inst : nav.gs * 0.7 + inst * 0.3;
  }
  nav.gsRoute = r; nav.gsT = now; nav.gsAlong = along;
  fpvState();
  // Flecha sobre el asfalto (sólo cambia con la maniobra).
  if (nav.arrowStep !== step || nav.arrowRoute !== r) {
    nav.arrowStep = step; nav.arrowRoute = r;
    drawManeuver(r, step);
    drawSignals();
  }
  // Semáforos ya pasados: se ocultan.
  try { map.setFilter('signals', ['>', ['get', 'at'], along - 5]); } catch { /* capa aún no lista */ }

  // Fila de precisión en el banner: "2º semáforo" + carriles.
  const { n, atTurn } = step && step.type !== 'arrive' ? turnSignals(r, step, along) : { n: 0, atTurn: false };
  const showLanes = step?.lanes?.length && toStep < 900;
  const key = `${r.i}|${step?.idx}|${n}|${atTurn}|${showLanes ? 1 : 0}`;
  if (nav.preciseKey !== key) {
    nav.preciseKey = key;
    const parts = [];
    if (n > 0 && n <= 9) {
      parts.push(`<span class="np-sig">${SIGNAL_SVG}${atTurn ? `${n === 1 ? 'En el próximo semáforo' : `En el ${ORD_SHORT(n)} semáforo`}` : `Pasando ${n === 1 ? '1 semáforo' : `${n} semáforos`}`}</span>`);
    }
    if (showLanes) {
      parts.push(`<span class="np-lanes">${step.lanes.map((l) => {
        const d = l.on ? (l.use || l.dirs.find((x) => x === step.modifier) || l.dirs[0]) : l.dirs[0];
        return `<span class="lane${l.on ? ' on' : ''}"><i data-lucide="${LANE_ICON[d] || 'arrow-up'}"></i></span>`;
      }).join('')}</span>`);
    }
    $('navPrecise').innerHTML = parts.join('');
    $('navPrecise').classList.toggle('hidden', !parts.length);
  }

  // Próximo semáforo (chip).
  const nextSig = (r.signals || []).find((s) => s.at > along + 3);
  const dSig = nextSig ? nextSig.at - along : Infinity;
  const chip = $('sigChip');
  if (dSig < 400) {
    const txt = `${SIGNAL_SVG}<b>${fmtDist(dSig)}</b>`;
    if (chip.dataset.t !== String(Math.round(dSig / 10))) { chip.dataset.t = String(Math.round(dSig / 10)); chip.innerHTML = txt; }
    chip.classList.remove('hidden');
  } else chip.classList.add('hidden');
}

const _endNavBase = endNav;
endNav = function (...a) {
  const out = _endNavBase(...a);
  drawManeuver(null, null);
  $('navPrecise')?.classList.add('hidden');
  $('sigChip')?.classList.add('hidden');
  fpvState();
  drawSignals();
  return out;
};
// Al volver a seguir el auto (botón de ubicar) o cambiar de vista, re-evaluar primera persona.
$('btnLocate')?.addEventListener('click', () => setTimeout(fpvState, 50));
new MutationObserver(fpvState).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });

// Al iniciar a manejar (o simular), siempre en primera persona; el botón de cámara la cambia durante el viaje.
const _startNavBase = startNav;
startNav = function (...a) {
  if (!state.nav) { S.camMode = 'fpv'; S.view3d = true; saveSettings(); camLabel(); }
  const out = _startNavBase(...a);
  setFollow(true);
  fpvState();
  return out;
};

// ============================================================ Pronóstico en el camino (cada 10 min)
// "En 10 minutos estarás en Paseo de la Reforma, Juárez. Es probable que llueva ahí (60 %)."
// Se calcula el punto de la ruta donde estarás en 10 min (con el tráfico de la ruta) y se consulta
// Open-Meteo justo ahí y a esa hora. Se avisa al trazar la ruta y cada 10 min mientras manejas.
const WX_EVERY = 10 * 60000;
const WX_AHEAD = 10 * 60; // s

async function placeName(p, street) {
  let area = '';
  try {
    const u = `https://api.mapbox.com/search/geocode/v6/reverse?longitude=${p.lng.toFixed(5)}&latitude=${p.lat.toFixed(5)}&types=neighborhood,locality&language=es&limit=1&access_token=${TOKEN}`;
    const j = await (await fetch(u)).json();
    area = j.features?.[0]?.properties?.name || '';
  } catch { /* sin red */ }
  return [street, area].filter(Boolean).join(', ');
}

async function wxAt(p, whenMs) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${p.lat.toFixed(3)}&longitude=${p.lng.toFixed(3)}&minutely_15=precipitation&hourly=precipitation_probability&forecast_minutely_15=8&forecast_days=1&timezone=America%2FMexico_City`;
  const j = await (await fetch(u)).json();
  const pick = (times, vals) => {
    let best = null, bd = Infinity;
    (times || []).forEach((t, i) => {
      // Open-Meteo da hora local de CDMX sin zona: se interpreta como UTC-6.
      const d = Math.abs(new Date(`${t}:00-06:00`).getTime() - whenMs);
      if (d < bd) { bd = d; best = vals[i]; }
    });
    return best;
  };
  return { mm: pick(j.minutely_15?.time, j.minutely_15?.precipitation || []) ?? 0, prob: pick(j.hourly?.time, j.hourly?.precipitation_probability || []) ?? 0 };
}

async function routeWeather(r, fromIdx = 0) {
  if (!r?.suffix) return;
  const rem = r.suffix[fromIdx] ?? r.duration;
  let k = r.coords.length - 1;
  const arriving = rem <= WX_AHEAD + 60;
  if (!arriving) { for (let i = fromIdx; i < r.coords.length; i++) if (rem - r.suffix[i] >= WX_AHEAD) { k = i; break; } }
  const p = ll(r.coords[k]);
  const st = [...r.steps].reverse().find((s) => s.idx <= k && s.name);
  const mins = arriving ? Math.max(1, Math.round(rem / 60)) : 10;
  try {
    const [where, wx] = await Promise.all([placeName(p, arriving ? (state.nav?.dest || state.dest)?.name : st?.name), wxAt(p, Date.now() + mins * 60000)]);
    const rain = wx.mm >= 0.2 || wx.prob >= 40;
    const lead = arriving ? `En ${mins} minutos llegas a ${where || 'tu destino'}.` : `En 10 minutos estarás en ${where || 'tu ruta'}.`;
    const tail = rain
      ? ` Es probable que llueva ahí${wx.prob ? ` (${wx.prob} %)` : ''}.${isMoto() ? ' Prepara el impermeable.' : ' Maneja con precaución.'}`
      : ` Sin lluvia a la vista${wx.prob ? ` (${wx.prob} %)` : ''}.`;
    toast(`${lead}${tail}`, 9000);
    say(`${lead}${tail}`, false, rain ? 'radar' : null);
  } catch { /* sin red: sin aviso */ }
}

// Al trazar la ruta.
const _requestRoutesWx = requestRoutes;
requestRoutes = async function (...a) {
  const out = await _requestRoutesWx(...a);
  const r = state.routes[state.sel];
  if (r && !state.nav) setTimeout(() => routeWeather(r, 0), 2500); // después de que se dibuja la ruta
  return out;
};
// Mientras manejas: cada 10 minutos.
setInterval(() => {
  const nav = state.nav;
  if (!nav) return;
  if (!nav.wxAt) { nav.wxAt = Date.now(); return; }
  if (Date.now() - nav.wxAt >= WX_EVERY) { nav.wxAt = Date.now(); routeWeather(nav.route, nav.idx); }
}, 15000);
