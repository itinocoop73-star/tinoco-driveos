/* Tinoco DriveOS — capa "pro": iconos Lucide, pantalla de carga, inicio de sesión local con PIN,
   voz neuronal (Piper, es-MX, corre en el dispositivo), mapa satelital + radar de lluvia en vivo,
   chistes y datos científicos durante el viaje, orden de rutas y animaciones. */
'use strict';

// ============================================================ Iconos (Lucide) — reemplazan a los emojis
let iconTimer = null;
function renderIcons() {
  clearTimeout(iconTimer);
  iconTimer = setTimeout(() => { try { lucide.createIcons(); } catch { /* sin lucide */ } }, 10);
}
new MutationObserver((muts) => {
  for (const m of muts) for (const n of m.addedNodes) {
    if (n.nodeType === 1 && (n.matches?.('i[data-lucide]') || n.querySelector?.('i[data-lucide]'))) { renderIcons(); return; }
  }
}).observe(document.body, { childList: true, subtree: true });
renderIcons();

// Toasts: sin emojis, con icono según el mensaje.
const baseToast = toast;
toast = function toastPro(msg, ms, label, action) {
  const clean = String(msg).replace(/\p{Extended_Pictographic}️?/gu, '').replace(/\s{2,}/g, ' ').trim();
  baseToast(clean, ms, label, action);
  const m = clean.toLowerCase();
  const icon = /guardad|listo|copiado/.test(m) ? 'circle-check' : /ruta/.test(m) ? 'route' : /radar|cámara|video/.test(m) ? 'camera'
    : /lluvia/.test(m) ? 'cloud-rain' : /internet|conexi|señal/.test(m) ? 'wifi-off' : /llegaste/.test(m) ? 'flag' : /gps|ubicaci/.test(m) ? 'locate' : 'info';
  const i = document.createElement('i');
  i.dataset.lucide = icon;
  $('toast').prepend(i);
};

// ============================================================ Onda al tocar + animaciones escalonadas
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.btn, .icon-btn, .dock-btn, .app-tile, .chip, .go-btn, .style-opt, .station, .route-card, .pin-pad button');
  if (!el) return;
  const r = el.getBoundingClientRect();
  const size = Math.max(r.width, r.height);
  const s = document.createElement('span');
  s.className = 'ripple';
  s.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
  el.appendChild(s);
  setTimeout(() => s.remove(), 650);
}, { passive: true });
function stagger(sel) { document.querySelectorAll(sel).forEach((el, i) => el.style.setProperty('--i', i)); }
new MutationObserver(() => stagger('#routeCards .route-card, #stationList .station, #tripList .trip, #redesGrid .red, #clipList .clip, #contactList .contact'))
  .observe(document.body, { childList: true, subtree: true });
const proBaseSetView = setView;
setView = function setViewPro(v) {
  proBaseSetView(v);
  if (v === 'home') stagger('.home > *');
  document.querySelectorAll(`#${v === 'more' ? 'moreView' : 'x'} .app-tile`).forEach((el, i) => el.style.setProperty('--i', i));
};
// Destello en el banner cuando cambia la maniobra.
new MutationObserver(() => {
  const b = $('navBanner');
  b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash');
}).observe($('navArrow'), { attributes: true, attributeFilter: ['data-icon'] });

// ============================================================ Orden de rutas (todas las opciones, tú eliges)
(() => {
  const bar = document.createElement('div');
  bar.className = 'sort-chips';
  bar.innerHTML = `<button data-s="time" class="sel"><i data-lucide="timer"></i> Más rápidas</button>
    <button data-s="dist"><i data-lucide="ruler"></i> Más cortas</button>
    <button data-s="radars"><i data-lucide="camera"></i> Menos radares</button>
    <button data-s="traffic"><i data-lucide="traffic-cone"></i> Menos tráfico</button>`;
  $('routeCards').before(bar);
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    bar.querySelectorAll('button').forEach((x) => x.classList.toggle('sel', x === b));
    const selObj = state.routes[state.sel];
    const key = { time: (r) => r.duration, dist: (r) => r.distance, radars: (r) => r.radars.length * 1e6 + r.duration, traffic: (r) => r.share.heavy + r.share.severe }[b.dataset.s];
    state.routes.sort((a, z) => key(a) - key(z));
    state.routes.forEach((r, k) => { r.i = k; });
    state.sel = Math.max(0, state.routes.indexOf(selObj));
    renderCards();
    drawRoutes();
  });
})();
// Durante el viaje el botón dice "Usar esta ruta".
setInterval(() => {
  const b = $('btnStart');
  const want = state.nav ? 'Usar esta ruta' : 'Iniciar';
  if (b.dataset.lbl !== want) { b.dataset.lbl = want; b.innerHTML = `${want} <i data-lucide="${state.nav ? 'check' : 'navigation'}"></i>`; }
}, 500);

