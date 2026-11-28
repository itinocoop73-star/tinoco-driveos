/* Tinoco DriveOS — usuarios y viajes (base de datos interna), radio en vivo, cámara (dashcam/casco),
   latencia, Redes CDMX (WiFi gratis + avisos oficiales) y modo moto (rutas, botones grandes, lluvia). */
'use strict';

// ============================================================ Navegación entre vistas extra
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.go)));
const baseSetView = setView;
setView = function setViewExtra(v) {
  baseSetView(v);
  if (v === 'trips') renderTrips();
  if (v === 'camera') renderClips();
  if (v === 'moto') renderMoto();
  if (v === 'more') renderLatency();
  if (v === 'music' && !document.querySelector('#stationList .station')) loadGenre(0);
};

// ============================================================ USUARIOS (perfiles) Y VIAJES
let profiles = [];
async function initProfiles() {
  try {
    profiles = await TinocoDB.profiles();
    if (!profiles.find((p) => p.id === S.profileId)) {
      const p = { id: S.profileId || 'default', name: S.name || 'Yo', createdAt: Date.now(), settings: { ...S } };
      await TinocoDB.put('profiles', p);
      profiles = await TinocoDB.profiles();
    }
  } catch { profiles = [{ id: 'default', name: S.name || 'Yo' }]; }
  renderProfileSel();
}
// Cada cambio de ajustes también se guarda en el perfil del usuario (base de datos).
const baseSaveSettings = saveSettings;
let profileSaveTimer = null;
saveSettings = function saveSettingsToProfile() {
  baseSaveSettings();
  clearTimeout(profileSaveTimer);
  profileSaveTimer = setTimeout(async () => {
    try {
      const p = (await TinocoDB.get('profiles', S.profileId)) || { id: S.profileId, createdAt: Date.now() };
      await TinocoDB.put('profiles', { ...p, name: S.name || p.name || 'Yo', settings: { ...S } });
    } catch { /* sin IndexedDB */ }
  }, 600);
};

function renderProfileSel() {
  const sel = $('profileSel');
  sel.innerHTML = '';
  profiles.forEach((p) => {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name || 'Sin nombre';
    sel.appendChild(o);
  });
  sel.value = S.profileId;
  const me = profiles.find((p) => p.id === S.profileId);
  $('homeProfile').innerHTML = me ? `<i data-lucide="user"></i> <span></span>` : ''; if (me) $('homeProfile').lastChild.textContent = me.name;
}
$('profileSel').addEventListener('change', (e) => switchProfile(e.target.value));
$('profileNew').addEventListener('click', async () => {
  const name = (prompt('Nombre del nuevo usuario:') || '').trim().slice(0, 24);
  if (!name) return;
  const id = TinocoDB.id();
  const settings = { ...DEFAULTS, name, profileId: id, lastPos: S.lastPos };
  await TinocoDB.put('profiles', { id, name, createdAt: Date.now(), settings });
  switchProfile(id);
});
$('profileDel').addEventListener('click', async () => {
  if (profiles.length <= 1) { toast('Necesitas al menos un usuario.'); return; }
  const me = profiles.find((p) => p.id === S.profileId);
  if (!confirm(`¿Borrar a "${me?.name}" y todos sus viajes? No se puede deshacer.`)) return;
  const trips = await TinocoDB.trips(S.profileId);
  await Promise.all(trips.map((t) => TinocoDB.del('trips', t.id)));
  await TinocoDB.del('profiles', S.profileId);
  const next = profiles.find((p) => p.id !== S.profileId);
  switchProfile(next.id);
});
async function switchProfile(id) {
  const p = await TinocoDB.get('profiles', id);
  if (!p) return;
  const keep = { lastPos: S.lastPos };
  Object.keys(S).forEach((k) => delete S[k]);
  Object.assign(S, DEFAULTS, p.settings || {}, keep, { profileId: id });
  baseSaveSettings();
  location.reload(); // aplica vehículo, colores, voz y favoritos del usuario
}

