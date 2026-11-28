/* Tinoco DriveOS — tablero de auto: dock, Inicio con tarjetas, Música, Contactos, clima en vivo,
   tiempos a Casa/Trabajo con tráfico, lluvia real en el mapa y selector de voz.
   Usa las funciones y el estado globales de app.js. */
'use strict';

// ============================================================ Vistas
function setView(v) {
  if (v === 'settings') { renderSettings(); $('settings').classList.remove('hidden'); return; }
  document.body.dataset.view = v;
  document.querySelectorAll('.dock-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  if (v === 'home') refreshHome();
  if (v === 'map') setTimeout(() => map.resize(), 50);
}
document.querySelectorAll('.dock-btn').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
$('btnStart').addEventListener('click', () => setView('map'));
$('cardNav').addEventListener('click', () => setView('map'));
$('goSearch').addEventListener('click', () => { setView('map'); setTimeout(() => input.focus(), 80); });
['goHome', 'goWork'].forEach((id) => $(id).addEventListener('click', () => {
  const fav = id === 'goHome' ? S.home : S.work;
  setView('map');
  if (!fav) {
    toast(`Busca tu ${id === 'goHome' ? 'casa' : 'trabajo'} y toca el botón ${id === 'goHome' ? 'Casa' : 'Trabajo'} para guardarlo.`, 4500);
    setTimeout(() => input.focus(), 80);
    return;
  }
  openPlace({ ...fav });
  requestRoutes();
}));
addEventListener('resize', () => map.resize());

// ============================================================ Reloj, saludo, conexión
function tick() {
  const now = new Date();
  const hhmm = now.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Mexico_City' });
  $('dockClock').textContent = hhmm;
  $('homeClock').textContent = hhmm;
  $('homeHello').textContent = greeting().replace(/\.$/, '');
}
setInterval(tick, 10000);
tick();
function netStatus() { $('dockNet').classList.toggle('off', !navigator.onLine); }
addEventListener('online', netStatus);
addEventListener('offline', netStatus);
netStatus();

// ============================================================ Tarjetas de Inicio
const etaCache = {};
async function etaTo(fav, key) {
  const el = $(key === 'home' ? 'etaHome' : 'etaWork');
  if (!fav) { el.textContent = 'Configurar'; return; }
  const o = origin();
  if (dist(o, fav) < 150) { el.textContent = 'Aquí'; return; }
  const c = etaCache[key];
  if (c && Date.now() - c.t < 3 * 60000 && dist(c.o, o) < 500) { el.textContent = c.txt; return; }
  el.textContent = '…';
  try {
    const url = `https://api.mapbox.com/directions/v5/mapbox/driving-traffic/${o.lng},${o.lat};${fav.lng},${fav.lat}?overview=false&access_token=${TOKEN}`;
    const json = await (await fetch(url)).json();
    const r = json.routes?.[0];
    const txt = r ? fmtMin(r.duration) : '—';
    etaCache[key] = { t: Date.now(), o, txt };
    el.textContent = txt;
  } catch { el.textContent = '—'; }
}

function refreshHome() {
  tick();
  etaTo(S.home, 'home');
  etaTo(S.work, 'work');
  // Radares cerca (3 km)
  const o = origin();
  const near = state.radars.map((r) => dist(o, r)).filter((d) => d < 3000).sort((a, b) => a - b);
  $('radarCount').textContent = near.length;
  $('radarText').textContent = near.length ? `el más cercano a ${fmtDist(near[0])}` : 'ninguno a 3 km';
  // Hoy No Circula
  const h = hoyNoCircula();
  $('homeHnc').textContent = S.plateDigit === '' || !S.holo ? 'Configura tu placa y holograma en Ajustes'
    : h ? `Hoy NO circulas (engomado ${h.color}) de 5:00 a 22:00` : 'Hoy sí circulas';
}
setInterval(() => { if (document.body.dataset.view === 'home') refreshHome(); }, 60000);

// Tarjeta de navegación en Inicio (espejo del banner) mientras hay ruta activa.
setInterval(() => {
  const on = !!state.nav;
  $('cardNav').classList.toggle('hidden', !on);
  if (!on) return;
  setIcon($('homeArrow'), $('navArrow').dataset.icon || 'arrow-up');
  $('homeDist').textContent = $('navDist').textContent;
  $('homeInstr').textContent = $('navInstr').textContent;
  $('homeEta').textContent = `Llegas ${$('navEtaTime').textContent} · ${$('navEtaRest').textContent}`;
}, 1000);

// ============================================================ Clima en vivo (Open-Meteo, sin llave) + lluvia en el mapa
const WMO = (c, day) => {
  if (c === 0) return [day ? 'sun' : 'moon', 'Despejado'];
  if (c <= 2) return [day ? 'cloud-sun' : 'cloud-moon', 'Poco nublado'];
  if (c === 3) return ['cloud', 'Nublado'];
  if (c === 45 || c === 48) return ['cloud-fog', 'Neblina'];
  if (c >= 51 && c <= 57) return ['cloud-drizzle', 'Llovizna'];
  if ((c >= 61 && c <= 67) || (c >= 80 && c <= 82)) return ['cloud-rain', 'Lluvia'];
  if (c >= 71 && c <= 77) return ['cloud-snow', 'Aguanieve'];
  if (c >= 95) return ['cloud-lightning', 'Tormenta'];
  return ['thermometer', ''];
};
let wxCode = null;
async function refreshWeather() {
  const o = origin();
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${o.lat.toFixed(3)}&longitude=${o.lng.toFixed(3)}&current=temperature_2m,weather_code,is_day&timezone=America%2FMexico_City`;
    const j = await (await fetch(url)).json();
    const c = j.current;
    const [ico, txt] = WMO(c.weather_code, c.is_day === 1);
    const t = `${Math.round(c.temperature_2m)}°`;
    setIcon($('wxIcon'), ico);
    $('wxTemp').textContent = t;
    $('wxText').textContent = txt;
    $('dockTemp').textContent = t;
    wxCode = c.weather_code;
    applyWeatherFx();
  } catch {
    $('wxText').textContent = 'Sin datos';
  }
}
function applyWeatherFx() {
  if (wxCode == null || !map.isStyleLoaded()) return;
  const rain = (wxCode >= 51 && wxCode <= 67) || (wxCode >= 80 && wxCode <= 82) || wxCode >= 95;
  const storm = wxCode >= 95 || wxCode === 65 || wxCode === 82;
  try {
    if (typeof map.setRain === 'function') {
      map.setRain(rain ? {
        density: storm ? 0.85 : 0.45, intensity: storm ? 1 : 0.7, color: '#a8adbc', opacity: 0.7,
        vignette: storm ? 0.7 : 0.4, 'vignette-color': '#464646', direction: [0, 80],
        'droplet-size': [2.6, 18], 'distortion-strength': 0.6, 'center-thinning': 0,
      } : null);
    }
    if (wxCode === 45 || wxCode === 48) map.setFog({ range: [0.4, 3], color: '#9aa3ab', 'horizon-blend': 0.3 });
  } catch { /* efecto no soportado en esta versión */ }
}
map.on('style.load', applyWeatherFx);
refreshWeather();
setInterval(refreshWeather, 15 * 60000);

// ============================================================ Música
/** Logo oficial (Simple Icons) o icono Lucide. */
function iconHtml(k) { return k.startsWith('brands/') ? `<img class="brand" src="icons/${k}.svg" alt="">` : `<i data-lucide="${k}"></i>`; }
const MUSIC = [
  ['Spotify', 'brands/spotify', 'https://open.spotify.com', 'linear-gradient(145deg,#1ED760,#128C3F)'],
  ['YouTube Music', 'brands/youtubemusic', 'https://music.youtube.com', 'linear-gradient(145deg,#FF3B3B,#B00000)'],
  ['Apple Music', 'brands/applemusic', 'https://music.apple.com', 'linear-gradient(145deg,#FF5A70,#C21E3A)'],
  ['Amazon Music', 'music', 'https://music.amazon.com.mx', 'linear-gradient(145deg,#25D1FF,#0077B6)'],
  ['Deezer', 'brands/deezer', 'https://www.deezer.com/mx/', 'linear-gradient(145deg,#B45CFF,#6A1BBF)'],
  ['Radio', 'radio', 'https://tunein.com/radio/Mexico-City-r100143/', 'linear-gradient(145deg,#2EE6D6,#0E8C82)'],
];
function renderMusic() {
  const grid = $('musicGrid');
  const mini = $('musicMini');
  grid.innerHTML = '';
  mini.innerHTML = '';
  MUSIC.forEach(([name, em, url, bg], i) => {
    const a = document.createElement('a');
    a.className = 'app-tile'; a.href = url; a.target = '_blank'; a.rel = 'noopener';
    a.style.background = bg;
    a.innerHTML = `<span class="em">${iconHtml(em)}</span><span></span>`;
    a.lastChild.textContent = name;
    grid.appendChild(a);
    if (i < 4) {
      const m = document.createElement('a');
      m.className = 'mini-tile'; m.href = url; m.target = '_blank'; m.rel = 'noopener';
      m.style.background = bg; m.title = name; m.innerHTML = iconHtml(em);
      mini.appendChild(m);
    }
  });
}
renderMusic();

// ============================================================ Contactos (llamar / WhatsApp / mandar llegada)
const digits = (s) => (s || '').replace(/\D/g, '');
function waNumber(p) { const d = digits(p); return d.length === 10 ? `52${d}` : d; }
function etaText() {
  if (!state.nav) return '';
  return `Voy en camino a ${state.nav.dest.name}. Llego aprox. a las ${$('navEtaTime').textContent}.`;
}
function renderContacts() {
  const list = $('contactList');
  list.innerHTML = '';
  if (!S.contacts.length) {
    list.innerHTML = '<p class="muted">Agrega a tus favoritos para llamarles o mandarles tu hora de llegada con un toque.</p>';
    return;
  }
  S.contacts.forEach((c, i) => {
    const row = document.createElement('div');
    row.className = 'contact';
    const initials = c.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
    row.innerHTML = `<div class="av"></div><div class="nm"><span></span><small></small></div>
      <a class="call" aria-label="Llamar"><i data-lucide="phone"></i></a><a class="wa" target="_blank" rel="noopener" aria-label="WhatsApp"><img class="brand" src="icons/brands/whatsapp.svg" alt=""></a>
      <button class="del" aria-label="Quitar"><i data-lucide="x"></i></button>`;
    row.querySelector('.av').textContent = initials;
    row.querySelector('.nm span').textContent = c.name;
    row.querySelector('.nm small').textContent = c.phone;
    row.querySelector('.call').href = `tel:+${waNumber(c.phone)}`;
    const wa = row.querySelector('.wa');
    wa.addEventListener('click', () => { wa.href = `https://wa.me/${waNumber(c.phone)}${etaText() ? `?text=${encodeURIComponent(etaText())}` : ''}`; });
    wa.href = `https://wa.me/${waNumber(c.phone)}`;
    row.querySelector('.del').addEventListener('click', () => { S.contacts.splice(i, 1); saveSettings(); renderContacts(); });
    list.appendChild(row);
  });
}
$('cAdd').addEventListener('click', () => {
  const name = $('cName').value.trim();
  const phone = $('cPhone').value.trim();
  if (!name || digits(phone).length < 8) { toast('Escribe nombre y celular (10 dígitos).'); return; }
  S.contacts.push({ name, phone });
  saveSettings();
  $('cName').value = ''; $('cPhone').value = '';
  renderContacts();
});
renderContacts();