// ============================================================ Mapa satelital y capas en tiempo real
const STYLES = {
  standard: 'mapbox://styles/mapbox/standard',
  satellite: 'mapbox://styles/mapbox/standard-satellite',
  satellite3d: 'mapbox://styles/mapbox/standard-satellite',
};
if (!S.mapStyle) S.mapStyle = 'standard';
/** ¿La cuenta de Mapbox puede pedir fotos satelitales? (algunas cuentas nuevas responden 429/401). */
let mapboxSatOk = null;
async function checkMapboxSatellite() {
  if (mapboxSatOk != null) return mapboxSatOk;
  try {
    const r = await fetch(`https://api.mapbox.com/v4/mapbox.satellite/12/920/1829.jpg90?access_token=${TOKEN}`);
    mapboxSatOk = r.ok;
  } catch { mapboxSatOk = false; }
  return mapboxSatOk;
}
async function setMapStyle(key, initial = false) {
  S.mapStyle = key; saveSettings();
  document.querySelectorAll('.style-opt').forEach((b) => b.classList.toggle('sel', b.dataset.style === key));
  if (initial && key === 'standard') return;
  const satOk = key === 'standard' ? true : await checkMapboxSatellite();
  // Sin satélite de Mapbox: estilo Standard (calles, nombres y edificios 3D) sobre fotos de Esri World Imagery.
  const url = key === 'standard' || !satOk ? STYLES.standard : STYLES[key];
  map.setStyle(url, { config: { basemap: { lightPreset: lightPreset() } } });
}
function addSatelliteFallback() {
  if (S.mapStyle === 'standard' || mapboxSatOk !== false || map.getSource('esri-sat')) return;
  map.addSource('esri-sat', {
    type: 'raster', tileSize: 256, maxzoom: 19,
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    attribution: 'Imágenes © Esri, Maxar, Earthstar Geographics y la comunidad GIS',
  });
  map.addLayer({ id: 'esri-sat', type: 'raster', source: 'esri-sat', slot: 'bottom', paint: { 'raster-emissive-strength': 0.9 } });
  try { map.setConfigProperty('basemap', 'show3dObjects', S.mapStyle === 'satellite3d'); } catch { /* */ }
}
map.on('style.load', () => {
  addSatelliteFallback();
  if (S.mapStyle === 'satellite3d') {
    try {
      if (!map.getSource('tinoco-dem')) map.addSource('tinoco-dem', { type: 'raster-dem', url: 'mapbox://mapbox.mapbox-terrain-dem-v1', tileSize: 512, maxzoom: 14 });
      map.setTerrain({ source: 'tinoco-dem', exaggeration: 1.5 });
      if (!state.nav) map.easeTo({ pitch: 70, duration: 1200 });
    } catch { /* terreno no disponible */ }
  }
  if (S.rainRadar) setRainRadar(true);
});
document.querySelectorAll('.style-opt').forEach((b) => b.addEventListener('click', () => setMapStyle(b.dataset.style)));
$('btnLayers').addEventListener('click', () => {
  $('lyTraffic').checked = S.traffic; $('lyRain').checked = !!S.rainRadar; $('lyRadars').checked = S.radars; $('lyWifi').checked = !!S.wifiLayer;
  document.querySelectorAll('.style-opt').forEach((x) => x.classList.toggle('sel', x.dataset.style === S.mapStyle));
  $('layersPanel').classList.toggle('hidden');
});
$('layersClose').addEventListener('click', () => $('layersPanel').classList.add('hidden'));
$('lyTraffic').addEventListener('change', (e) => { if (e.target.checked !== S.traffic) $('btnTraffic').click(); });
$('lyRain').addEventListener('change', (e) => setRainRadar(e.target.checked));
$('lyRadars').addEventListener('change', (e) => { $('setRadars').checked = e.target.checked; $('setRadars').dispatchEvent(new Event('change')); });
$('lyWifi').addEventListener('change', (e) => setWifiLayer(e.target.checked));