/** Lo llama app.js al terminar cada viaje. */
async function recordTrip(rec) {
  try {
    const trip = { ...rec, id: TinocoDB.id(), profileId: S.profileId,
      avgKmh: rec.durationS > 30 ? Math.round((rec.distanceM / 1000) / (rec.durationS / 3600)) : 0 };
    await TinocoDB.put('trips', trip);
    toast(`Viaje guardado en tu historial (${fmtDist(rec.distanceM)})`, 3000);
  } catch { /* sin IndexedDB */ }
}

async function renderTrips() {
  renderProfileSel();
  let trips = [];
  try { trips = (await TinocoDB.trips(S.profileId)).sort((a, b) => b.startedAt - a.startedAt); } catch { /* */ }
  const weekAgo = Date.now() - 7 * 86400000;
  $('stTrips').textContent = trips.length;
  $('stKm').textContent = Math.round(trips.reduce((t, x) => t + x.distanceM, 0) / 1000);
  $('stWeek').textContent = Math.round(trips.filter((x) => x.startedAt > weekAgo).reduce((t, x) => t + x.distanceM, 0) / 1000);
  $('stMax').textContent = trips.reduce((m, x) => Math.max(m, x.maxKmh || 0), 0);
  const list = $('tripList');
  list.innerHTML = trips.length ? '' : '<p class="muted">Aún no hay viajes. Cada vez que navegues con Tinoco se guardará aquí.</p>';
  trips.slice(0, 100).forEach((t) => {
    const row = document.createElement('div');
    row.className = 'trip';
    const date = new Date(t.startedAt).toLocaleString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    row.innerHTML = `<span class="ic"><i data-lucide="${t.mode === 'moto' ? 'motorbike' : 'car'}"></i></span><div class="info"><b></b><span></span></div>
      <button class="btn again">Ir otra vez</button><button class="icon-btn del" aria-label="Borrar"><i data-lucide="trash-2"></i></button>`;
    row.querySelector('b').textContent = `${t.dest?.name || 'Destino'}${t.arrived ? '' : ' (sin terminar)'}${t.simulated ? ' · demo' : ''}`;
    row.querySelector('.info span').textContent = `${date} · ${fmtDist(t.distanceM)} · ${fmtMin(t.durationS)} · prom ${t.avgKmh} km/h`;
    row.querySelector('.again').addEventListener('click', () => {
      setView('map');
      openPlace({ ...t.dest });
      requestRoutes();
    });
    row.querySelector('.del').addEventListener('click', async () => { await TinocoDB.del('trips', t.id); renderTrips(); });
    list.appendChild(row);
  });
}
$('tripExport').addEventListener('click', async () => {
  const data = await TinocoDB.exportAll(S.profileId);
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `tinoco-viajes-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

// ============================================================ RADIO EN VIVO (rock en español, rap y más)
const audio = $('radioAudio');
const canHls = !!audio.canPlayType('application/vnd.apple.mpegurl');
const PRESETS = [
  { name: '105.7 Reactor (IMER)', tags: 'Rock alternativo · CDMX', url: 'https://securestreams7.autopo.st/?uri=http://184.164.75.138:8002/stream', em: 'guitar' },
  { name: 'Rock en Español', tags: 'México, España y Argentina', url: 'https://18193.live.streamtheworld.com:443/ACIR20_S01AAC.aac', em: 'flame' },
  { name: '90.9 Ibero', tags: 'Alternativo · CDMX', url: 'https://noasrv.caster.fm:10182/stream', em: 'radio' },
  { name: 'Radio UNAM 96.1', tags: 'Cultura · CDMX', url: 'https://tv.radiohosting.online:9484/stream', em: 'graduation-cap' },
  { name: 'Mix Ochentas', tags: 'Rock y new wave de los 80', url: 'https://playerservices.streamtheworld.com/api/livestream-redirect/ACIR13_s01AAC.aac', em: 'cassette-tape' },
  { name: 'Guarida Hip Hop', tags: 'Rap en español', url: 'https://stream.zeno.fm/ukum8z9cmvduv', em: 'mic-vocal' },
  { name: 'Colombia Urbana', tags: 'Hip hop / urbano', url: 'https://play10.tikast.com/proxy/colurbana?mp=/stream', em: 'disc-3' },
  { name: 'Radio Flow', tags: 'Rap y hip hop · España', url: 'https://topradio.uno:8018/live', em: 'headphones' },
];
const GENRES = [
  ['Favoritas', null],
  ['Rock en español', { tag: 'rock en español' }],
  ['Rap / Hip hop', { tag: 'hip hop', language: 'spanish' }],
  ['Rap', { tag: 'rap' }],
  ['Rock MX', { tag: 'rock', countrycode: 'MX' }],
  ['Alternativo', { tag: 'alternative' }],
  ['Ska / Punk', { tag: 'ska' }],
  ['Noticias CDMX', { tag: 'noticias', countrycode: 'MX' }],
];
const RB_SERVERS = ['de1', 'fi1', 'at1'];
let current = null;

async function radioBrowser(params) {
  const q = new URLSearchParams({ hidebroken: 'true', order: 'clickcount', reverse: 'true', limit: '30', is_https: 'true', ...params });
  for (const sv of RB_SERVERS) {
    try {
      const res = await fetch(`https://${sv}.api.radio-browser.info/json/stations/search?${q}`);
      if (res.ok) return (await res.json()).filter((x) => x.url_resolved?.startsWith('https://') && (canHls || !/\.m3u8/i.test(x.url_resolved)));
    } catch { /* siguiente servidor */ }
  }
  throw new Error('Radio Browser no responde');
}