// ============================================================ Selector de voz (en Ajustes)
function renderVoiceSettings() {
  if (!('speechSynthesis' in window)) return;
  pickVoice();
  const sel = $('setVoiceName');
  sel.innerHTML = '';
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = `Automática (la mejor: ${esVoices[0]?.name || 'del sistema'})`;
  sel.appendChild(auto);
  esVoices.forEach((v) => {
    const o = document.createElement('option');
    o.value = v.name;
    o.textContent = `${v.name} (${v.lang})${voiceScore(v) >= 60 ? ' · alta calidad' : ''}`;
    sel.appendChild(o);
  });
  sel.value = S.voiceName;
  const best = esVoices[0] ? voiceScore(esVoices[0]) : 0;
  $('voiceHint').textContent = best >= 60
    ? 'Las marcadas como "alta calidad" son las más naturales.'
    : 'Tu dispositivo sólo trae voces básicas. Para una voz natural: Android → Ajustes → Texto a voz → Google → instala "Español (México)" de alta calidad. En PC, abre Tinoco en Microsoft Edge (voces "Natural").';
  $('setVoiceRate').value = S.voiceRate;
  $('setVoicePitch').value = S.voicePitch;
  $('setChimes').checked = S.chimes;
}
const baseRenderSettings = renderSettings;
renderSettings = function renderSettingsWithVoice() { baseRenderSettings(); renderVoiceSettings(); };
$('setVoiceName').addEventListener('change', (e) => { S.voiceName = e.target.value; saveSettings(); pickVoice(); say('Así sueno ahora. ¿Te late?', true, 'ok'); });
$('setVoiceRate').addEventListener('change', (e) => { S.voiceRate = Number(e.target.value); saveSettings(); say('Probando velocidad.', true); });
$('setVoicePitch').addEventListener('change', (e) => { S.voicePitch = Number(e.target.value); saveSettings(); say('Probando tono.', true); });
$('setChimes').addEventListener('change', (e) => { S.chimes = e.target.checked; saveSettings(); chime('nav'); });

// ============================================================ Arranque
setView('home');
// Los radares y la ubicación llegan unos segundos después: refrescar Inicio cuando estén.
const waitData = setInterval(() => {
  if (state.radars.length) { clearInterval(waitData); if (document.body.dataset.view === 'home') refreshHome(); }
}, 800);