// Radar de lluvia en vivo (RainViewer): últimos fotogramas animados sobre el mapa.
let rainTimer = null, rainFrames = 0;
async function setRainRadar(on) {
  S.rainRadar = on; saveSettings();
  clearInterval(rainTimer);
  for (let i = 0; i < 20; i++) { if (map.getLayer(`rain-${i}`)) map.removeLayer(`rain-${i}`); if (map.getSource(`rain-${i}`)) map.removeSource(`rain-${i}`); }
  $('rainChip').classList.toggle('hidden', !on);
  if (!on) return;
  try {
    const j = await (await fetch('https://api.rainviewer.com/public/weather-maps.json')).json();
    const frames = [...j.radar.past.slice(-7), ...(j.radar.nowcast || []).slice(0, 3)];
    rainFrames = frames.length;
    frames.forEach((f, i) => {
      map.addSource(`rain-${i}`, { type: 'raster', tiles: [`${j.host}${f.path}/256/{z}/{x}/{y}/4/1_1.png`], tileSize: 256, maxzoom: 10,
        attribution: '<a href="https://www.rainviewer.com/" target="_blank">RainViewer</a>' });
      map.addLayer({ id: `rain-${i}`, type: 'raster', source: `rain-${i}`, slot: 'top',
        paint: { 'raster-opacity': 0, 'raster-opacity-transition': { duration: 350 }, 'raster-fade-duration': 0, 'raster-emissive-strength': 1 } });
    });
    let k = 0;
    rainTimer = setInterval(() => {
      for (let i = 0; i < rainFrames; i++) if (map.getLayer(`rain-${i}`)) map.setPaintProperty(`rain-${i}`, 'raster-opacity', i === k ? 0.7 : 0);
      const mins = Math.round((Date.now() / 1000 - frames[k].time) / 60);
      $('rainChipTime').textContent = mins > 0 ? `Radar · hace ${mins} min` : mins < 0 ? `Pronóstico · en ${-mins} min` : 'Radar · ahora';
      k = (k + 1) % rainFrames;
    }, 650);
  } catch { toast('No pude cargar el radar de lluvia.'); }
}
if (S.mapStyle !== 'standard') {
  const applySaved = () => setMapStyle(S.mapStyle, true);
  if (map.isStyleLoaded()) applySaved(); else map.once('style.load', applySaved);
}

// ============================================================ Voz neuronal "Tinoco" (Piper, es-MX, Apache 2.0)
// Corre en el dispositivo (WebAssembly + ONNX). Primera vez: descarga el modelo (~60 MB) y lo guarda.
if (!S.voiceEngine) S.voiceEngine = 'system';
if (!S.neuralVoice) S.neuralVoice = 'es_MX-claude-high';
let vits = null, neuralReady = false, neuralBusy = false, neuralAudio = null;
const neuralQueue = [];
const synthCache = new Map();

async function initNeural(download) {
  try {
    vits = vits || await import('./vendor/vits/vits-web.js');
    const stored = await vits.stored();
    if (!stored.includes(S.neuralVoice)) {
      if (!download) return false;
      $('neuralStatus').textContent = 'Descargando voz…';
      await vits.download(S.neuralVoice, (p) => {
        const pct = p.total ? Math.round((p.loaded / p.total) * 100) : 0;
        $('neuralFill').style.width = `${pct}%`;
        $('neuralStatus').textContent = `Descargando voz… ${pct}%`;
      });
    }
    $('neuralStatus').textContent = 'Preparando la voz…';
    // Calentamiento: la primera síntesis carga el motor.
    const warm = await vits.predict({ text: 'Listo.', voiceId: S.neuralVoice });
    synthCache.set('Listo.', URL.createObjectURL(warm));
    neuralReady = true;
    $('neuralFill').style.width = '100%';
    $('neuralStatus').textContent = 'Voz neuronal activa. Funciona sin internet.';
    $('neuralGet').textContent = 'Probar voz';
    return true;
  } catch (e) {
    neuralReady = false;
    $('neuralStatus').textContent = 'No se pudo cargar la voz neuronal en este navegador. Usaré la voz del sistema.';
    return false;
  }
}