function renderGenres(active = 0) {
  const wrap = $('genreChips');
  wrap.innerHTML = '';
  GENRES.forEach(([label], i) => {
    const b = document.createElement('button');
    b.className = `chip${i === active ? ' sel' : ''}`;
    b.textContent = label;
    b.addEventListener('click', () => loadGenre(i));
    wrap.appendChild(b);
  });
}
async function loadGenre(i) {
  renderGenres(i);
  const g = GENRES[i][1];
  if (!g) { renderStations(PRESETS); return; }
  $('stationList').innerHTML = '<p class="muted">Buscando estaciones…</p>';
  try {
    const list = await radioBrowser(g);
    renderStations(list.map((x) => ({ name: x.name.trim(), tags: [x.countrycode, x.tags?.split(',').slice(0, 3).join(', ')].filter(Boolean).join(' · '), url: x.url_resolved, favicon: x.favicon, uuid: x.stationuuid })));
  } catch {
    $('stationList').innerHTML = '<p class="muted">No pude cargar estaciones. Revisa tu conexión.</p>';
  }
}
$('radioSearchBtn').addEventListener('click', searchRadio);
$('radioSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') searchRadio(); });
async function searchRadio() {
  const q = $('radioSearch').value.trim();
  if (!q) return;
  $('stationList').innerHTML = '<p class="muted">Buscando…</p>';
  try {
    const [byName, byTag] = await Promise.all([radioBrowser({ name: q }), radioBrowser({ tag: q.toLowerCase() })]);
    const seen = new Set();
    const list = [...byName, ...byTag].filter((x) => !seen.has(x.stationuuid) && seen.add(x.stationuuid));
    renderStations(list.map((x) => ({ name: x.name.trim(), tags: [x.countrycode, x.tags?.split(',').slice(0, 3).join(', ')].filter(Boolean).join(' · '), url: x.url_resolved, favicon: x.favicon, uuid: x.stationuuid })));
  } catch { $('stationList').innerHTML = '<p class="muted">Sin resultados.</p>'; }
}