async function synth(text) {
  if (synthCache.has(text)) return synthCache.get(text);
  const wav = await vits.predict({ text, voiceId: S.neuralVoice });
  const url = URL.createObjectURL(wav);
  synthCache.set(text, url);
  if (synthCache.size > 60) { const [k, u] = synthCache.entries().next().value; URL.revokeObjectURL(u); synthCache.delete(k); }
  return url;
}
async function drainNeural() {
  if (neuralBusy) return;
  neuralBusy = true;
  while (neuralQueue.length) {
    const t = neuralQueue.shift();
    try {
      const url = await synth(t);
      const a = new Audio(url);
      a.playbackRate = Math.max(0.8, Math.min(1.3, S.voiceRate || 1));
      neuralAudio = a;
      window.duckAudio?.(true);
      await a.play();
      await new Promise((r) => { a.onended = r; a.onerror = r; a.onpause = r; });
    } catch { /* sigue con la siguiente */ }
    window.duckAudio?.(false);
  }
  neuralBusy = false;
}
const proBaseSay = say;
say = function sayPro(text, urgent = false, kind = null) {
  if (S.voiceEngine === 'neural' && neuralReady && S.voice && !navMuted) {
    if (kind) chime(kind);
    if (urgent) { neuralQueue.length = 0; neuralAudio?.pause(); }
    neuralQueue.push(speakable(text));
    setTimeout(drainNeural, kind ? 240 : 0);
    return;
  }
  proBaseSay(text, urgent, kind);
};

function renderVoiceEngine() {
  document.querySelectorAll('#segVoiceEngine button').forEach((b) => b.classList.toggle('sel', b.dataset.v === S.voiceEngine));
  $('neuralBox').style.display = S.voiceEngine === 'neural' ? 'flex' : 'none';
  $('setNeuralVoice').value = S.neuralVoice;
  document.querySelectorAll('#segFun button').forEach((b) => b.classList.toggle('sel', b.dataset.v === (S.funMode || 'both')));
  if (neuralReady) $('neuralGet').textContent = 'Probar voz';
}
const proBaseRender = renderSettings;
renderSettings = function renderSettingsPro() { proBaseRender(); renderVoiceEngine(); };
document.querySelectorAll('#segVoiceEngine button').forEach((b) => b.addEventListener('click', () => {
  S.voiceEngine = b.dataset.v; saveSettings(); renderVoiceEngine();
  if (S.voiceEngine === 'neural' && !neuralReady) initNeural(false);
}));
$('setNeuralVoice').addEventListener('change', (e) => { S.neuralVoice = e.target.value; saveSettings(); neuralReady = false; synthCache.clear(); $('neuralGet').textContent = 'Descargar y activar'; });
$('neuralGet').addEventListener('click', async () => {
  if (!neuralReady) { $('neuralGet').disabled = true; await initNeural(true); $('neuralGet').disabled = false; }
  if (neuralReady) say(`${greeting()} Soy Tinoco, tu copiloto. Ojo, radar a trescientos metros en Insurgentes.`, true, 'ok');
});
document.querySelectorAll('#segFun button').forEach((b) => b.addEventListener('click', () => { S.funMode = b.dataset.v; saveSettings(); renderVoiceEngine(); }));
if (S.voiceEngine === 'neural') initNeural(false);

// Pre-generación: mientras manejas, la voz neuronal prepara en segundo plano las frases de las
// próximas vueltas (en el teléfono cada frase tarda unos segundos en sintetizarse).
const pregenQueue = [];
let pregenBusy = false;
function queuePregen(text) {
  const t = speakable(text);
  if (!synthCache.has(t) && !pregenQueue.includes(t)) pregenQueue.push(t);
}
async function runPregen() {
  if (pregenBusy || !neuralReady) return;
  pregenBusy = true;
  while (pregenQueue.length && !neuralBusy) {
    try { await synth(pregenQueue.shift()); } catch { /* */ }
  }
  pregenBusy = false;
}
setInterval(() => {
  if (!neuralReady || S.voiceEngine !== 'neural' || !state.nav) return;
  const r = state.nav.route;
  const next = r.steps.filter((x) => x.type !== 'depart' && x.idx > state.nav.idx).slice(0, 2);
  next.forEach((st) => {
    const insTu = tuteo(st.instruction);
    const ins = insTu.charAt(0).toLowerCase() + insTu.slice(1);
    [900, 500, 200, 45].forEach((d) => queuePregen(preciseSpeech(r, st, r.cum[st.idx] - d, d, insTu, ins)));
  });
  runPregen();
}, 3000);
// Frases comunes, listas desde el inicio.
setTimeout(() => {
  if (!neuralReady) return;
  ['Te saliste de la ruta. Recalculando desde aquí.', 'Vas en sentido contrario. Te busco la mejor ruta desde aquí.'].forEach(queuePregen);
  runPregen();
}, 8000);

// ============================================================ Chistes y datos científicos durante el viaje
const FACTS = [
  'La Ciudad de México está a unos 2,240 metros de altura; ahí el aire es cerca de 20 por ciento menos denso, por eso los motores sin turbo pierden potencia.',
  'Algunas zonas de la ciudad se hunden más de 20 centímetros al año porque se extrae agua del subsuelo, que fue el fondo del lago de Texcoco.',
  'Los relojes de los satélites GPS se adelantan unos 38 microsegundos al día por la relatividad de Einstein. Si no se corrigiera, tu ubicación se desviaría kilómetros cada día.',
  'A 60 kilómetros por hora avanzas casi 17 metros cada segundo; en el segundo y medio que tardas en reaccionar, recorres unos 25 metros.',
  'Si duplicas la velocidad, la distancia para frenar se multiplica por cuatro, porque la energía del movimiento crece con el cuadrado de la velocidad.',
  'Los primeros minutos de lluvia son los más resbalosos: el agua levanta el aceite acumulado en el pavimento.',
  'Usar casco reduce alrededor de 37 por ciento el riesgo de morir en un accidente de moto, según la agencia de seguridad vial de Estados Unidos.',
  'Tenochtitlan se fundó en 1325 sobre un islote del lago de Texcoco; la Calzada de Tlalpan sigue el trazo de una de sus antiguas calzadas.',
  'La Torre Latinoamericana, terminada en 1956, resistió los sismos de 1957 y 1985 gracias a sus pilotes hincados en el suelo lacustre.',
  'El Metro de la Ciudad de México abrió en 1969 y hoy es uno de los más usados del mundo.',
  'Las llantas con poco aire aumentan la resistencia al rodar y te hacen gastar más gasolina.',
  'La luz de tus faros viaja a casi 300 mil kilómetros por segundo: llega al final de la calle antes de que parpadees.',
  'Un motor encendido sin moverse sigue quemando gasolina; en esperas largas, apagarlo ahorra combustible.',
  'El Zócalo es una de las plazas públicas más grandes del mundo.',
];
const JOKES = [
  '¿Por qué el Periférico nunca va al psicólogo? Porque ya tiene demasiados conflictos viales.',
  'En la Ciudad de México hay dos temporadas: la de lluvias y la de tráfico. Spoiler: son la misma.',
  'Mi GPS y yo nos parecemos: los dos recalculamos la vida cada cinco minutos.',
  'Si los topes fueran deporte olímpico, la ciudad ya tendría medalla de oro.',
  'Le pregunté al semáforo cómo estaba. Me dijo: ando en mi etapa amarilla.',
  '¿Qué le dijo un bache a otro? Nos vemos en el próximo aguacero.',
  'No es que vaya lento: estoy apreciando la arquitectura del Circuito Interior.',
  'Manejar en la ciudad es como el amor: paciencia, mirar los espejos y nunca confiar en las direccionales.',
  'El tráfico en Tlalpan está tan lento que los vendedores ya te ofrecen suscripción mensual.',
  'Mi coche no tiene modo deportivo. Tiene modo Viaducto a las seis de la tarde.',
];
let lastFun = Date.now() - 4 * 60000;
const usedFun = new Set();
function pickFun() {
  const mode = S.funMode || 'both';
  if (mode === 'off') return null;
  const pool = mode === 'facts' ? FACTS.map((t) => ['fact', t]) : mode === 'jokes' ? JOKES.map((t) => ['joke', t])
    : [...FACTS.map((t) => ['fact', t]), ...JOKES.map((t) => ['joke', t])];
  const fresh = pool.filter(([, t]) => !usedFun.has(t));
  const list = fresh.length ? fresh : (usedFun.clear(), pool);
  return list[Math.floor(Math.random() * list.length)];
}
function distFromText(t) { const m = (t || '').match(/([\d.]+)\s*(km|m)/); return m ? parseFloat(m[1]) * (m[2] === 'km' ? 1000 : 1) : 0; }
setInterval(() => {
  if (!state.nav || Date.now() - lastFun < 5 * 60000) return;
  if (distFromText($('navDist').textContent) < 1200 || !$('radarAlert').classList.contains('hidden')) return; // sólo en tramos tranquilos
  const f = pickFun();
  if (!f) return;
  lastFun = Date.now();
  usedFun.add(f[1]);
  $('funKind').textContent = f[0] === 'fact' ? 'Dato científico' : 'Para el tráfico';
  setIcon($('funCard'), f[0] === 'fact' ? 'lightbulb' : 'laugh');
  $('funCard').innerHTML = `<i data-lucide="${f[0] === 'fact' ? 'atom' : 'laugh'}"></i><div><b>${f[0] === 'fact' ? 'Dato científico' : 'Para el tráfico'}</b><span></span></div>`;
  $('funCard').querySelector('span').textContent = f[1];
  $('funCard').classList.remove('hidden');
  setTimeout(() => $('funCard').classList.add('hidden'), 11000);
  say(f[1], false, 'ok');
}, 15000);