function renderStations(list) {
  const wrap = $('stationList');
  wrap.innerHTML = list.length ? '' : '<p class="muted">Sin estaciones.</p>';
  list.forEach((st) => {
    const row = document.createElement('div');
    row.className = `station${current?.url === st.url ? ' on' : ''}`;
    const logo = st.favicon?.startsWith('https://') ? `<img alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="logo"><i data-lucide="${st.em || 'radio'}"></i></span>`;
    row.innerHTML = `${logo}<div class="meta"><b></b><span></span></div><span class="st-state"><i data-lucide="${current?.url === st.url ? 'audio-lines' : 'play'}"></i></span>`;
    if (st.favicon?.startsWith('https://')) {
      const img = row.querySelector('img');
      img.src = st.favicon;
      img.onerror = () => { const sp = Object.assign(document.createElement('span'), { className: 'logo' }); sp.innerHTML = '<i data-lucide="radio"></i>'; img.replaceWith(sp); };
    }
    row.querySelector('b').textContent = st.name;
    row.querySelector('.meta span').textContent = st.tags || '';
    row.addEventListener('click', () => playStation(st));
    wrap.appendChild(row);
  });
}

function playStation(st) {
  current = st;
  S.lastStation = st;
  saveSettings();
  audio.src = st.url;
  audio.volume = S.radioVolume;
  audio.play().then(() => {
    updateNowPlaying();
    if (st.uuid) fetch(`https://de1.api.radio-browser.info/json/url/${st.uuid}`).catch(() => {}); // contador de clics (cortesía)
  }).catch(() => toast('Esa estación no responde. Prueba otra.'));
  updateNowPlaying();
  document.querySelectorAll('.station').forEach((r) => r.classList.toggle('on', r.querySelector('b')?.textContent === st.name));
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: st.name, artist: st.tags || 'Tinoco Radio', album: 'Tinoco DriveOS',
      artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }] });
    navigator.mediaSession.setActionHandler('play', () => audio.play());
    navigator.mediaSession.setActionHandler('pause', () => audio.pause());
  }
}
function togglePlay() {
  if (!audio.src) { if (S.lastStation) playStation(S.lastStation); else setView('music'); return; }
  if (audio.paused) audio.play().catch(() => toast('No se pudo reproducir.')); else audio.pause();
}
function updateNowPlaying() {
  const playing = !!audio.src && !audio.paused;
  const name = current?.name || S.lastStation?.name;
  ['radioPlay', 'homePlay'].forEach((id) => { setIcon($(id), playing ? 'pause' : 'play'); $(id).classList.toggle('playing', playing); });
  $('radioNow').textContent = name || 'Nada sonando';
  $('radioNowSub').textContent = playing ? `En vivo · ${current?.tags || ''}` : name ? 'En pausa' : 'Toca una estación';
  $('homeStation').textContent = name || 'Elige una estación';
  $('homeStationSub').textContent = playing ? 'EN VIVO' : 'Rock en español · Rap · CDMX';
}
['play', 'pause', 'playing', 'emptied'].forEach((ev) => audio.addEventListener(ev, updateNowPlaying));
audio.addEventListener('error', () => { if (audio.src) toast('Se cortó la señal de la estación. Prueba otra.'); });
$('radioPlay').addEventListener('click', togglePlay);
$('homePlay').addEventListener('click', togglePlay);
$('radioVol').value = S.radioVolume;
$('radioVol').addEventListener('input', (e) => { S.radioVolume = Number(e.target.value); audio.volume = S.radioVolume; saveSettings(); });

/** La voz de Tinoco baja la radio mientras habla (app.js llama a esto). */
let duckTimer = null;
window.duckAudio = (on) => {
  if (!audio.src) return;
  clearInterval(duckTimer);
  const target = on ? S.radioVolume * 0.2 : S.radioVolume;
  duckTimer = setInterval(() => {
    const d = target - audio.volume;
    if (Math.abs(d) < 0.02) { audio.volume = target; clearInterval(duckTimer); return; }
    audio.volume = Math.max(0, Math.min(1, audio.volume + d * 0.35));
  }, 30);
};
renderGenres(0);
updateNowPlaying();