// ============================================================ Pantalla de carga + inicio de sesión local
const loaderSteps = { map: false, radars: false };
function loaderProgress(msg, pct) { $('loaderMsg').textContent = msg; $('loaderFill').style.width = `${pct}%`; }
loaderProgress('Calentando motores…', 15);
map.once('load', () => { loaderSteps.map = true; loaderProgress('Mapa de la CDMX listo', 70); maybeFinishLoading(); });
const radarWait = setInterval(() => { if (state.radars.length) { clearInterval(radarWait); loaderSteps.radars = true; loaderProgress('197 radares oficiales cargados', 90); maybeFinishLoading(); } }, 200);
setTimeout(() => { loaderSteps.map = loaderSteps.radars = true; maybeFinishLoading(); }, 7000);
let loadingDone = false;
function maybeFinishLoading() {
  if (loadingDone || !loaderSteps.map || !loaderSteps.radars) return;
  loadingDone = true;
  loaderProgress('¡Listo!', 100);
  setTimeout(() => {
    $('loader').classList.add('done');
    if (hasSession()) cinematicIntro(); else openLogin();
  }, 450);
}

function getSession() {
  try { return JSON.parse(localStorage.getItem('tinoco.session') || sessionStorage.getItem('tinoco.session') || 'null'); } catch { return null; }
}
function hasSession() { const s = getSession(); return !!s && s.id === S.profileId && s.until > Date.now(); }
function setSession(id, remember) {
  const val = JSON.stringify({ id, until: Date.now() + (remember ? 30 : 1) * 86400000 });
  try { (remember ? localStorage : sessionStorage).setItem('tinoco.session', val); } catch { /* */ }
}
async function sha256(txt) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function openLogin() {
  $('login').classList.remove('hidden');
  $('loginPin').classList.add('hidden');
  $('loginNew').classList.add('hidden');
  $('loginProfiles').classList.remove('hidden');
  let list = [];
  try { list = await TinocoDB.profiles(); } catch { /* */ }
  const wrap = $('loginProfiles');
  wrap.innerHTML = '';
  list.forEach((p, i) => {
    const b = document.createElement('button');
    b.className = 'lp';
    b.style.setProperty('--i', i);
    const color = p.settings?.accent || '#00E5FF';
    const initials = (p.name || 'Yo').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    b.innerHTML = `<span class="av" style="background:linear-gradient(145deg, ${color}, #0b1418)"></span><span class="nm"></span>${p.pinHash ? '<span class="lock"><i data-lucide="lock"></i> PIN</span>' : ''}`;
    b.querySelector('.av').textContent = initials;
    b.querySelector('.nm').textContent = p.name || 'Yo';
    b.addEventListener('click', () => chooseProfile(p));
    wrap.appendChild(b);
  });
  const add = document.createElement('button');
  add.className = 'lp add';
  add.style.setProperty('--i', list.length);
  add.innerHTML = '<span class="av"><i data-lucide="user-plus"></i></span><span class="nm">Nuevo</span>';
  add.addEventListener('click', () => { $('loginProfiles').classList.add('hidden'); $('loginNew').classList.remove('hidden'); $('lnName').focus(); });
  wrap.appendChild(add);
}

let pinTarget = null, pinBuf = '';
function chooseProfile(p) {
  if (!p.pinHash) { enterAs(p); return; }
  pinTarget = p; pinBuf = '';
  $('pinWho').textContent = `Hola, ${p.name}. Escribe tu PIN`;
  $('loginProfiles').classList.add('hidden');
  $('loginPin').classList.remove('hidden');
  paintPin();
}
function paintPin() { document.querySelectorAll('.pin-dots span').forEach((d, i) => d.classList.toggle('on', i < pinBuf.length)); }
document.querySelector('.pin-pad').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.k === 'back') { $('loginPin').classList.add('hidden'); $('loginProfiles').classList.remove('hidden'); return; }
  if (b.dataset.k === 'del') { pinBuf = pinBuf.slice(0, -1); paintPin(); return; }
  if (pinBuf.length >= 4) return;
  pinBuf += b.textContent.trim();
  paintPin();
  if (pinBuf.length === 4) {
    const ok = (await sha256(`${pinTarget.salt}:${pinBuf}`)) === pinTarget.pinHash;
    if (ok) { enterAs(pinTarget); return; }
    const dots = document.querySelector('.pin-dots');
    dots.classList.remove('shake'); void dots.offsetWidth; dots.classList.add('shake');
    navigator.vibrate?.(200);
    pinBuf = ''; setTimeout(paintPin, 350);
  }
});
let lnVehicle = 'sedan';
document.querySelectorAll('#lnVehicle button').forEach((b) => b.addEventListener('click', () => {
  lnVehicle = b.dataset.v;
  document.querySelectorAll('#lnVehicle button').forEach((x) => x.classList.toggle('sel', x === b));
}));
$('lnCancel').addEventListener('click', () => { $('loginNew').classList.add('hidden'); $('loginProfiles').classList.remove('hidden'); });
$('loginNew').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('lnName').value.trim().slice(0, 24);
  const pin = $('lnPin').value.trim();
  if (!name) return;
  if (pin && !/^\d{4}$/.test(pin)) { toast('El PIN debe tener 4 números.'); return; }
  const id = TinocoDB.id();
  const salt = TinocoDB.id();
  const settings = { ...DEFAULTS, name, profileId: id, vehicle: lnVehicle, mode: lnVehicle === 'moto' ? 'moto' : 'auto', lastPos: S.lastPos };
  const profile = { id, name, createdAt: Date.now(), settings, ...(pin ? { salt, pinHash: await sha256(`${salt}:${pin}`) } : {}) };
  await TinocoDB.put('profiles', profile);
  enterAs(profile);
});
function enterAs(p) {
  setSession(p.id, $('loginRemember').checked);
  if (p.id !== S.profileId) { switchProfile(p.id); return; } // recarga con sus ajustes
  $('login').classList.add('hidden');
  cinematicIntro();
}
$('logoutTile').addEventListener('click', () => {
  try { localStorage.removeItem('tinoco.session'); sessionStorage.removeItem('tinoco.session'); } catch { /* */ }
  location.reload();
});

/** Entrada cinematográfica: de la vista del valle a tu calle. */
function cinematicIntro() {
  const target = state.pos || S.lastPos || CDMX;
  map.jumpTo({ center: [CDMX.lng, CDMX.lat], zoom: 10.2, pitch: 20, bearing: -40 });
  setTimeout(() => {
    map.flyTo({ center: [target.lng, target.lat], zoom: 15.4, pitch: S.view3d ? 62 : 0, bearing: 15, duration: 4200, curve: 1.6, essential: true });
    if (S.name) say(`${greeting()} ¿A dónde vamos hoy?`, false, 'ok');
  }, 250);
}