// ============================================================ CÁMARA (dashcam / cámara de casco)
let camStream = null, recorder = null, chunks = [];
async function listCams() {
  const sel = $('camDevice');
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    sel.innerHTML = '';
    devs.forEach((d, i) => {
      const o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || `Cámara ${i + 1}`;
      sel.appendChild(o);
    });
    if (!devs.length) sel.innerHTML = '<option value="">Sin cámaras</option>';
  } catch { sel.innerHTML = '<option value="">Cámara no disponible</option>'; }
}
async function startCam() {
  if (!navigator.mediaDevices?.getUserMedia) { toast('Este navegador no permite usar la cámara.'); return; }
  stopCam();
  const id = $('camDevice').value;
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: id ? { deviceId: { exact: id }, width: { ideal: 1920 }, height: { ideal: 1080 } } : { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    $('camVideo').srcObject = camStream;
    $('camPipVideo').srcObject = camStream;
    $('camEmpty').classList.add('hidden');
    listCams();
  } catch (e) {
    toast(e.name === 'NotAllowedError' ? 'Permite el acceso a la cámara para usarla.' : 'No pude abrir esa cámara.');
  }
}
function stopCam() {
  if (recorder?.state === 'recording') recorder.stop();
  camStream?.getTracks().forEach((t) => t.stop());
  camStream = null;
  $('camEmpty').classList.remove('hidden');
  $('camPipBox').classList.add('hidden');
}
function toggleRec() {
  if (!camStream) { toast('Primero enciende la cámara.'); return; }
  if (recorder?.state === 'recording') { recorder.stop(); return; }
  const type = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'].find((t) => window.MediaRecorder?.isTypeSupported?.(t));
  if (!type) { toast('Este navegador no puede grabar video.'); return; }
  chunks = [];
  recorder = new MediaRecorder(camStream, { mimeType: type, videoBitsPerSecond: 4_000_000 });
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = async () => {
    $('camRec').classList.add('hidden');
    $('camRecBtn').innerHTML = '<i data-lucide="circle-dot"></i> Grabar';
    const blob = new Blob(chunks, { type });
    try {
      await TinocoDB.put('clips', { id: TinocoDB.id(), profileId: S.profileId, createdAt: Date.now(), size: blob.size, type, blob });
      // Conserva sólo los 12 más recientes para no llenar el teléfono.
      const clips = (await TinocoDB.clips(S.profileId)).sort((a, b) => b.createdAt - a.createdAt);
      await Promise.all(clips.slice(12).map((c) => TinocoDB.del('clips', c.id)));
      toast('Video guardado');
    } catch { toast('No se pudo guardar el video (espacio lleno).'); }
    renderClips();
  };
  recorder.start(1000);
  $('camRec').classList.remove('hidden');
  $('camRecBtn').innerHTML = '<i data-lucide="square"></i> Detener';
}
async function renderClips() {
  listCams();
  const wrap = $('clipList');
  let clips = [];
  try { clips = (await TinocoDB.clips(S.profileId)).sort((a, b) => b.createdAt - a.createdAt); } catch { /* */ }
  wrap.innerHTML = clips.length ? '' : '<p class="muted">Sin videos todavía.</p>';
  clips.forEach((c) => {
    const row = document.createElement('div');
    row.className = 'clip';
    row.innerHTML = `<span></span><button class="btn dl">Descargar</button><button class="icon-btn del" aria-label="Borrar"><i data-lucide="trash-2"></i></button>`;
    row.querySelector('span').textContent = `${new Date(c.createdAt).toLocaleString('es-MX')} · ${(c.size / 1048576).toFixed(1)} MB`;
    row.querySelector('.dl').addEventListener('click', () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(c.blob);
      a.download = `tinoco-${new Date(c.createdAt).toISOString().replace(/[:.]/g, '-')}.${c.type.includes('mp4') ? 'mp4' : 'webm'}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    });
    row.querySelector('.del').addEventListener('click', async () => { await TinocoDB.del('clips', c.id); renderClips(); });
    wrap.appendChild(row);
  });
}
$('camStart').addEventListener('click', startCam);
$('camStop').addEventListener('click', stopCam);
$('camRecBtn').addEventListener('click', toggleRec);
$('camDevice').addEventListener('change', () => { if (camStream) startCam(); });
$('camPip').addEventListener('click', () => {
  if (!camStream) { toast('Primero enciende la cámara.'); return; }
  $('camPipBox').classList.remove('hidden');
  setView('map');
});
$('camPipClose').addEventListener('click', () => $('camPipBox').classList.add('hidden'));
// Ventanita de cámara arrastrable sobre el mapa.
(() => {
  const box = $('camPipBox');
  let sx, sy, ox, oy;
  box.addEventListener('pointerdown', (e) => {
    if (e.target.tagName === 'BUTTON') return;
    box.setPointerCapture(e.pointerId);
    const r = box.getBoundingClientRect();
    sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
  });
  box.addEventListener('pointermove', (e) => {
    if (sx == null) return;
    box.style.left = `${ox + e.clientX - sx}px`; box.style.top = `${oy + e.clientY - sy}px`;
    box.style.right = 'auto'; box.style.bottom = 'auto';
  });
  box.addEventListener('pointerup', () => { sx = null; });
})();
setInterval(() => {
  if (!camStream) return;
  $('camTime').textContent = new Date().toLocaleTimeString('es-MX', { hour12: false });
  $('camSpeed').textContent = `${Math.round(state.pos?.speed ?? 0)} km/h`;
}, 500);

// ============================================================ LATENCIA (internet y GPS)
let lastPing = null;
async function measureLatency() {
  const t0 = performance.now();
  try {
    await fetch(`https://api.open-meteo.com/v1/forecast?latitude=19.43&longitude=-99.13&current=is_day&_=${Date.now()}`, { cache: 'no-store' });
    lastPing = Math.round(performance.now() - t0);
  } catch { lastPing = null; }
  const el = $('dockPing');
  el.textContent = lastPing == null ? 'sin red' : `${lastPing} ms`;
  el.style.color = lastPing == null ? '#FF1744' : lastPing < 200 ? '#00E676' : lastPing < 500 ? '#FFB300' : '#FF6D00';
  renderLatency();
}
function renderLatency() {
  const c = navigator.connection;
  $('latNet').textContent = lastPing == null ? '—' : lastPing;
  $('latType').textContent = c?.effectiveType ? `${c.effectiveType.toUpperCase()}${c.downlink ? ` · ${c.downlink} Mb/s` : ''}` : (navigator.onLine ? 'En línea' : 'Sin red');
  $('latGps').textContent = state.pos?.acc != null ? `±${Math.round(state.pos.acc)} m` : '—';
  $('latGpsAge').textContent = state.pos?.t ? `${Math.max(0, Math.round((Date.now() - state.pos.t) / 1000))} s` : '—';
}
measureLatency();
setInterval(measureLatency, 20000);
setInterval(() => { if (document.body.dataset.view === 'more') renderLatency(); }, 1000);

// ============================================================ REDES CDMX (WiFi gratis + avisos oficiales)
const REDES = [
  ['traffic-cone', 'OVIAL CDMX', 'Tráfico y vialidades en vivo', 'https://x.com/OVIALCDMX'],
  ['cctv', 'C5 CDMX', 'Monitoreo de la ciudad', 'https://x.com/C5_CDMX'],
  ['shield', 'SSC CDMX', 'Seguridad ciudadana', 'https://x.com/SSC_CDMX'],
  ['train-front', 'Metro CDMX', 'Servicio del Metro', 'https://x.com/MetroCDMX'],
  ['bus', 'Metrobús', 'Servicio del Metrobús', 'https://x.com/MetrobusCDMX'],
  ['route', 'SEMOVI', 'Movilidad', 'https://x.com/LaSEMOVI'],
  ['factory', 'CAMe', 'Contingencias ambientales', 'https://x.com/CAMegalopolis'],
  ['wind', 'Calidad del aire', 'Índice en tiempo real', 'http://www.aire.cdmx.gob.mx/'],
];
(() => {
  const grid = $('redesGrid');
  REDES.forEach(([em, name, sub, url]) => {
    const a = document.createElement('a');
    a.className = 'red'; a.href = url; a.target = '_blank'; a.rel = 'noopener';
    a.innerHTML = `<span class="em"><i data-lucide="${em}"></i></span><div><b></b><span></span></div>`;
    a.querySelector('b').textContent = name;
    a.querySelector('div span').textContent = sub;
    grid.appendChild(a);
  });
})();
let wifiPoints = null;
async function loadWifi() {
  if (wifiPoints) return wifiPoints;
  $('wifiInfo').textContent = 'Cargando 27 mil puntos de WiFi gratis…';
  wifiPoints = await (await fetch('data/wifi_cdmx.json')).json();
  $('wifiInfo').textContent = `${wifiPoints.length.toLocaleString('es-MX')} puntos de WiFi gratis en la ciudad.`;
  return wifiPoints;
}
async function setWifiLayer(on) {
  S.wifiLayer = on; saveSettings();
  if (!on) { if (map.getLayer('wifi-pts')) ['wifi-clusters', 'wifi-pts'].forEach((l) => map.setLayoutProperty(l, 'visibility', 'none')); return; }
  const pts = await loadWifi();
  if (!map.getSource('wifi')) {
    map.addSource('wifi', { type: 'geojson', cluster: true, clusterRadius: 40, clusterMaxZoom: 15,
      data: { type: 'FeatureCollection', features: pts.map(([lng, lat, prog]) => ({ type: 'Feature', properties: { p: prog }, geometry: { type: 'Point', coordinates: [lng, lat] } })) } });
    map.addLayer({ id: 'wifi-clusters', type: 'circle', source: 'wifi', slot: 'top', filter: ['has', 'point_count'],
      paint: { 'circle-color': '#448AFF', 'circle-opacity': 0.55, 'circle-radius': ['step', ['get', 'point_count'], 10, 50, 14, 300, 20], 'circle-emissive-strength': 1 } });
    map.addLayer({ id: 'wifi-pts', type: 'circle', source: 'wifi', slot: 'top', filter: ['!', ['has', 'point_count']],
      paint: { 'circle-color': '#448AFF', 'circle-radius': 4, 'circle-stroke-color': '#fff', 'circle-stroke-width': 1, 'circle-emissive-strength': 1 } });
  } else {
    ['wifi-clusters', 'wifi-pts'].forEach((l) => map.setLayoutProperty(l, 'visibility', 'visible'));
  }
}
$('wifiLayerChk').checked = S.wifiLayer;
$('wifiLayerChk').addEventListener('change', (e) => setWifiLayer(e.target.checked));
map.on('style.load', () => { if (S.wifiLayer) setWifiLayer(true); });
$('wifiNearest').addEventListener('click', async () => {
  const pts = await loadWifi();
  const o = origin();
  let best = null, bd = Infinity;
  pts.forEach(([lng, lat, prog]) => { const d = dist(o, { lng, lat }); if (d < bd) { bd = d; best = { lng, lat, prog }; } });
  if (!best) return;
  $('wifiInfo').textContent = `El más cercano está a ${fmtDist(bd)} (${best.prog || 'WiFi CDMX'}). Red: "WiFi Gratis CDMX".`;
  setView('map');
  openPlace({ name: 'WiFi gratis CDMX', address: `${best.prog || 'Punto de acceso'} · a ${fmtDist(bd)}`, lng: best.lng, lat: best.lat });
});

// ============================================================ MODO MOTO
function applyMoto() { document.body.classList.toggle('moto', isMoto()); }
function renderMoto() {
  $('motoOn').checked = isMoto();
  $('motoModel').value = S.motoModel || '';
  $('motoCC').value = S.motoCC || '';
  document.querySelectorAll('#segMotoRule button').forEach((b) => b.classList.toggle('sel', b.dataset.v === String(S.motoRule)));
  document.querySelectorAll('#segMotoFast button').forEach((b) => b.classList.toggle('sel', b.dataset.v === S.motoFastPref));
  const ok = motoFastAllowed();
  $('motoVerdict').innerHTML = S.motoCC
    ? `<i data-lucide="${ok ? 'shield-check' : 'triangle-alert'}"></i> Con ${S.motoCC} cc y la regla de ${S.motoRule} cc, ${ok ? 'tu moto <b>sí puede</b> usar los carriles centrales.' : 'tu moto <b>no debería</b> usar los carriles centrales de vías rápidas.'}`
    : '';
  $('motoVerdict').className = `moto-verdict ${ok ? 'ok' : 'warn'}`;
}
function applyMotoFastPref() {
  // "Evitar" quita las vías rápidas de todas las búsquedas; "decido yo" y "permitir" las incluyen
  // (y en "decido yo" además se buscan variantes sin vías rápidas para comparar).
  S.motoAvoidFast = S.motoFastPref === 'avoid';
  saveSettings();
  renderMoto();
}
$('motoModel').addEventListener('input', (e) => { S.motoModel = e.target.value.trim(); saveSettings(); });
$('motoCC').addEventListener('change', (e) => { S.motoCC = Math.max(0, Number(e.target.value) || 0); applyMotoFastPref(); });
document.querySelectorAll('#segMotoRule button').forEach((b) => b.addEventListener('click', () => { S.motoRule = b.dataset.v; applyMotoFastPref(); }));
document.querySelectorAll('#segMotoFast button').forEach((b) => b.addEventListener('click', () => { S.motoFastPref = b.dataset.v; applyMotoFastPref(); }));
$('motoOn').addEventListener('change', (e) => {
  S.mode = e.target.checked ? 'moto' : 'auto';
  if (e.target.checked && S.vehicle !== 'moto') { S.vehicle = 'moto'; renderVehicle(); }
  if (!e.target.checked && S.vehicle === 'moto') { S.vehicle = 'sedan'; renderVehicle(); }
  saveSettings(); applyMoto();
  say(e.target.checked ? 'Modo moto activado. Rutas para moto, botones grandes y aviso de lluvia.' : 'Modo auto activado.', true, 'ok');
});

applyMoto();

// Aviso de lluvia en la próxima hora (Open-Meteo, cada 15 min). Clave para la moto.
let rainWarnedAt = 0;
async function checkRain() {
  const o = origin();
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${o.lat.toFixed(3)}&longitude=${o.lng.toFixed(3)}&minutely_15=precipitation&forecast_minutely_15=8&timezone=America%2FMexico_City`;
    const j = await (await fetch(url)).json();
    const times = j.minutely_15?.time || [];
    const pr = j.minutely_15?.precipitation || [];
    const now = Date.now();
    let idx = -1;
    for (let i = 0; i < pr.length; i++) if (pr[i] >= 0.2 && new Date(times[i]).getTime() > now - 15 * 60000) { idx = i; break; }
    const card = $('rainCard');
    if (idx < 0) { card.classList.add('hidden'); return; }
    const mins = Math.max(0, Math.round((new Date(times[idx]).getTime() - now) / 60000));
    const txt = mins <= 5 ? 'Está lloviendo o empieza ya.' : `Lluvia en unos ${mins} minutos (${pr[idx].toFixed(1)} mm).`;
    $('rainText').textContent = `${txt}${isMoto() ? ' Ponte el impermeable y baja la velocidad.' : ''}`;
    card.classList.remove('hidden');
    if (isMoto() && now - rainWarnedAt > 30 * 60000) {
      rainWarnedAt = now;
      say(`Ojo: ${txt} Ponte el impermeable.`, false, 'radar');
    }
  } catch { /* sin red */ }
}
checkRain();
setInterval(checkRain, 15 * 60000);

// ============================================================ Arranque
initProfiles();
