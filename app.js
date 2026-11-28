/* Tinoco DriveOS — web. Mapa 3D, búsqueda (Mapbox Search Box), rutas alternativas con tráfico en vivo
   (Mapbox Directions driving-traffic), navegación por voz, radares oficiales de fotocívica (CDMX). */
'use strict';

const CFG = window.TINOCO_CONFIG || {};
const TOKEN = CFG.mapboxToken || '';
mapboxgl.accessToken = TOKEN;

const CDMX = { lng: -99.1332, lat: 19.4326 };
/** CDMX + ~30 km (Naucalpan, Tlalnepantla, Ecatepec, Neza, Huixquilucan, Texcoco…): oeste, sur, este, norte. */
const METRO_BBOX = [-99.65, 18.78, -98.66, 19.86];
const $ = (id) => document.getElementById(id);
const EMPTY = { type: 'FeatureCollection', features: [] };
const ACCENTS = ['#00E5FF', '#00E676', '#FFB300', '#FF2BD6', '#FF1744'];

// ============================================================ Ajustes ("Mi Tinoco")
const DEFAULTS = {
  name: '', accent: '#00E5FF', light: 'auto', voice: true, radars: true, buildings: true,
  traffic: true, avoidTolls: false, speedLimit: 0, sim: false, view3d: true,
  home: null, work: null, recents: [],
  vehicle: 'sedan', vehicleColor: 'accent', vehicleSize: 40, plateDigit: '', holo: '',
  voiceName: '', voiceRate: 1.0, voicePitch: 1.0, chimes: true, contacts: [],
  mode: 'auto', motoAvoidFast: false, motoCC: 250, motoRule: '600', motoFastPref: 'decide', motoModel: '', profileId: 'default', wifiLayer: false, radioVolume: 0.8,
};
const S = (() => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('tinoco.settings') || '{}') }; }
  catch { return { ...DEFAULTS }; }
})();
function saveSettings() { try { localStorage.setItem('tinoco.settings', JSON.stringify(S)); } catch { /* modo privado */ } }

// ============================================================ Geometría
const R = 6371008.8;
const rad = (d) => d * Math.PI / 180;
function dist(a, b) {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
function bearing(a, b) {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}
/** Distancia (m) de p al segmento a–b, proyección plana local (exacta a escala urbana). */
function distToSeg(p, a, b) {
  const k = Math.cos(rad(p.lat)) * 111320, m = 111320;
  const ax = (a.lng - p.lng) * k, ay = (a.lat - p.lat) * m, bx = (b.lng - p.lng) * k, by = (b.lat - p.lat) * m;
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
const ll = (c) => ({ lng: c[0], lat: c[1] });
const angDiff = (a, b) => { const d = Math.abs(((a - b) % 360 + 360) % 360); return d > 180 ? 360 - d : d; };

function fmtDist(m) {
  if (m >= 1000) return `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km`;
  if (m >= 100) return `${Math.round(m / 50) * 50} m`;
  return `${Math.max(10, Math.round(m / 10) * 10)} m`;
}
function fmtDistSpoken(m) {
  if (m >= 1000) return `${(m / 1000).toFixed(1).replace('.0', '')} kilómetros`;
  return `${Math.max(50, Math.round(m / 50) * 50)} metros`;
}
function fmtMin(s) {
  const min = Math.max(1, Math.round(s / 60));
  return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
}
const fmtClock = (d) => d.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', hour12: false });

// ============================================================ Luz por hora (reloj solar de la CDMX)
function solarPhase(now = new Date()) {
  const start = new Date(now.getFullYear(), 0, 0);
  const n = Math.floor((now - start) / 86400000);
  const b = rad(360 / 365 * (n - 81));
  const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b);
  const decl = rad(23.44) * Math.sin(b);
  const lat = rad(CDMX.lat);
  const cosH = (Math.sin(rad(-0.833)) - Math.sin(lat) * Math.sin(decl)) / (Math.cos(lat) * Math.cos(decl));
  const H = Math.acos(Math.max(-1, Math.min(1, cosH))) * 180 / Math.PI;
  const noon = 720 - 4 * (CDMX.lng - (-6 * 15)) - eot; // UTC-6 todo el año
  const rise = noon - 4 * H, set = noon + 4 * H;
  const utcMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const m = (utcMin - 360 + 1440) % 1440; // hora local CDMX
  if (m < rise - 30) return 'night';
  if (m < rise + 40) return 'dawn';
  if (m < set - 40) return 'day';
  if (m < set + 30) return 'dusk';
  return 'night';
}
const lightPreset = () => (S.light === 'auto' ? solarPhase() : S.light);

// ============================================================ Mapa
const map = new mapboxgl.Map({
  container: 'map',
  style: 'mapbox://styles/mapbox/standard',
  center: [CDMX.lng, CDMX.lat],
  zoom: 12.6,
  pitch: S.view3d ? 55 : 0,
  bearing: -15,
  language: 'es',
  attributionControl: false,
  config: { basemap: { lightPreset: lightPreset(), show3dObjects: S.buildings } },
});
map.addControl(new mapboxgl.AttributionControl({ compact: true }), 'bottom-right');

const state = {
  pos: null,          // último fix {lng, lat, speed, heading, acc}
  dest: null,         // {name, address, lng, lat}
  routes: [],         // rutas procesadas
  sel: 0,
  nav: null,          // estado de navegación
  follow: true,
  radars: [],         // [{id, lng, lat, street}]
  gpsOk: false,
};

// ============================================================ Tu vehículo (personalizable)
// Vistas cenitales con volumen: sombreado de carrocería, cristales con reflejo, llantas, espejos,
// faros y calaveras LED. Todo en SVG (nítido a cualquier tamaño) y teñido con el color elegido.
const GLASS = '#0E1C24';
const vdefs = (id) => `<defs>
  <linearGradient id="vb${id}" x1="0" x2="1"><stop offset="0" stop-color="#000" stop-opacity=".45"/><stop offset=".16" stop-color="#000" stop-opacity=".05"/>
    <stop offset=".3" stop-color="#fff" stop-opacity=".28"/><stop offset=".5" stop-color="#fff" stop-opacity=".06"/><stop offset=".7" stop-color="#fff" stop-opacity=".28"/>
    <stop offset=".84" stop-color="#000" stop-opacity=".05"/><stop offset="1" stop-color="#000" stop-opacity=".45"/></linearGradient>
  <linearGradient id="vg${id}" x1="0" y1="0" x2=".35" y2="1"><stop offset="0" stop-color="#7CC3DE"/><stop offset=".35" stop-color="#1B3542"/><stop offset="1" stop-color="#060D11"/></linearGradient>
  <linearGradient id="vr${id}" x1="0" y1="1" x2=".35" y2="0"><stop offset="0" stop-color="#4E8BA3"/><stop offset=".4" stop-color="#13252E"/><stop offset="1" stop-color="#060D11"/></linearGradient>
  <radialGradient id="vs${id}"><stop offset=".55" stop-color="#000" stop-opacity=".55"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
</defs>`;
const wheel = (x, y, w = 5, h = 13) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="#0B0B0C"/><rect x="${x + 1}" y="${y + 2}" width="${w - 2}" height="${h - 4}" rx="1" fill="#2A2D31"/>`;
const mirrors = (y, l, r) => `<path d="M${l} ${y} L${l - 4.5} ${y - 1.5} Q${l - 5.5} ${y + 1.5} ${l - 4.5} ${y + 3} L${l} ${y + 3.5} Z" fill="#111"/><path d="M${r} ${y} L${r + 4.5} ${y - 1.5} Q${r + 5.5} ${y + 1.5} ${r + 4.5} ${y + 3} L${r} ${y + 3.5} Z" fill="#111"/>`;
/** Carrocería: forma + color + volumen + contorno. */
const body = (id, c, d) => `<path d="${d}" fill="${c}"/><path d="${d}" fill="url(#vb${id})"/><path d="${d}" fill="none" stroke="#050505" stroke-width="1.6" stroke-linejoin="round"/>`;
const shadow = (id, cx, cy, rx, ry) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="url(#vs${id})"/>`;

const VEHICLES = {
  sedan: { label: 'Sedán', ratio: 2, svg: (c) => {
    const d = 'M22 3 C32 3 36.5 7 37.2 14 L38.2 70 C38.2 80 33.5 85 22 85 C10.5 85 5.8 80 5.8 70 L6.8 14 C7.5 7 12 3 22 3 Z';
    return `<svg viewBox="0 0 44 88">${vdefs('se')}${shadow('se', 22, 45, 22, 44)}
    ${wheel(3.2, 14)}${wheel(35.8, 14)}${wheel(3.2, 61)}${wheel(35.8, 61)}${mirrors(28, 7.2, 36.8)}${body('se', c, d)}
    <path d="M14.5 24 Q13.5 13 16 6.5 M29.5 24 Q30.5 13 28 6.5" stroke="#000" stroke-opacity=".18" stroke-width="1" fill="none"/>
    <path d="M9.6 27.5 Q22 20.5 34.4 27.5 L32.4 38.5 Q22 36 11.6 38.5 Z" fill="url(#vgse)"/>
    <path d="M12.5 26 Q18 23.4 22 23.2 L19 30 Q15 30.6 12.2 32 Z" fill="#fff" opacity=".22"/>
    <path d="M8.7 30 L11.2 39 L11.2 58 L9.5 65.5 Z M35.3 30 L32.8 39 L32.8 58 L34.5 65.5 Z" fill="${GLASS}"/>
    <rect x="11.6" y="38.6" width="20.8" height="19.6" rx="4" fill="${c}"/><rect x="11.6" y="38.6" width="20.8" height="19.6" rx="4" fill="#fff" opacity=".07"/>
    <path d="M11.4 58.4 Q22 61 32.6 58.4 L34 66.5 Q22 70.5 10 66.5 Z" fill="url(#vrse)"/>
    <path d="M8.2 8.6 Q11 5.3 15.6 4.8 L15.4 7.8 Q11.4 8.4 8.8 10.6 Z M35.8 8.6 Q33 5.3 28.4 4.8 L28.6 7.8 Q32.6 8.4 35.2 10.6 Z" fill="#EAF6FF"/>
    <path d="M8.5 80.2 Q22 84 35.5 80.2" stroke="#FF2B2B" stroke-width="2.2" stroke-linecap="round" fill="none"/></svg>`;
  } },
  suv: { label: 'SUV', ratio: 2, svg: (c) => {
    const d = 'M22 3 C32.5 3 37.5 5 38 11 L38.8 76 C38.8 82.5 35 85 22 85 C9 85 5.2 82.5 5.2 76 L6 11 C6.5 5 11.5 3 22 3 Z';
    return `<svg viewBox="0 0 44 88">${vdefs('su')}${shadow('su', 22, 45, 22, 44)}
    ${wheel(2.6, 13, 5.5, 14)}${wheel(35.9, 13, 5.5, 14)}${wheel(2.6, 62, 5.5, 14)}${wheel(35.9, 62, 5.5, 14)}${mirrors(24, 6.4, 37.6)}${body('su', c, d)}
    <path d="M9 23 Q22 17 35 23 L33.6 32.5 Q22 30 10.4 32.5 Z" fill="url(#vgsu)"/>
    <path d="M11.5 22 Q17 19.6 21.5 19.4 L18.6 26 Q14.6 26.6 11.2 28 Z" fill="#fff" opacity=".22"/>
    <path d="M7.8 26 L10.2 33 L10.2 70 L8 74 Z M36.2 26 L33.8 33 L33.8 70 L36 74 Z" fill="${GLASS}"/>
    <rect x="10.4" y="32.8" width="23.2" height="37" rx="3" fill="${c}"/><rect x="10.4" y="32.8" width="23.2" height="37" rx="3" fill="#fff" opacity=".07"/>
    <rect x="12" y="35" width="1.8" height="32" rx=".9" fill="#1A1A1A"/><rect x="30.2" y="35" width="1.8" height="32" rx=".9" fill="#1A1A1A"/>
    <path d="M10.4 70.2 L33.6 70.2 L34.4 77.5 Q22 79.5 9.6 77.5 Z" fill="url(#vrsu)"/>
    <rect x="7.6" y="5.2" width="8.5" height="3.2" rx="1.4" fill="#EAF6FF"/><rect x="27.9" y="5.2" width="8.5" height="3.2" rx="1.4" fill="#EAF6FF"/>
    <path d="M7.5 81.5 L36.5 81.5" stroke="#FF2B2B" stroke-width="2.2" stroke-linecap="round"/></svg>`;
  } },
  pickup: { label: 'Pickup', ratio: 2.1, svg: (c) => {
    const d = 'M22 3 C32.5 3 37.6 5 38 11 L38.6 84 C38.6 86.5 37 88 34.5 88 L9.5 88 C7 88 5.4 86.5 5.4 84 L6 11 C6.4 5 11.5 3 22 3 Z';
    return `<svg viewBox="0 0 44 92">${vdefs('pk')}${shadow('pk', 22, 47, 22, 46)}
    ${wheel(2.6, 13, 5.5, 14)}${wheel(35.9, 13, 5.5, 14)}${wheel(2.6, 66, 5.5, 14)}${wheel(35.9, 66, 5.5, 14)}${mirrors(24, 6.4, 37.6)}${body('pk', c, d)}
    <path d="M9 22 Q22 16 35 22 L33.6 31 Q22 28.6 10.4 31 Z" fill="url(#vgpk)"/>
    <path d="M11.5 21 Q17 18.6 21.5 18.4 L18.6 25 Q14.6 25.6 11.2 27 Z" fill="#fff" opacity=".22"/>
    <rect x="10.4" y="31.2" width="23.2" height="12" rx="2.5" fill="${c}"/><rect x="10.4" y="31.2" width="23.2" height="12" rx="2.5" fill="#fff" opacity=".07"/>
    <path d="M10.4 43.4 L33.6 43.4 L33.8 47 L10.2 47 Z" fill="url(#vrpk)"/>
    <rect x="8.6" y="49.5" width="26.8" height="35.5" rx="2" fill="#141518" stroke="#050505" stroke-width="1"/>
    <path d="M9 56 H35 M9 63 H35 M9 70 H35 M9 77 H35" stroke="#2C2F34" stroke-width="1.2"/>
    <rect x="7.6" y="5.2" width="8.5" height="3.2" rx="1.4" fill="#EAF6FF"/><rect x="27.9" y="5.2" width="8.5" height="3.2" rx="1.4" fill="#EAF6FF"/>
    <rect x="6.4" y="84.6" width="4" height="2.4" rx="1" fill="#FF2B2B"/><rect x="33.6" y="84.6" width="4" height="2.4" rx="1" fill="#FF2B2B"/></svg>`;
  } },
  sport: { label: 'Deportivo', ratio: 2, svg: (c) => {
    const d = 'M22 2 C30 2 35 8 37 20 L39.5 44 L39 72 C38.5 81 33 85 22 85 C11 85 5.5 81 5 72 L4.5 44 L7 20 C9 8 14 2 22 2 Z';
    return `<svg viewBox="0 0 44 88">${vdefs('sp')}${shadow('sp', 22, 45, 23, 44)}
    ${wheel(1.6, 16, 6, 13)}${wheel(36.4, 16, 6, 13)}${wheel(1.4, 60, 6.4, 14)}${wheel(36.2, 60, 6.4, 14)}${mirrors(36, 6, 38)}${body('sp', c, d)}
    <path d="M18.6 3 L18.6 84 M25.4 3 L25.4 84" stroke="#000" stroke-opacity=".28" stroke-width="2.4"/>
    <path d="M12 7 Q22 4 32 7" stroke="#000" stroke-opacity=".35" stroke-width="1.2" fill="none"/>
    <path d="M10.4 35 Q22 27.5 33.6 35 L31.6 46 Q22 43.5 12.4 46 Z" fill="url(#vgsp)"/>
    <path d="M13 33.4 Q18 31 22 30.8 L19.4 37 Q15.6 37.6 12.8 39 Z" fill="#fff" opacity=".22"/>
    <rect x="12.4" y="46" width="19.2" height="10" rx="3" fill="${c}"/>
    <path d="M12.4 56.2 Q22 58.4 31.6 56.2 L32.4 62 Q22 65 11.6 62 Z" fill="url(#vrsp)"/>
    <path d="M10 66 L14 66 M30 66 L34 66 M10 69 L14 69 M30 69 L34 69" stroke="#000" stroke-opacity=".4" stroke-width="1.2"/>
    <rect x="4" y="76.5" width="36" height="4.6" rx="2" fill="#0E0F11" stroke="#050505" stroke-width="1"/>
    <path d="M8.6 11 L15.6 7.4 L16 10.4 L9.6 13.6 Z M35.4 11 L28.4 7.4 L28 10.4 L34.4 13.6 Z" fill="#EAF6FF"/>
    <path d="M9 83 Q22 86 35 83" stroke="#FF2B2B" stroke-width="2" stroke-linecap="round" fill="none"/></svg>`;
  } },
  moto: { label: 'Moto', ratio: 2, svg: (c) => `<svg viewBox="0 0 44 88">${vdefs('mo')}${shadow('mo', 22, 45, 14, 43)}
    <rect x="18" y="2" width="8" height="21" rx="4" fill="#0B0B0C"/><rect x="19.6" y="4" width="4.8" height="17" rx="2.4" fill="#2A2D31"/>
    <rect x="18" y="64" width="8" height="22" rx="4" fill="#0B0B0C"/><rect x="19.6" y="66" width="4.8" height="18" rx="2.4" fill="#2A2D31"/>
    <path d="M17 13 Q22 10 27 13 L26 22 L18 22 Z" fill="${c}" stroke="#050505" stroke-width="1.2"/>
    <circle cx="22" cy="12.4" r="1.9" fill="#EAF6FF"/>
    <path d="M6 25 Q22 21 38 25" stroke="#141414" stroke-width="2.6" stroke-linecap="round" fill="none"/>
    <rect x="3" y="21.5" width="5" height="3.4" rx="1.6" fill="#111"/><rect x="36" y="21.5" width="5" height="3.4" rx="1.6" fill="#111"/>
    <path d="M15 26 Q22 23 29 26 L28 46 Q22 49 16 46 Z" fill="${c}"/><path d="M15 26 Q22 23 29 26 L28 46 Q22 49 16 46 Z" fill="url(#vbmo)"/>
    <path d="M15 26 Q22 23 29 26 L28 46 Q22 49 16 46 Z" fill="none" stroke="#050505" stroke-width="1.4"/>
    <path d="M10.5 38 Q22 32 33.5 38 L32 52 Q22 56 12 52 Z" fill="#17191C" stroke="#050505" stroke-width="1.2"/>
    <circle cx="22" cy="39" r="7.6" fill="#1E2023" stroke="#050505" stroke-width="1.4"/>
    <circle cx="22" cy="39" r="7.6" fill="url(#vbmo)"/>
    <path d="M16.4 36 Q22 31.8 27.6 36 L26.6 38.4 Q22 35.6 17.4 38.4 Z" fill="url(#vgmo)"/>
    <path d="M17.5 53 L26.5 53 L26 66 Q22 68 18 66 Z" fill="#141518" stroke="#050505" stroke-width="1"/>
    <path d="M18 61 Q22 63 26 61 L26 66 Q22 68 18 66 Z" fill="${c}"/>
    <rect x="19.4" y="68" width="5.2" height="2" rx="1" fill="#FF2B2B"/></svg>` },
  arrow: { label: 'Flecha', ratio: 1, svg: (c) => `<svg viewBox="0 0 48 48">${vdefs('ar')}
    <ellipse cx="24" cy="27" rx="18" ry="18" fill="url(#vsar)"/>
    <path d="M24 3 L42 43 L24 34 L6 43 Z" fill="${c}" stroke="#050505" stroke-width="2.6" stroke-linejoin="round"/>
    <path d="M24 3 L24 34 L6 43 Z" fill="#fff" opacity=".22"/>
    <path d="M24 3 L42 43 L24 34 Z" fill="#000" opacity=".18"/></svg>` },
};

const VEHICLE_COLORS = ['accent', '#F5F7FA', '#22262B', '#C9CED6', '#E10600', '#1565FF', '#FFC400', '#00C853'];
const vehicleColor = () => (S.vehicleColor === 'accent' ? S.accent : S.vehicleColor);

const puckEl = document.createElement('div');
puckEl.className = 'vehicle';
function renderVehicle() {
  const v = VEHICLES[S.vehicle] || VEHICLES.sedan;
  const w = S.vehicleSize;
  puckEl.style.width = `${w}px`;
  puckEl.style.height = `${Math.round(w * v.ratio)}px`;
  puckEl.style.setProperty('--vglow', vehicleColor());
  puckEl.innerHTML = v.svg(vehicleColor());
}
renderVehicle();
const puck = new mapboxgl.Marker({ element: puckEl, rotationAlignment: 'map', pitchAlignment: 'map' });
const destEl = document.createElement('div');
destEl.className = 'dest-pin';
const destMarker = new mapboxgl.Marker({ element: destEl, anchor: 'bottom' });

function routeColorExpr() {
  return ['match', ['get', 'c'], 'moderate', '#FFB300', 'heavy', '#FF6D00', 'severe', '#FF1744', S.accent];
}

map.on('style.load', () => {
  // Tráfico en vivo de Mapbox: sólo lo moderado/pesado, para no saturar.
  map.addSource('traffic', { type: 'vector', url: 'mapbox://mapbox.mapbox-traffic-v1' });
  map.addLayer({
    id: 'traffic', type: 'line', source: 'traffic', 'source-layer': 'traffic', slot: 'middle',
    filter: ['in', ['get', 'congestion'], ['literal', ['moderate', 'heavy', 'severe']]],
    layout: { 'line-cap': 'round', 'line-join': 'round', visibility: S.traffic ? 'visible' : 'none' },
    paint: {
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.2, 16, 4.5],
      'line-color': ['match', ['get', 'congestion'], 'moderate', '#FFB300', 'heavy', '#FF6D00', 'severe', '#FF1744', '#888'],
      'line-opacity': 0.8, 'line-emissive-strength': 1,
    },
  });

  // Rutas alternativas (gris) y ruta elegida (acento + tráfico por tramo).
  map.addSource('routes', { type: 'geojson', data: EMPTY });
  map.addSource('route-sel', { type: 'geojson', data: EMPTY });
  const w = (a, b) => ['interpolate', ['linear'], ['zoom'], 10, a, 17, b];
  map.addLayer({ id: 'routes-alt-casing', type: 'line', source: 'routes', slot: 'middle',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#0A0A0A', 'line-width': w(6, 15), 'line-emissive-strength': 1 } });
  map.addLayer({ id: 'routes-alt', type: 'line', source: 'routes', slot: 'middle',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#8A96A3', 'line-width': w(3.5, 10), 'line-emissive-strength': 1 } });
  map.addLayer({ id: 'route-glow', type: 'line', source: 'route-sel', slot: 'middle',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': S.accent, 'line-width': w(14, 34), 'line-blur': 10, 'line-opacity': 0.45, 'line-emissive-strength': 1 } });
  map.addLayer({ id: 'route-sel-casing', type: 'line', source: 'route-sel', slot: 'middle',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#04161A', 'line-width': w(8, 19), 'line-emissive-strength': 1 } });
  map.addLayer({ id: 'route-sel', type: 'line', source: 'route-sel', slot: 'middle',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': routeColorExpr(), 'line-width': w(5, 13), 'line-emissive-strength': 1 } });

  // Línea animada que "dibuja" la ruta al elegirla.
  map.addSource('route-anim', { type: 'geojson', data: EMPTY, lineMetrics: true });
  map.addLayer({ id: 'route-anim', type: 'line', source: 'route-anim', slot: 'middle',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#FFFFFF', 'line-width': w(4, 9), 'line-blur': 1, 'line-opacity': 0, 'line-emissive-strength': 1, 'line-trim-offset': [0, 1] } });

  // Incidentes de la ruta elegida (accidente, cierre, obra).
  map.addSource('incidents', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'incidents', type: 'circle', source: 'incidents', slot: 'top',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 5, 16, 10],
      'circle-color': ['match', ['get', 't'], 'road_closure', '#FF1744', 'accident', '#FF3D00', 'construction', '#FFB300', '#FF6D00'],
      'circle-stroke-color': '#fff', 'circle-stroke-width': 2, 'circle-emissive-strength': 1,
    } });

  // Radares oficiales (fotocívicas).
  map.addSource('radars', { type: 'geojson', data: radarFC() });
  map.addLayer({ id: 'radars', type: 'circle', source: 'radars', slot: 'top', minzoom: 11,
    layout: { visibility: S.radars ? 'visible' : 'none' },
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 3, 16, 8],
      'circle-color': '#FFB300', 'circle-stroke-color': '#0A0A0A', 'circle-stroke-width': 2,
      'circle-emissive-strength': 1,
    } });

  map.on('click', 'routes-alt', (e) => {
    const idx = e.features?.[0]?.properties?.idx;
    if (idx != null && !state.nav) selectRoute(Number(idx));
  });
  map.on('mouseenter', 'routes-alt', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'routes-alt', () => { map.getCanvas().style.cursor = ''; });
  if (state.routes.length) drawRoutes();
});

map.on('dragstart', () => { if (state.nav) setFollow(false); });
setInterval(() => { if (S.light === 'auto') setLight(); }, 60000);

function setLight() { try { map.setConfigProperty('basemap', 'lightPreset', lightPreset()); } catch { /* estilo cargando */ } }
function radarFC() {
  return { type: 'FeatureCollection', features: state.radars.map((r) => ({
    type: 'Feature', properties: { street: r.street }, geometry: { type: 'Point', coordinates: [r.lng, r.lat] } })) };
}

fetch('data/fotocivicas_cdmx.json').then((r) => r.json()).then((list) => {
  state.radars = list.map((r) => ({ id: r.id, lng: r.lng, lat: r.lat, street: r.street }));
  map.getSource('radars')?.setData(radarFC());
}).catch(() => {});

// ============================================================ GPS
function centerLL() { const c = map.getCenter(); return { lng: c.lng, lat: c.lat }; }
/** Origen de rutas/búsqueda: GPS; si no hay, la última ubicación conocida; si no, el Zócalo. */
function origin() { return state.pos || { ...(S.lastPos || CDMX), approx: true }; }

let lastRealFix = null;
function onPosition(p) {
  const c = p.coords;
  const fix = { lng: c.longitude, lat: c.latitude, acc: c.accuracy,
    speed: c.speed != null && !Number.isNaN(c.speed) ? c.speed * 3.6 : null,
    heading: c.heading != null && !Number.isNaN(c.heading) ? c.heading : null };
  // Sin rumbo del GPS: lo calculamos con el desplazamiento.
  if (fix.heading == null && lastRealFix && dist(lastRealFix, fix) > 6) fix.heading = bearing(lastRealFix, fix);
  if (fix.speed == null && lastRealFix) {
    const dt = (Date.now() - lastRealFix.t) / 1000;
    fix.speed = dt > 0 ? (dist(lastRealFix, fix) / dt) * 3.6 : 0;
  }
  fix.t = Date.now();
  lastRealFix = fix;
  if (state.nav?.sim) return; // en demostración manda la simulación
  handleFix(fix);
}

function handleFix(fix) {
  const first = !state.pos;
  state.pos = { ...fix, heading: fix.heading ?? state.pos?.heading ?? null };
  state.gpsOk = true;
  if (!fix.sim && (!S.lastPos || dist(S.lastPos, fix) > 200)) { S.lastPos = { lng: fix.lng, lat: fix.lat }; saveSettings(); }
  animateTo(state.pos);
  if (state.nav && state.follow && document.body.dataset.view !== 'home' && performance.now() - (anim.lastFrame || 0) > 400) {
    anim.zoom = anim.zoomTarget;
    followCam(fix, state.pos.heading ?? map.getBearing());
  }
  if (!puck._map) puck.setLngLat([fix.lng, fix.lat]).addTo(map);
  if (first && !state.nav && !state.dest) {
    map.flyTo({ center: [fix.lng, fix.lat], zoom: 15.5, pitch: S.view3d ? 58 : 0, duration: 1800 });
  }
  if (state.nav) navUpdate(state.pos);
}

// ============================================================ Movimiento fluido (60 fps)
// El GPS da 1 lectura por segundo: sin interpolar, el auto "brinca". Aquí se desliza entre lecturas
// y la cámara lo sigue cuadro por cuadro, como en un videojuego.
const anim = { from: null, to: null, cur: null, rotFrom: 0, rotTo: 0, rot: 0, t0: 0, dur: 1, last: 0, zoom: 16.6, zoomTarget: 16.6 };
const lerp = (a, b, t) => a + (b - a) * t;
function lerpAngle(a, b, t) { const d = ((b - a + 540) % 360) - 180; return (a + d * t + 360) % 360; }
function animateTo(fix) {
  const now = performance.now();
  anim.from = anim.cur || { lng: fix.lng, lat: fix.lat };
  anim.to = { lng: fix.lng, lat: fix.lat };
  anim.rotFrom = anim.rot;
  anim.rotTo = fix.heading ?? anim.rot;
  anim.t0 = now;
  // Duración = intervalo real entre lecturas → velocidad constante, sin pausas.
  anim.dur = anim.last ? Math.min(1600, Math.max(250, now - anim.last)) : 1;
  anim.last = now;
}
function frame(now) {
  const dt = Math.min(100, now - (anim.lastFrame || now));
  anim.lastFrame = now;
  if (anim.to) {
    const raw = (now - anim.t0) / anim.dur;
    const t = Math.min(1, raw);
    anim.cur = { lng: lerp(anim.from.lng, anim.to.lng, t), lat: lerp(anim.from.lat, anim.to.lat, t) };
    // Si el GPS se tarda, seguimos avanzando con la velocidad y rumbo actuales (hasta 1.5 s).
    const v = (state.pos?.speed ?? 0) / 3.6;
    if (raw > 1 && state.nav && v > 2) {
      const extra = Math.min(1.5, (now - anim.t0 - anim.dur) / 1000) * v;
      const h = rad(anim.rotTo);
      anim.cur = {
        lng: anim.to.lng + (extra * Math.sin(h)) / (111320 * Math.cos(rad(anim.to.lat))),
        lat: anim.to.lat + (extra * Math.cos(h)) / 111320,
      };
    }
    anim.rot = lerpAngle(anim.rotFrom, anim.rotTo, Math.min(1, t * 1.4));
    puck.setLngLat([anim.cur.lng, anim.cur.lat]).setRotation(anim.rot);
    if (state.nav && state.follow && document.body.dataset.view !== 'home') {
      anim.zoom = lerp(anim.zoom, anim.zoomTarget, Math.min(1, dt / 700));
      followCam(anim.cur, anim.rot);
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/** Aviso grande animado estilo videojuego ("RUTA FIJADA", "¡LLEGASTE!"). */
function splash(title, sub = '') {
  const el = $('splash');
  el.innerHTML = '';
  const t = document.createElement('div'); t.className = 'splash-title'; t.textContent = title;
  const s2 = document.createElement('div'); s2.className = 'splash-sub'; s2.textContent = sub;
  el.append(t, s2);
  el.classList.remove('hidden', 'go');
  void el.offsetWidth; // reinicia la animación
  el.classList.add('go');
  clearTimeout(splash.timer);
  splash.timer = setTimeout(() => el.classList.add('hidden'), 2600);
}

if ('geolocation' in navigator) {
  navigator.geolocation.watchPosition(onPosition, (err) => {
    if (!state.gpsOk) toast(err.code === 1
      ? 'Sin permiso de ubicación: activa el GPS para que Tinoco te siga.'
      : 'Buscando señal GPS…', 5000);
  }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
}

// ============================================================ Voz
/* Voz: se elige automáticamente la MEJOR voz en español que tenga el dispositivo
   (neuronal / "Natural" / Google en línea antes que las robóticas), o la que elijas en Mi Tinoco.
   - Android + Chrome: voces de Google (instala "Voz de alta calidad" en Ajustes → Texto a voz).
   - Microsoft Edge: voces neuronales "Dalia/Jorge Online (Natural) – Español (México)", las mejores. */
let voiceEs = null;
let esVoices = [];
function voiceScore(v) {
  let sc;
  if (/es[-_]MX/i.test(v.lang)) sc = 30;
  else if (/es[-_](US|419)/i.test(v.lang)) sc = 22;
  else if (/^es/i.test(v.lang)) sc = 12;
  else return -1;
  if (/natural|neural|online|wavenet|enhanced|premium|studio/i.test(v.name)) sc += 45;
  if (/google/i.test(v.name)) sc += 25;
  if (/dalia|jorge|paulina|monica|mónica/i.test(v.name)) sc += 10;
  if (!v.localService) sc += 6;
  if (/compact|espeak|robot/i.test(v.name)) sc -= 40;
  return sc;
}
function pickVoice() {
  esVoices = speechSynthesis.getVoices().filter((v) => voiceScore(v) >= 0).sort((a, b) => voiceScore(b) - voiceScore(a));
  voiceEs = esVoices.find((v) => v.name === S.voiceName) || esVoices[0] || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }

/** Mapbox da instrucciones de "usted"; las pasamos a un tono de cuate en tú. */
const TU_RULES = [
  ['Gire', 'Gira'], ['Manténgase', 'Mantente'], ['Continúe', 'Sigue'], ['Siga', 'Sigue'], ['Tome', 'Toma'],
  ['Incorpórese', 'Incorpórate'], ['Salga', 'Sal'], ['Diríjase', 'Ve'], ['Conduzca', 'Maneja'], ['Haga', 'Haz'],
  ['Cambie', 'Cambia'], ['Entre', 'Entra'], ['Avance', 'Avanza'], ['Dé vuelta', 'Da vuelta'], ['Use', 'Usa'],
  ['Ha llegado a su destino', 'Llegaste a tu destino'], ['Su destino', 'Tu destino'], ['Ha llegado', 'Llegaste'],
];
function tuteo(text) {
  let out = text || '';
  TU_RULES.forEach(([a, b]) => {
    out = out.replace(new RegExp(`\\b${a}\\b`, 'g'), b)
      .replace(new RegExp(`\\b${a.charAt(0).toLowerCase() + a.slice(1)}\\b`, 'g'), b.charAt(0).toLowerCase() + b.slice(1));
  });
  return out.replace(/\bsu destino\b/g, 'tu destino').replace(/\bestá a la\b/g, 'está a tu');
}
/** Texto más natural para el oído: abreviaturas fuera, sin paréntesis. */
function speakable(text) {
  return tuteo(text)
    .replace(/\bAv\.\s?/g, 'Avenida ').replace(/\bCalz\.\s?/g, 'Calzada ').replace(/\bBlvd\.\s?/g, 'Bulevar ')
    .replace(/\bPerif\.\s?/g, 'Periférico ').replace(/\bProl\.\s?/g, 'Prolongación ').replace(/\bCto\.\s?/g, 'Circuito ')
    .replace(/\s*\([^)]*\)/g, '').replace(/\s{2,}/g, ' ').trim();
}

// Sonidos cortos tipo tablero antes de cada aviso (Web Audio, sin archivos).
let audioCtx = null;
function chime(kind = 'nav') {
  if (!S.chimes) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const notes = kind === 'radar' ? [[740, 0], [740, 0.16]] : kind === 'ok' ? [[660, 0], [990, 0.1]] : [[880, 0], [1320, 0.11]];
    notes.forEach(([f, t]) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const t0 = audioCtx.currentTime + t;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.22, t0 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0); o.stop(t0 + 0.18);
    });
  } catch { /* sin audio */ }
}

let navMuted = false;
function say(text, urgent = false, kind = null) {
  if (!S.voice || navMuted || !('speechSynthesis' in window)) return;
  if (urgent) speechSynthesis.cancel();
  if (kind) chime(kind);
  const u = new SpeechSynthesisUtterance(speakable(text));
  u.lang = voiceEs?.lang || 'es-MX';
  if (voiceEs) u.voice = voiceEs;
  u.rate = S.voiceRate;
  u.pitch = S.voicePitch;
  u.volume = 1;
  u.onstart = () => window.duckAudio?.(true);
  u.onend = u.onerror = () => window.duckAudio?.(false);
  // Pequeña pausa tras el chime para que no se encimen.
  if (kind) setTimeout(() => speechSynthesis.speak(u), 260); else speechSynthesis.speak(u);
}
function greeting() {
  const h = Number(new Date().toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/Mexico_City' }));
  const g = h >= 5 && h < 12 ? 'Buenos días' : h < 19 && h >= 12 ? 'Buenas tardes' : 'Buenas noches';
  return S.name ? `${g}, ${S.name}.` : `${g}.`;
}

// ============================================================ Búsqueda (Mapbox Search Box API)
const input = $('searchInput');
const resultsEl = $('results');
let sessionToken = uuid();
let searchCtrl = null;
let searchTimer = null;
let lastSuggestions = [];

function uuid() {
  return (crypto.randomUUID && crypto.randomUUID()) ||
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
}

input.addEventListener('focus', () => { $('btnBackSearch').classList.remove('hidden'); renderQuick(true); });
input.addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = input.value.trim();
  if (q.length < 2) { renderQuick(true); return; }
  searchTimer = setTimeout(() => suggest(q), 220);
});
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && lastSuggestions.length) { e.preventDefault(); chooseSuggestion(lastSuggestions[0]); }
});
$('btnBackSearch').addEventListener('click', closeSearch);

function closeSearch() {
  input.blur();
  renderQuick(false);
  resultsEl.classList.add('hidden');
  $('btnBackSearch').classList.add('hidden');
}

async function suggest(q) {
  // Coordenadas pegadas: "19.4326, -99.1332"
  const m = q.match(/^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/);
  if (m) { renderResults([{ coords: { lat: +m[1], lng: +m[2] }, name: 'Coordenadas', full_address: q, feature_type: 'coord' }]); return; }

  searchCtrl?.abort();
  searchCtrl = new AbortController();
  const near = origin();
  const base = {
    q, access_token: TOKEN, session_token: sessionToken, language: 'es', country: 'mx', limit: '8',
    proximity: `${near.lng},${near.lat}`,
    origin: `${near.lng},${near.lat}`,
    types: 'poi,address,street,neighborhood,locality,place,postcode',
  };
  const get = async (extra) => {
    const res = await fetch(`https://api.mapbox.com/search/searchbox/v1/suggest?${new URLSearchParams({ ...base, ...extra })}`, { signal: searchCtrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()).suggestions || [];
  };
  try {
    // 1) Primero la Zona Metropolitana del Valle de México; 2) si hay pocos, todo México.
    let list = await get({ bbox: METRO_BBOX.join(',') });
    if (list.length < 3) {
      const more = await get({});
      const ids = new Set(list.map((s) => s.mapbox_id));
      list = list.concat(more.filter((s) => !ids.has(s.mapbox_id)));
    }
    // Se respeta el orden de relevancia de Mapbox (lo de la ZMVM ya va primero).
    renderResults(list.slice(0, 8));
  } catch (e) {
    if (e.name === 'AbortError') return;
    resultsEl.classList.remove('hidden');
    resultsEl.innerHTML = `<li class="empty">${navigator.onLine ? 'No se pudo buscar. Intenta de nuevo.' : 'Sin internet: usa Casa, Trabajo o tus recientes.'}</li>`;
  }
}

const TYPE_ICON = { poi: 'map-pin', address: 'house', street: 'route', neighborhood: 'map', locality: 'building-2', place: 'building-2', postcode: 'hash', coord: 'crosshair', home: 'house', work: 'briefcase', recent: 'history' };
/** Pone un icono Lucide en un elemento (sólo si cambió, para no redibujar cada segundo). */
function setIcon(el, name) { if (!el || el.dataset.icon === name) return; el.dataset.icon = name; el.innerHTML = `<i data-lucide="${name}"></i>`; }

function renderResults(list) {
  lastSuggestions = list;
  resultsEl.classList.remove('hidden');
  if (!list.length) { resultsEl.innerHTML = '<li class="empty">Sin resultados. Prueba con calle y número, colonia o el nombre del lugar.</li>'; return; }
  resultsEl.innerHTML = '';
  list.forEach((s) => {
    const li = document.createElement('li');
    const sub = s.full_address || s.place_formatted || s.address || '';
    const d = s.distance != null ? ` · ${fmtDist(s.distance)}` : '';
    li.innerHTML = `<div class="ico"><i data-lucide="${TYPE_ICON[s.feature_type] || 'map-pin'}"></i></div><div><div class="t"></div><div class="s"></div></div>`;
    li.querySelector('.t').textContent = s.name;
    li.querySelector('.s').textContent = sub + d;
    li.addEventListener('click', () => chooseSuggestion(s));
    resultsEl.appendChild(li);
  });
}

const CATEGORIES = [
  ['gas_station', 'Gasolina', 'fuel'], ['parking_lot', 'Estacionamiento', 'square-parking'], ['atm', 'Cajero', 'banknote'],
  ['coffee', 'Café', 'coffee'], ['restaurant', 'Comida', 'utensils'], ['pharmacy', 'Farmacia', 'pill'], ['hospital', 'Hospital', 'hospital'],
];

async function categorySearch(id, label) {
  const near = origin();
  input.value = label;
  resultsEl.classList.remove('hidden');
  resultsEl.innerHTML = '<li class="empty">Buscando cerca de ti…</li>';
  const params = new URLSearchParams({
    access_token: TOKEN, language: 'es', limit: '10', proximity: `${near.lng},${near.lat}`, origin: `${near.lng},${near.lat}`,
  });
  try {
    const res = await fetch(`https://api.mapbox.com/search/searchbox/v1/category/${id}?${params}`);
    const json = await res.json();
    const list = (json.features || []).map((f) => ({
      name: f.properties.name, feature_type: 'poi',
      full_address: f.properties.full_address || f.properties.place_formatted || '',
      coords: { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] },
      distance: f.properties.distance ?? dist(near, { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }),
    })).sort((a, b) => a.distance - b.distance);
    renderResults(list);
  } catch {
    resultsEl.innerHTML = '<li class="empty">No se pudo buscar. Revisa tu conexión.</li>';
  }
}

function renderQuick(showList) {
  const items = [];
  if (S.home) items.push({ ...S.home, feature_type: 'home', name: 'Casa' });
  if (S.work) items.push({ ...S.work, feature_type: 'work', name: 'Trabajo' });
  S.recents.slice(0, 6).forEach((r) => items.push({ ...r, name: noEmoji(r.name), feature_type: 'recent' }));

  const chips = $('quickChips');
  chips.innerHTML = '';
  items.slice(0, 5).forEach((it) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.innerHTML = `<i data-lucide="${TYPE_ICON[it.feature_type]}"></i> <span></span>`;
    b.lastChild.textContent = it.name;
    b.addEventListener('click', () => openPlace(it));
    chips.appendChild(b);
  });
  // Con el buscador abierto: lugares cercanos por categoría.
  if (showList) CATEGORIES.forEach(([id, label, icon]) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.innerHTML = `<i data-lucide="${icon}"></i> ${label}`;
    b.addEventListener('click', () => categorySearch(id, label));
    chips.appendChild(b);
  });
  if (showList) {
    lastSuggestions = [];
    if (items.length) {
      renderResults(items.map((it) => ({ ...it, full_address: it.address, coords: { lng: it.lng, lat: it.lat } })));
      lastSuggestions = [];
    } else {
      resultsEl.classList.add('hidden');
    }
  }
}

async function chooseSuggestion(s) {
  if (s.coords) { openPlace({ name: s.name, address: s.full_address || '', ...s.coords }); return; }
  try {
    const url = `https://api.mapbox.com/search/searchbox/v1/retrieve/${encodeURIComponent(s.mapbox_id)}?session_token=${sessionToken}&access_token=${TOKEN}&language=es`;
    const res = await fetch(url);
    const json = await res.json();
    sessionToken = uuid(); // una sesión = buscar + elegir
    const f = json.features?.[0];
    if (!f) throw new Error('sin resultado');
    const [lng, lat] = f.geometry.coordinates;
    openPlace({ name: f.properties.name || s.name, address: f.properties.full_address || f.properties.place_formatted || '', lng, lat });
  } catch {
    toast('No pude abrir ese lugar. Intenta otro resultado.');
  }
}

const noEmoji = (t) => String(t || '').replace(/\p{Extended_Pictographic}\uFE0F?/gu, '').replace(/\s{2,}/g, ' ').trim();
function openPlace(p) {
  p = { ...p, name: noEmoji(p.name), address: noEmoji(p.address) };
  closeSearch();
  input.value = p.name;
  state.dest = { name: p.name, address: p.address || '', lng: p.lng, lat: p.lat };
  destMarker.setLngLat([p.lng, p.lat]).addTo(map);
  $('placeName').textContent = p.name;
  $('placeAddr').textContent = p.address || '';
  showSheet('placeSheet');
  map.flyTo({ center: [p.lng, p.lat], zoom: 15.5, pitch: S.view3d ? 55 : 0, duration: 1400, padding: { bottom: 220 } });
  // Recientes (sin duplicados, máx. 8)
  S.recents = [{ name: p.name, address: p.address || '', lng: p.lng, lat: p.lat },
    ...S.recents.filter((r) => dist(r, p) > 30)].slice(0, 8);
  saveSettings();
  renderQuick(false);
}

function showSheet(id) {
  ['placeSheet', 'routesSheet'].forEach((s) => $(s).classList.toggle('hidden', s !== id));
}

$('btnSaveHome').addEventListener('click', () => saveFav('home'));
$('btnSaveWork').addEventListener('click', () => saveFav('work'));
function saveFav(kind) {
  if (!state.dest) return;
  S[kind] = { name: state.dest.name, address: state.dest.address, lng: state.dest.lng, lat: state.dest.lat };
  saveSettings();
  renderQuick(false);
  toast(kind === 'home' ? 'Guardado como Casa' : 'Guardado como Trabajo');
}

// Búsqueda por voz (reconocimiento en línea del navegador, es-MX).
$('btnVoice').addEventListener('click', () => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast('Tu navegador no tiene búsqueda por voz. Usa Chrome.'); return; }
  const rec = new SR();
  rec.lang = 'es-MX';
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  $('btnVoice').classList.add('on');
  rec.onresult = (e) => {
    let t = e.results[0][0].transcript.trim();
    t = t.replace(/^(oye\s+tinoco[,\s]*)?(ll[eé]vame|vamos|navega|ir)\s+(a|al|hacia|para)\s+/i, '').replace(/^(el|la|los|las)\s+/i, '');
    if (/^(mi\s+)?casa$/i.test(t) && S.home) { openPlace({ ...S.home }); return; }
    if (/^(el\s+)?(trabajo|oficina|chamba)$/i.test(t) && S.work) { openPlace({ ...S.work }); return; }
    input.value = t;
    input.focus();
    suggest(t);
  };
  rec.onend = () => $('btnVoice').classList.remove('on');
  rec.onerror = () => toast('No te escuché. Intenta de nuevo.');
  rec.start();
});

// ============================================================ Rutas alternativas
$('btnRoutes').addEventListener('click', () => requestRoutes());
$('chkTolls').addEventListener('change', (e) => { S.avoidTolls = e.target.checked; saveSettings(); requestRoutes(); });
$('btnCloseRoutes').addEventListener('click', () => { clearRoutes(); showSheet('placeSheet'); });

async function fetchRoutes(dest, from, extra = {}) {
  const p = new URLSearchParams({
    alternatives: 'true', geometries: 'geojson', overview: 'full', steps: 'true', language: 'es',
    annotations: 'congestion,duration,distance', voice_instructions: 'true', banner_instructions: 'true',
    voice_units: 'metric', access_token: TOKEN,
  });
  const excl = [S.avoidTolls ? 'toll' : null, extra.exclude || null].filter(Boolean);
  if (excl.length) p.set('exclude', [...new Set(excl)].join(','));
  if (from.heading != null && (from.speed ?? 0) > 8) p.set('bearings', `${Math.round(from.heading)},45;`);
  const key = `tinoco.route.${dest.lat.toFixed(4)},${dest.lng.toFixed(4)}${extra.exclude ? `.${extra.exclude}` : ''}`;
  const url = `https://api.mapbox.com/directions/v5/mapbox/driving-traffic/${from.lng},${from.lat};${dest.lng},${dest.lat}?${p}`;
  try {
    const res = await fetch(url);
    const json = await res.json();
    if (json.code !== 'Ok' || !json.routes?.length) throw new Error(json.message || 'Sin ruta');
    try { localStorage.setItem(key, JSON.stringify({ t: Date.now(), json })); } catch { /* lleno */ }
    return { json, cached: false };
  } catch (e) {
    // Sin conexión: la última ruta calculada a ese destino (caché local).
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    if (saved) return { json: saved.json, cached: true };
    throw e;
  }
}

const isMoto = () => S.vehicle === 'moto' || S.mode === 'moto';

function decodePolyline6(str) {
  let i = 0, lat = 0, lng = 0;
  const out = [];
  while (i < str.length) {
    for (const which of [0, 1]) {
      let b, shift = 0, result = 0;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = (result & 1) ? ~(result >> 1) : (result >> 1);
      if (which === 0) lat += d; else lng += d;
    }
    out.push([lng / 1e6, lat / 1e6]);
  }
  return out;
}

/**
 * Valhalla (OpenStreetMap, servidor público FOSSGIS): a diferencia de Mapbox, permite pedir la ruta de
 * MENOR DISTANCIA ("shortest") y tiene un perfil de MOTOCICLETA. No conoce el tráfico en vivo; por eso
 * después se le pone tráfico con Mapbox (withLiveTraffic).
 */
async function valhallaPath(dest, from, { shortest, alternates = 0, noHighways = false }) {
  const costing = isMoto() ? 'motorcycle' : 'auto';
  const opts = { shortest: !!shortest, use_tolls: S.avoidTolls ? 0 : 0.5 };
  if ((isMoto() && S.motoAvoidFast) || noHighways) opts.use_highways = 0; // evita carriles centrales de vías rápidas
  const body = {
    locations: [{ lat: from.lat, lon: from.lng }, { lat: dest.lat, lon: dest.lng }],
    costing, costing_options: { [costing]: opts }, language: 'es-ES', units: 'kilometers',
    ...(alternates ? { alternates } : {}),
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  try {
    const res = await fetch(`https://valhalla1.openstreetmap.de/route?json=${encodeURIComponent(JSON.stringify(body))}`, { signal: ctrl.signal });
    const j = await res.json();
    if (!j.trip) throw new Error(j.error || 'Valhalla sin ruta');
    const toPath = (trip) => ({ coords: decodePolyline6(trip.legs[0].shape), km: trip.summary.length, time: trip.summary.time, maneuvers: trip.legs[0].maneuvers });
    return [j.trip, ...(j.alternates || []).map((a) => a.trip)].filter(Boolean).map(toPath);
  } finally { clearTimeout(timer); }
}

/** Recorre el camino de Valhalla con Mapbox driving-traffic (puntos intermedios silenciosos con rumbo)
    → mismo camino, pero con tiempo de tráfico EN VIVO, congestión por tramo e instrucciones. */
async function withLiveTraffic(path, dest, from, label) {
  const c = path.coords;
  const cum = [0];
  for (let k = 1; k < c.length; k++) cum.push(cum[k - 1] + dist(ll(c[k - 1]), ll(c[k])));
  const total = cum.at(-1);
  const K = Math.min(10, Math.max(2, Math.round(total / 1500)));
  const via = [];
  for (let i = 1; i <= K; i++) {
    const target = total * i / (K + 1);
    via.push(Math.max(1, Math.min(c.length - 2, cum.findIndex((x) => x >= target))));
  }
  const pts = [[from.lng, from.lat], ...via.map((k) => c[k]), [dest.lng, dest.lat]];
  const bearings = pts.map((_, i) => (i === 0 || i === pts.length - 1) ? '' : `${Math.round(bearing(ll(c[via[i - 1]]), ll(c[via[i - 1] + 1])))},40`).join(';');
  const radiuses = pts.map((_, i) => (i === 0 || i === pts.length - 1) ? 'unlimited' : '25').join(';');
  const p = new URLSearchParams({
    geometries: 'geojson', overview: 'full', steps: 'true', language: 'es', annotations: 'congestion,duration,distance',
    banner_instructions: 'true', voice_instructions: 'true', voice_units: 'metric', waypoints: `0;${pts.length - 1}`,
    bearings, radiuses, access_token: TOKEN,
  });
  const excl = [S.avoidTolls ? 'toll' : null, isMoto() && S.motoAvoidFast ? 'motorway' : null].filter(Boolean);
  if (excl.length) p.set('exclude', excl.join(','));
  try {
    const res = await fetch(`https://api.mapbox.com/directions/v5/mapbox/driving-traffic/${pts.map((x) => x.join(',')).join(';')}?${p}`);
    const j = await res.json();
    const r = j.routes?.[0];
    if (j.code === 'Ok' && r) {
      // Mapbox siguió el mismo camino (≤ 3 % más largo): usamos su versión con tráfico por tramo.
      if (r.distance <= total * 1.03) { r.tinocoLabel = label; return r; }
      // Se desvió un poco: conservamos el trazo REALMENTE más corto de Valhalla y le aplicamos
      // la velocidad con tráfico que midió Mapbox en esa zona.
      const v = valhallaAsRoute(path, label);
      v.duration = r.duration * (total / r.distance);
      v.noTraffic = false;
      v.trafficEstimated = true;
      return v;
    }
  } catch { /* sin red: usamos Valhalla tal cual */ }
  return valhallaAsRoute(path, label);
}

function valhallaAsRoute(path, label) {
  const type = (t) => ([1, 2, 3].includes(t) ? 'depart' : [4, 5, 6].includes(t) ? 'arrive' : [26, 27].includes(t) ? 'roundabout' : 'turn');
  const mod = (t) => ({ 9: 'slight right', 10: 'right', 11: 'sharp right', 12: 'uturn', 13: 'uturn', 14: 'sharp left', 15: 'left', 16: 'slight left' })[t] || 'straight';
  const names = [...new Set(path.maneuvers.flatMap((m) => m.street_names || []))];
  return {
    geometry: { coordinates: path.coords }, distance: path.km * 1000, duration: path.time,
    legs: [{ summary: names.slice(0, 3).join(', '), annotation: {}, steps: path.maneuvers.map((m) => ({
      name: (m.street_names || [])[0] || '',
      maneuver: { location: path.coords[Math.min(path.coords.length - 1, m.begin_shape_index)], type: type(m.type), modifier: mod(m.type), instruction: m.instruction },
    })) }],
    tinocoLabel: label, noTraffic: true,
  };
}

/**
 * Busca las MEJORES rutas con tráfico en tiempo real:
 *  1) Mapbox driving-traffic con alternativas (hasta 3),
 *  2) la mejor ruta evitando vías rápidas/autopistas (por si el Periférico o el Viaducto están parados),
 *  3) la mejor sin casetas.
 * Se descartan las repetidas (> 80 % del trazo igual) y se ordenan por tiempo con tráfico actual.
 */
async function findRoutes(dest, from) {
  const moto = isMoto() && S.motoAvoidFast;
  const tries = [fetchRoutes(dest, from, moto ? { exclude: 'motorway' } : {})];
  if (!moto) tries.push(fetchRoutes(dest, from, { exclude: 'motorway' }));
  if (!S.avoidTolls) tries.push(fetchRoutes(dest, from, { exclude: moto ? 'toll,motorway' : 'toll' }));
  // La más corta de verdad (y la de moto) con Valhalla + tráfico en vivo.
  const live = (label) => (paths) => Promise.all(paths.map((pth) => withLiveTraffic(pth, dest, from, label)));
  const extra = [
    valhallaPath(dest, from, { shortest: true }).then(live('shortest')),
    valhallaPath(dest, from, { shortest: false, alternates: 3 }).then(live(isMoto() ? 'moto' : 'osm')),
  ];
  // En moto (más ágil) buscamos de más: variante sin vías rápidas y la más corta sin vías rápidas.
  if (isMoto() && !S.motoAvoidFast) {
    extra.push(valhallaPath(dest, from, { shortest: false, alternates: 2, noHighways: true }).then(live('moto-calles')));
    extra.push(valhallaPath(dest, from, { shortest: true, noHighways: true }).then(live('moto-calles')));
  }
  const [results, extraRes] = await Promise.all([Promise.allSettled(tries), Promise.allSettled(extra)]);
  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const extraRoutes = extraRes.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value);
  if (!ok.length && !extraRoutes.length) throw results[0].reason || new Error('Sin ruta');
  const cached = ok.length > 0 && ok.every((r) => r.cached);
  const raw = [...ok.flatMap((r) => r.json.routes), ...extraRoutes];
  const unique = [];
  raw.sort((a, b) => a.duration - b.duration).forEach((r) => {
    const twin = unique.find((u) => overlap(r.geometry.coordinates, u.geometry.coordinates) > 0.9);
    if (!twin) unique.push(r);
    else if (r.tinocoLabel && !twin.tinocoLabel) twin.tinocoLabel = r.tinocoLabel; // misma ruta: conserva la etiqueta
  });
  // Que la más corta real nunca quede fuera aunque sea más lenta.
  const shortestRaw = raw.reduce((a, b) => (b.distance < a.distance ? b : a));
  const cap = isMoto() ? 10 : 8;
  let list = unique.slice(0, cap);
  if (!list.includes(shortestRaw) && !list.some((u) => overlap(shortestRaw.geometry.coordinates, u.geometry.coordinates) > 0.9)) list = [...list.slice(0, cap - 1), shortestRaw];
  return { routes: list.map(processRoute), cached, at: Date.now() };
}

/** Fracción de puntos de A que quedan a < 30 m del trazo B (muestreo cada ~10 puntos). */
function overlap(a, b) {
  const stepA = Math.max(1, Math.floor(a.length / 60));
  const stepB = Math.max(1, Math.floor(b.length / 400));
  let near = 0, total = 0;
  for (let i = 0; i < a.length; i += stepA) {
    total++;
    const p = ll(a[i]);
    for (let k = 0; k < b.length - stepB; k += stepB) {
      if (distToSeg(p, ll(b[k]), ll(b[k + stepB])) < 30) { near++; break; }
    }
  }
  return total ? near / total : 0;
}

/** Vías de acceso controlado / vías rápidas de la ZMVM (por nombre). */
const FAST_ROADS = [
  ['Periférico', /perif[eé]rico|anillo perif|adolfo l[oó]pez mateos|adolfo ruiz cortines|perif\s?n|perif\s?s/i],
  ['Segundo piso / Autopista Urbana', /segundo piso|autopista urbana|superv[ií]a|elevad/i],
  ['Viaducto', /viaducto|vdcto/i],
  ['Circuito Interior', /circuito interior|circuito bicentenario|r[ií]o churubusco|r[ií]o consulado|melchor ocampo|instituto t[eé]cnico industrial/i],
  ['Calzada de Tlalpan (centrales)', /calzada de tlalpan|calz\.? de tlalpan/i],
  ['Río San Joaquín', /r[ií]o san joaqu[ií]n/i],
  ['Gran Canal', /gran canal/i],
  ['Aquiles Serdán', /aquiles serd[aá]n/i],
  ['Autopista', /autopista|m[eé]xico-(quer[eé]taro|pachuca|puebla|cuernavaca|toluca)/i],
];
function fastRoadsOf(leg) {
  const sum = new Map();
  (leg.steps || []).forEach((s) => {
    const name = `${s.name || ''} ${s.ref || ''}`;
    const byClass = (s.intersections || []).some((x) => (x.classes || []).includes('motorway'));
    const hit = FAST_ROADS.find(([, rx]) => rx.test(name));
    if (!hit && !byClass) return;
    const label = hit ? hit[0] : (s.name || 'Vía rápida');
    sum.set(label, (sum.get(label) || 0) + (s.distance || 0));
  });
  return [...sum.entries()].filter(([, m]) => m > 150).map(([name, m]) => ({ name, km: m / 1000 })).sort((a, b) => b.km - a.km);
}
/** ¿Esta moto puede ir por vías rápidas según la regla elegida? */
function motoFastAllowed() { return Number(S.motoCC || 0) >= Number(S.motoRule || 600); }

function processRoute(r, i) {
  const coords = r.geometry.coordinates;
  const cum = [0];
  for (let k = 1; k < coords.length; k++) cum.push(cum[k - 1] + dist(ll(coords[k - 1]), ll(coords[k])));
  const leg = r.legs[0] || {};
  const ann = leg.annotation || {};
  const cong = ann.congestion || [];
  const durs = ann.duration || [];
  // Duración restante desde cada punto (suma de tramos con tráfico).
  const suffix = new Array(coords.length).fill(0);
  for (let k = coords.length - 2; k >= 0; k--) suffix[k] = suffix[k + 1] + (durs[k] ?? 0);
  if (!durs.length) for (let k = 0; k < coords.length; k++) suffix[k] = r.duration * (1 - cum[k] / (cum.at(-1) || 1));

  // Reparto del tráfico por distancia.
  const share = { low: 0, moderate: 0, heavy: 0, severe: 0, unknown: 0 };
  for (let k = 0; k < coords.length - 1; k++) share[cong[k] || 'unknown'] += cum[k + 1] - cum[k];
  const total = cum.at(-1) || 1;
  Object.keys(share).forEach((key) => { share[key] /= total; });

  // Maniobras sobre la polilínea (búsqueda monótona).
  let cursor = 0;
  const steps = (leg.steps || []).map((s) => {
    const loc = ll(s.maneuver.location);
    let best = cursor, bestD = Infinity;
    for (let k = cursor; k < coords.length; k++) {
      const d = dist(ll(coords[k]), loc);
      if (d < bestD) { bestD = d; best = k; }
      if (d > bestD + 400) break;
    }
    cursor = best;
    const banner = s.bannerInstructions?.[0]?.primary;
    const laneComp = (s.bannerInstructions || []).map((b) => (b.sub?.components || []).filter((c) => c.type === 'lane')).find((x) => x.length);
    return {
      lanes: laneComp ? laneComp.map((c) => ({ dirs: c.directions || [], on: !!c.active, use: c.active_direction || null })) : null,
      idx: best, type: s.maneuver.type, modifier: s.maneuver.modifier || banner?.modifier,
      text: banner?.text ? `${s.maneuver.instruction}` : s.maneuver.instruction,
      street: banner?.text || s.name || '', name: s.name || '', instruction: s.maneuver.instruction || '',
    };
  });

  // Radares de fotocívica sobre la ruta (< 35 m del trazo).
  const radars = [];
  const lngs = coords.map((c) => c[0]), lats = coords.map((c) => c[1]);
  const box = [Math.min(...lngs) - 0.003, Math.min(...lats) - 0.003, Math.max(...lngs) + 0.003, Math.max(...lats) + 0.003];
  state.radars.forEach((rd) => {
    if (rd.lng < box[0] || rd.lng > box[2] || rd.lat < box[1] || rd.lat > box[3]) return;
    let bestD = Infinity, bestK = -1;
    for (let k = 0; k < coords.length - 1; k++) {
      const d = distToSeg(rd, ll(coords[k]), ll(coords[k + 1]));
      if (d < bestD) { bestD = d; bestK = k; }
    }
    if (bestD < 35) radars.push({ ...rd, idx: bestK + 1 });
  });

  const incidents = (leg.incidents || []).map((inc) => ({
    type: inc.type, desc: inc.description || '', impact: inc.impact || '',
    coord: coords[Math.min(coords.length - 1, inc.geometry_index_start ?? 0)],
  }));

  return {
    i, raw: r, coords, cum, suffix, cong, steps, radars, share, incidents, signals: signalsFromLeg(leg, coords, cum),
    duration: r.duration, typical: r.duration_typical ?? null, distance: r.distance,
    label: r.tinocoLabel || null, noTraffic: !!r.noTraffic, fastRoads: fastRoadsOf(leg),
    summary: leg.summary || '',
  };
}

async function requestRoutes() {
  if (!state.dest) return;
  showSheet('routesSheet');
  $('chkTolls').checked = S.avoidTolls;
  $('routesTitle').textContent = 'Calculando rutas…';
  $('routeCards').innerHTML = '';
  const from = origin();
  try {
    const { routes, cached, at } = await findRoutes(state.dest, from);
    state.routes = routes;
    rankRoutes();
    $('routesTitle').textContent = `${state.routes.length} ${state.routes.length === 1 ? 'ruta' : 'rutas'} · ${cached ? 'guardadas (sin conexión)' : `tráfico en vivo ${fmtClock(new Date(at))}`}`;
    if (from.approx) toast(S.lastPos ? 'Sin GPS: calculé desde tu última ubicación.' : 'Sin GPS: calculé desde el Zócalo. Activa tu ubicación.', 4500);
    selectRoute(state.routes.findIndex((r) => r.recommended));
    renderCards();
    fitRoutes();
  } catch (e) {
    $('routesTitle').textContent = 'No encontré ruta';
    $('routeCards').innerHTML = `<p class="muted">${navigator.onLine ? 'Intenta otro destino.' : 'Sin internet y sin ruta guardada a este destino.'}</p>`;
  }
}

function rankRoutes() {
  const rs = state.routes;
  const minBy = (f) => rs.reduce((a, b) => (f(b) < f(a) ? b : a));
  const fastest = minBy((r) => r.duration);
  const shortest = minBy((r) => r.distance);
  const calm = minBy((r) => r.share.heavy + r.share.severe);
  const fewestRadars = minBy((r) => r.radars.length);
  rs.forEach((r) => { r.tags = []; });
  fastest.tags.push(['Más rápida', 'good']);
  if (rs.length > 1 && shortest !== fastest) shortest.tags.push([`<i data-lucide="ruler"></i> Más corta (${fmtDist(shortest.distance)})`, 'good']);
  else if (rs.length > 1) shortest.tags.push(['<i data-lucide="ruler"></i> También la más corta', 'good']);
  rs.forEach((r) => {
    if (r.label === 'moto') r.tags.push(['<i data-lucide="motorbike"></i> Ruta para moto', 'good']);
    if (r.label === 'moto-calles') r.tags.push(['<i data-lucide="motorbike"></i> Moto por calles', 'good']);
    if (!r.fastRoads.length) r.tags.push(['<i data-lucide="shield-check"></i> Sin vías rápidas', 'good']);
    if (r.noTraffic) r.tags.push(['sin tráfico en vivo', 'warn']);
  });
  if (rs.length > 1 && calm !== fastest && (calm.share.heavy + calm.share.severe) < (fastest.share.heavy + fastest.share.severe) - 0.05) calm.tags.push(['Menos tráfico', 'good']);
  if (rs.length > 1 && fewestRadars.radars.length < fastest.radars.length) fewestRadars.tags.push(['Menos radares', 'warn']);
  // Recomendada: tiempo con tráfico + 30 s de "costo" por radar (frenar, riesgo de multa).
  const incCost = (r) => r.incidents.reduce((t, x) => t + (x.type === 'road_closure' ? 600 : x.type === 'accident' ? 120 : 30), 0);
  // Moto que no debe usar vías rápidas (según su cilindrada): esas rutas no se recomiendan (pero se muestran).
  const fastCost = (r) => (isMoto() && !motoFastAllowed() ? r.fastRoads.reduce((t, f) => t + f.km, 0) * 600 : 0);
  const rec = minBy((r) => r.duration + r.radars.length * 30 + incCost(r) + fastCost(r));
  rs.forEach((r) => { r.recommended = r === rec; });
}

function renderCards() {
  const wrap = $('routeCards');
  wrap.innerHTML = '';
  const now = Date.now();
  state.routes.forEach((r) => {
    const card = document.createElement('div');
    card.className = `route-card${r.i === state.sel ? ' sel' : ''}`;
    const delay = r.typical ? Math.round((r.duration - r.typical) / 60) : null;
    const tags = [...(r.recommended ? [['<i data-lucide="sparkles"></i> Recomendada', 'good']] : []), ...r.tags];
    if (delay != null && delay >= 3) tags.push([`+${delay} min por tráfico`, 'bad']);
    tags.push([`${r.radars.length} ${r.radars.length === 1 ? 'radar' : 'radares'}`, r.radars.length ? 'warn' : '']);
    const acc = r.incidents.filter((x) => x.type === 'accident').length;
    const clo = r.incidents.filter((x) => x.type === 'road_closure').length;
    const works = r.incidents.filter((x) => x.type === 'construction').length;
    if (acc) tags.push([`${acc} ${acc === 1 ? 'accidente' : 'accidentes'}`, 'bad']);
    if (clo) tags.push([`${clo} ${clo === 1 ? 'cierre' : 'cierres'}`, 'bad']);
    if (works) tags.push([`${works} obra${works === 1 ? '' : 's'}`, 'warn']);
    const seg = (k, color) => `<div style="width:${(r.share[k] * 100).toFixed(1)}%;background:${color}"></div>`;
    card.innerHTML = `
      <div class="time">${fmtMin(r.duration)}</div>
      <div class="eta">Llegas ${fmtClock(new Date(now + r.duration * 1000))} · ${fmtDist(r.distance)}</div>
      <div class="via"></div>
      <div class="tags">${tags.map(([t, c]) => `<span class="tag ${c}">${t}</span>`).join('')}</div>
      ${r.fastRoads.length ? `<div class="fast-roads ${isMoto() && !motoFastAllowed() ? 'bad' : ''}"><i data-lucide="triangle-alert"></i><div><b>${isMoto() && !motoFastAllowed() ? `Vías rápidas (tu moto de ${S.motoCC} cc no debería)` : 'Usa vías rápidas'}</b>${r.fastRoads.map((f) => `<span>${f.name} · ${f.km.toFixed(1)} km</span>`).join('')}</div></div>` : ''}
      <div class="traffic-bar">${seg('low', S.accent)}${seg('unknown', '#4A5058')}${seg('moderate', '#FFB300')}${seg('heavy', '#FF6D00')}${seg('severe', '#FF1744')}</div>`;
    card.querySelector('.via').textContent = r.summary ? `Por ${r.summary}` : '';
    card.addEventListener('click', () => { selectRoute(r.i); renderCards(); });
    wrap.appendChild(card);
  });
}

function selectRoute(i) {
  state.sel = Math.max(0, i);
  drawRoutes();
  animateRouteDraw();
}

/** Efecto "escaneo": una línea brillante recorre la ruta elegida de inicio a fin. */
function animateRouteDraw() {
  const r = state.routes[state.sel];
  const src = map.getSource('route-anim');
  if (!r || !src || state.nav) return;
  src.setData({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: r.coords } });
  const t0 = performance.now();
  const D = 1100;
  cancelAnimationFrame(animateRouteDraw.raf);
  const step = (now) => {
    const k = Math.max(0, Math.min(1, (now - t0) / D)); // el reloj del cuadro puede ir unos ms detrás
    const e = 1 - (1 - k) ** 3;
    try {
      map.setPaintProperty('route-anim', 'line-trim-offset', [Math.min(0.999, e), 1]);
      map.setPaintProperty('route-anim', 'line-opacity', k < 1 ? 0.95 : 0);
    } catch { return; }
    if (k < 1) animateRouteDraw.raf = requestAnimationFrame(step);
  };
  animateRouteDraw.raf = requestAnimationFrame(step);
}

function drawRoutes() {
  if (!map.getSource('routes')) return;
  const sel = state.routes[state.sel];
  map.getSource('routes').setData({ type: 'FeatureCollection', features: state.routes
    .filter((r) => r !== sel && !state.nav)
    .map((r) => ({ type: 'Feature', properties: { idx: r.i }, geometry: { type: 'LineString', coordinates: r.coords } })) });
  map.getSource('route-sel').setData(sel ? congestionFC(sel) : EMPTY);
  map.getSource('incidents')?.setData({ type: 'FeatureCollection', features: (sel?.incidents || []).map((x) => ({
    type: 'Feature', properties: { t: x.type }, geometry: { type: 'Point', coordinates: x.coord } })) });
}

/** Parte la ruta elegida en tramos del mismo nivel de tráfico (para colorearla). */
function congestionFC(r) {
  const feats = [];
  let start = 0;
  for (let k = 1; k <= r.coords.length - 1; k++) {
    const c = r.cong[k - 1] || 'low';
    const next = r.cong[k] || 'low';
    if (k === r.coords.length - 1 || next !== c) {
      feats.push({ type: 'Feature', properties: { c }, geometry: { type: 'LineString', coordinates: r.coords.slice(start, k + 1) } });
      start = k;
    }
  }
  return { type: 'FeatureCollection', features: feats };
}

function fitRoutes() {
  const b = new mapboxgl.LngLatBounds();
  state.routes.forEach((r) => r.coords.forEach((c) => b.extend(c)));
  if (state.pos) b.extend([state.pos.lng, state.pos.lat]);
  const landscape = innerWidth > innerHeight && innerWidth >= 700;
  map.fitBounds(b, {
    padding: landscape ? { top: 90, bottom: 40, left: 460, right: 80 } : { top: 150, bottom: Math.min(innerHeight * 0.48, 380), left: 40, right: 70 },
    pitch: 0, bearing: 0, duration: 1200,
  });
}

function clearRoutes() {
  state.routes = [];
  drawRoutes();
}

// ============================================================ Navegación
$('btnStart').addEventListener('click', () => startNav(false));
$('btnSimulate').addEventListener('click', () => { if (state.nav) { state.nav.sim = true; startSimulation(); $('routesSheet').classList.add('hidden'); } else startNav(true); });
$('btnEndNav').addEventListener('click', () => endNav(false));
$('btnMute').addEventListener('click', () => {
  navMuted = !navMuted;
  setIcon($('btnMute'), navMuted ? 'volume-x' : 'volume-2');
  if (navMuted) speechSynthesis?.cancel();
});
$('btnAltNav').addEventListener('click', () => openRouteChooser(true));
/** Abre el selector de rutas (también a medio viaje, desde la posición actual). */
async function openRouteChooser(refresh = false) {
  if (refresh) { await requestRoutes(); return; }
  showSheet('routesSheet');
  renderCards();
}

let wakeLock = null;
async function keepAwake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* no soportado */ }
}
document.addEventListener('visibilitychange', () => { if (state.nav && document.visibilityState === 'visible') keepAwake(); });

function startNav(simulate = false) {
  const route = state.routes[state.sel];
  if (state.nav && route) {
    // Cambio de ruta en pleno viaje.
    Object.assign(state.nav, { route, idx: 0, offStreak: 0, wrongWay: 0, announced: {}, radarSaid: {} });
    $('routesSheet').classList.add('hidden');
    drawRoutes();
    say(`Listo, vamos por ${route.summary || 'la nueva ruta'}. ${fmtMin(route.duration).replace('min', 'minutos')}.`, true, 'ok');
    return;
  }
  if (!route) return;
  state.nav = {
    route, idx: 0, offStreak: 0, announced: {}, radarSaid: {}, lastReroute: Date.now(),
    lastFasterCheck: Date.now(), dest: state.dest, sim: simulate || S.sim, simTimer: null, lastSpeedWarn: 0,
    trip: { start: Date.now(), dist: 0, max: 0, last: null, trace: [] },
  };
  setFollow(true);
  document.body.classList.add('navigating');
  ['searchPanel', 'placeSheet', 'routesSheet'].forEach((id) => $(id).classList.add('hidden'));
  ['navBanner', 'navBar', 'speedo', 'streetPill'].forEach((id) => $(id).classList.remove('hidden'));
  $('tripSheet').classList.add('hidden');
  drawRoutes();
  keepAwake();
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  const radarTxt = route.radars.length ? ` Hay ${route.radars.length} ${route.radars.length === 1 ? 'radar' : 'radares'} en el camino.` : '';
  const hnc = hoyNoCircula();
  const hncTxt = hnc ? ` Ojo: hoy no circula tu auto, engomado ${hnc.color}, de 5 de la mañana a 10 de la noche.` : '';
  splash('RUTA FIJADA', `${state.dest.name} · ${fmtMin(route.duration)} · llegas ${fmtClock(new Date(Date.now() + route.duration * 1000))}`);
  // La cámara arranca ya cerca del auto (no desde la vista de todas las rutas).
  anim.zoom = anim.zoomTarget = 16.9;
  const c0 = state.nav.sim || !state.pos ? route.coords[0] : [state.pos.lng, state.pos.lat];
  if (S.camMode !== 'fpv') map.easeTo({ center: c0, zoom: 16.9, pitch: S.view3d ? 62 : 0, bearing: bearing(ll(route.coords[0]), ll(route.coords[Math.min(5, route.coords.length - 1)])),
    padding: { top: innerHeight * 0.42, bottom: 90, left: 0, right: 0 }, duration: 1200 });
  if (!state.nav.sim) {
    setTimeout(() => {
      const nav = state.nav;
      if (!nav || nav.sim) return;
      if (!state.pos || Date.now() - (state.pos.t || 0) > 10000) {
        toast('No llega señal de GPS a este dispositivo.', 12000, 'Simular recorrido', () => { if (state.nav) { state.nav.sim = true; startSimulation(); } });
      }
    }, 6000);
  }
  say(`${greeting()} Vámonos a ${state.dest.name}. ${fmtMin(route.duration).replace('min', 'minutos')} con el tráfico actual.${radarTxt}${hncTxt}`, true);
  if (state.nav.sim) startSimulation();
  else if (state.pos) navUpdate(state.pos);
}

function endNav(arrived) {
  const nav = state.nav;
  if (!nav) return;
  clearInterval(nav.simTimer);
  $('simBar')?.remove();
  state.nav = null;
  wakeLock?.release?.().catch(() => {});
  document.body.classList.remove('navigating');
  ['navBanner', 'navBar', 'speedo', 'radarAlert', 'streetPill', 'hud'].forEach((id) => $(id).classList.add('hidden'));
  if (arrived) showTripSummary(nav);
  if (typeof recordTrip === 'function' && nav.trip.dist > 300) {
    recordTrip({
      dest: nav.dest, arrived, startedAt: nav.trip.start, endedAt: Date.now(), distanceM: Math.round(nav.trip.dist),
      durationS: Math.round((Date.now() - nav.trip.start) / 1000), maxKmh: Math.round(nav.trip.max),
      mode: isMoto() ? 'moto' : 'auto', via: nav.route.summary, simulated: !!nav.sim, trace: nav.trip.trace,
    });
  }
  refreshHnc();
  $('searchPanel').classList.remove('hidden');
  if (!arrived) speechSynthesis?.cancel();
  clearRoutes();
  destMarker.remove();
  state.dest = null;
  input.value = '';
  document.body.style.setProperty('--speedfx', '0');
  map.easeTo({ pitch: S.view3d ? 55 : 0, zoom: 15, duration: 800 });
}

function setFollow(on) {
  state.follow = on;
  $('btnLocate').classList.toggle('on', on);
}

function arrowFor(step) {
  if (!step) return 'arrow-up';
  if (step.type === 'arrive') return 'flag';
  if (/roundabout|rotary/.test(step.type)) return '⟳';
  return { left: 'corner-up-left', right: 'corner-up-right', 'slight left': 'arrow-up-left', 'slight right': 'arrow-up-right', 'sharp left': 'corner-left-down', 'sharp right': 'corner-right-down', uturn: 'undo-2' }[step.modifier] || 'arrow-up';
}

function navUpdate(fix) {
  const nav = state.nav;
  const r = nav.route;
  const n = r.coords.length;

  // 1) Ubicarnos sobre la ruta: sólo hacia adelante (evita saltar a un carril paralelo o al segundo piso).
  let best = nav.idx, bestD = Infinity;
  for (let k = Math.max(0, nav.idx - 2); k < Math.min(n - 1, nav.idx + 120); k++) {
    const d = distToSeg(fix, ll(r.coords[k]), ll(r.coords[k + 1]));
    if (d < bestD) { bestD = d; best = k; }
  }
  if (bestD > 40) nav.offStreak++; else { nav.offStreak = 0; nav.idx = best; }
  // ¿Vas en sentido contrario a la ruta? (vuelta equivocada, retorno, etc.)
  if (fix.heading != null && (fix.speed ?? 0) > 10 && bestD < 60) {
    const segB = bearing(ll(r.coords[best]), ll(r.coords[Math.min(n - 1, best + 1)]));
    nav.wrongWay = angDiff(segB, fix.heading) > 125 ? (nav.wrongWay || 0) + 1 : 0;
  }

  const along = r.cum[nav.idx] + Math.min(dist(ll(r.coords[nav.idx]), fix), (r.cum[nav.idx + 1] ?? r.cum[nav.idx]) - r.cum[nav.idx]);
  const remaining = Math.max(0, r.cum[n - 1] - along);
  const remainingS = r.suffix[nav.idx] ?? 0;

  // 2) Siguiente maniobra.
  const step = r.steps.find((s) => s.type !== 'depart' && s.idx > nav.idx) || r.steps.at(-1);
  const toStep = step ? Math.max(0, r.cum[step.idx] - along) : remaining;
  setIcon($('navArrow'), arrowFor(step));
  $('navDist').textContent = fmtDist(toStep);
  $('navInstr').textContent = tuteo(step?.instruction || '');
  // "Luego…": la maniobra que sigue, si viene muy pegada (< 200 m).
  const stepI = r.steps.indexOf(step);
  const then = r.steps[stepI + 1];
  const gap = then ? r.cum[then.idx] - r.cum[step.idx] : Infinity;
  $('navThen').classList.toggle('hidden', !(then && gap < 200));
  if (then && gap < 200) { $('navThen').innerHTML = `Luego <i data-lucide="${arrowFor(then)}"></i> <span></span>`; $('navThen').lastChild.textContent = then.name || tuteo(then.instruction); }
  // Calle por la que vas ahora.
  const cur = r.steps[Math.max(0, stepI - 1)];
  $('streetPill').textContent = cur?.name || '';
  $('streetPill').classList.toggle('hidden', !cur?.name);
  // Estadísticas del viaje.
  const tr = nav.trip;
  if (tr.last) tr.dist += Math.min(dist(tr.last, fix), 200);
  if (!tr.trace.length || dist(tr.trace.at(-1), fix) > 40) tr.trace.push({ lng: +fix.lng.toFixed(5), lat: +fix.lat.toFixed(5) });
  tr.last = { lng: fix.lng, lat: fix.lat };
  tr.max = Math.max(tr.max, fix.speed ?? 0);
  // HUD
  setIcon($('hudArrow'), arrowFor(step));
  $('hudDist').textContent = fmtDist(toStep);
  $('navEtaTime').textContent = fmtClock(new Date(Date.now() + remainingS * 1000));
  $('navEtaRest').textContent = `${fmtMin(remainingS)} · ${fmtDist(remaining)}`;
  driveUpdate(nav, r, along, step, toStep);

  // 3) Voz: a 500 m, 200 m y "ahora".
  if (step && nav.offStreak === 0) {
    const speed = fix.speed ?? 0;
    const th = [speed > 70 ? 900 : 500, 200, 45];
    // Se adelanta lo que tarda en empezar a hablar (según la velocidad real sobre la ruta).
    const lead = Math.min(120, (nav.gs || 0) * 1.6);
    const hit = th.filter((t) => toStep <= t + lead).pop();
    const key = `${step.idx}`;
    if (hit != null && (nav.announced[key] == null || hit < nav.announced[key])) {
      nav.announced[key] = hit;
      const insTu = tuteo(step.instruction);
      const ins = insTu.charAt(0).toLowerCase() + insTu.slice(1);
      // Si la vuelta ya está más cerca que el aviso (inicio de ruta, recálculo), se dice la distancia real.
      const spoken = hit === 45 || toStep >= hit * 0.75 - lead ? hit : Math.max(50, Math.round(toStep / 50) * 50);
      if (spoken < 75 && hit !== 45) nav.announced[key] = 45; // tan cerca que basta con un aviso
      else if (spoken !== hit) nav.announced[key] = th.filter((t) => t > 45 && t >= spoken - 80).pop() ?? hit; // no repetir "en 200" justo después de "en 250"
      say(preciseSpeech(r, step, along, spoken < 75 ? 45 : spoken, insTu, ins), hit === 45, 'nav'); // "ahora": interrumpe lo que se esté diciendo
    }
  }

  // 4) Radares adelante sobre la ruta.
  if (S.radars) {
    const ahead = r.radars.filter((rd) => rd.idx > nav.idx).map((rd) => ({ rd, d: r.cum[rd.idx] - along })).filter((x) => x.d > 0 && x.d < 600).sort((a, b) => a.d - b.d)[0];
    if (ahead) {
      const said = nav.radarSaid[ahead.rd.id];
      const th = ahead.d <= 180 ? 150 : 500;
      if (said == null || th < said) {
        nav.radarSaid[ahead.rd.id] = th;
        const street = (ahead.rd.street || '').replace(/\s*\(.*$/, '').split(' y ')[0];
        say(`Ojo, radar a ${fmtDistSpoken(ahead.d)}${street ? ` en ${street}` : ''}`, true, 'radar');
      }
      $('radarAlert').innerHTML = `<i data-lucide="camera"></i> Radar a ${fmtDist(ahead.d)}`;
      $('radarAlert').classList.remove('hidden');
      $('hudRadar').textContent = `RADAR ${fmtDist(ahead.d)}`;
    } else {
      $('radarAlert').classList.add('hidden');
      $('hudRadar').textContent = '';
    }
  }

  // 5) Velocímetro y aviso de velocidad.
  const kmh = Math.round(fix.speed ?? 0);
  $('speedVal').textContent = kmh;
  $('hudSpeed').textContent = kmh;
  $('speedArc').style.strokeDasharray = `${(198 * Math.min(1, kmh / 160)).toFixed(1)} 264`; // style gana al CSS
  const over = S.speedLimit > 0 && kmh > S.speedLimit + 2;
  $('speedo').classList.toggle('over', over);
  if (over && Date.now() - nav.lastSpeedWarn > 60000) {
    nav.lastSpeedWarn = Date.now();
    say(`Vas a ${kmh} kilómetros por hora. Tu límite es ${S.speedLimit}.`);
  }

  // 6) Cámara: la mueve el bucle de animación a 60 fps (ver animateTo); aquí sólo el zoom deseado.
  anim.zoomTarget = (fix.speed ?? 0) > 80 ? 15.4 : (fix.speed ?? 0) > 45 ? 16.1 : 16.9;
  document.body.style.setProperty('--speedfx', Math.max(0, Math.min(1, ((fix.speed ?? 0) - 50) / 60)).toFixed(2));

  // 7) Llegada, desvío y rutas más rápidas.
  if (dist(fix, nav.dest) < 35 || remaining < 25) {
    chime('ok');
    say(`Llegaste a ${nav.dest.name}. ¡Bien manejado!`, true);
    splash('¡LLEGASTE!', nav.dest.name);
    endNav(true);
    return;
  }
  if ((nav.offStreak >= 2 || nav.wrongWay >= 3) && Date.now() - nav.lastReroute > 8000) reroute(fix, nav.wrongWay >= 3 ? 'wrong' : 'off');
  else if (Date.now() - nav.lastFasterCheck > 2 * 60000) checkFaster(false);
}

async function reroute(fix, why = 'off') {
  const nav = state.nav;
  nav.lastReroute = Date.now();
  nav.wrongWay = 0;
  say(why === 'wrong' ? 'Vas en sentido contrario. Te busco la mejor ruta desde aquí.' : 'Te saliste de la ruta. Recalculando desde aquí.', true, 'radar');
  $('navInstr').textContent = 'Recalculando la mejor ruta…';
  try {
    const { routes } = await findRoutes(nav.dest, fix);
    if (!state.nav) return;
    state.routes = routes;
    rankRoutes();
    state.sel = state.routes.findIndex((r) => r.recommended);
    Object.assign(nav, { route: state.routes[state.sel], idx: 0, offStreak: 0, announced: {} });
    drawRoutes();
    const r = nav.route;
    toast(`Nueva ruta: ${fmtMin(r.duration)} · ${fmtDist(r.distance)}${state.routes.length > 1 ? ` (hay ${state.routes.length} opciones)` : ''}`, 9000,
      state.routes.length > 1 ? 'Ver opciones' : null, () => openRouteChooser());
  } catch { toast('Sin conexión para recalcular. Sigue la ruta anterior.'); }
}

/** Busca una ruta más rápida desde aquí; si ahorra ≥ 2 min, ofrece cambiar. */
async function checkFaster(manual) {
  const nav = state.nav;
  if (!nav || !state.pos) return;
  nav.lastFasterCheck = Date.now();
  try {
    const { routes: options, cached } = await findRoutes(nav.dest, state.pos);
    if (!state.nav || cached) return;
    const current = nav.route.suffix[nav.idx] ?? nav.route.duration;
    const best = options.reduce((a, b) => (b.duration < a.duration ? b : a));
    const save = Math.round((current - best.duration) / 60);
    if (save >= 2) {
      say(`Encontré una ruta ${save} minutos más rápida.`, false, 'ok');
      toast(`Ruta ${save} min más rápida${best.summary ? ` por ${best.summary}` : ''}`, 12000, 'Cambiar', () => {
        state.routes = options; rankRoutes(); state.sel = best.i;
        Object.assign(state.nav, { route: best, idx: 0, offStreak: 0, announced: {} });
        drawRoutes();
        say('Listo, cambié a la ruta más rápida.');
      });
    } else if (manual) {
      toast('Ya vas por la ruta más rápida', 3500);
    }
  } catch { if (manual) toast('Sin conexión para buscar rutas.'); }
}

/**
 * Simulador de conducción: recorre la ruta como un auto real — acelera en rectas, frena antes de
 * cada vuelta y va más lento donde hay tráfico (congestión de Mapbox). 4 lecturas por segundo.
 * Controles: pausa y velocidad ×1 / ×2 / ×4.
 */
function startSimulation() {
  const nav = state.nav;
  if (!nav) return;
  clearInterval(nav.simTimer);
  let along = 0;          // metros recorridos sobre la ruta actual
  let v = 0;              // m/s
  let routeRef = nav.route;
  let paused = false;
  let mult = S.simSpeed || 1;
  let lastT = 0;
  const TICK = 250;
  // Barra de control
  $('simBar')?.remove();
  const bar = document.createElement('div');
  bar.id = 'simBar';
  bar.className = 'sim-bar glass';
  bar.innerHTML = `<span class="sim-dot"></span><b>SIMULACIÓN</b>
    <button data-a="pause" aria-label="Pausa"><i data-lucide="pause"></i></button>
    <button data-a="speed" class="sim-x">×${mult}</button>
    <button data-a="stop" aria-label="Terminar simulación"><i data-lucide="square"></i></button>`;
  document.body.appendChild(bar);
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.a === 'pause') { paused = !paused; setIcon(b, paused ? 'play' : 'pause'); }
    if (b.dataset.a === 'speed') { mult = mult === 1 ? 2 : mult === 2 ? 4 : 1; S.simSpeed = mult; saveSettings(); b.textContent = `×${mult}`; }
    if (b.dataset.a === 'stop') endNav(false);
  });
  nav.simTimer = setInterval(() => {
    if (!state.nav || paused) return;
    const r = state.nav.route;
    if (r !== routeRef) { routeRef = r; along = 0; } // cambió la ruta (recálculo / otra opción)
    const total = r.cum.at(-1);
    // ¿Qué tan lejos está la siguiente vuelta? y ¿hay tráfico aquí?
    let k = r.cum.findIndex((c) => c > along);
    if (k <= 0) k = r.coords.length - 1;
    const next = r.steps.find((s) => s.type !== 'depart' && s.idx >= k);
    const toTurn = next ? r.cum[next.idx] - along : total - along;
    const cong = r.cong[k - 1] || 'low';
    const cruise = { low: 52, unknown: 45, moderate: 32, heavy: 18, severe: 9 }[cong] / 3.6;
    const target = toTurn < 40 ? 4.5 : toTurn < 120 ? 7.5 : toTurn < 250 ? 11 : cruise;
    // Tiempo real transcurrido (si el navegador frena los temporizadores, el auto no se queda atrás).
    const nowT = performance.now();
    const dts = Math.min(2, (nowT - (lastT || nowT - TICK)) / 1000);
    lastT = nowT;
    v += Math.max(-3.2 * dts, Math.min(2.2 * dts, target - v)); // acelera ~2 m/s², frena ~3 m/s²
    v = Math.max(1.5, v);
    along = Math.min(total, along + v * mult * dts);
    k = r.cum.findIndex((c) => c > along);
    if (k <= 0) k = r.coords.length - 1;
    const a = ll(r.coords[k - 1]), b = ll(r.coords[k]);
    const seg = r.cum[k] - r.cum[k - 1] || 1;
    const t = Math.min(1, (along - r.cum[k - 1]) / seg);
    const p = { lng: a.lng + (b.lng - a.lng) * t, lat: a.lat + (b.lat - a.lat) * t };
    handleFix({ ...p, speed: v * 3.6, heading: bearing(a, b), acc: 4, t: Date.now(), sim: true });
  }, TICK);
}

// ============================================================ Compartir llegada / HUD / resumen
$('btnShare').addEventListener('click', async () => {
  const nav = state.nav;
  if (!nav) return;
  const eta = $('navEtaTime').textContent;
  const text = `Voy en camino a ${nav.dest.name}. Llego aprox. a las ${eta}.`;
  const url = `https://www.google.com/maps/search/?api=1&query=${nav.dest.lat},${nav.dest.lng}`;
  try {
    if (navigator.share) await navigator.share({ title: 'Tinoco DriveOS', text, url });
    else { await navigator.clipboard.writeText(`${text} ${url}`); toast('Copiado: pégalo en WhatsApp'); }
  } catch { /* cancelado */ }
});
$('btnHud').addEventListener('click', () => {
  $('hud').classList.remove('hidden');
  toast('Pon el teléfono acostado bajo el parabrisas. Toca la pantalla para salir.', 4000);
});
$('hud').addEventListener('click', () => $('hud').classList.add('hidden'));
$('btnTripOk').addEventListener('click', () => $('tripSheet').classList.add('hidden'));

function showTripSummary(nav) {
  const t = nav.trip;
  const secs = (Date.now() - t.start) / 1000;
  $('tripDest').textContent = nav.dest.name;
  $('tripDist').textContent = fmtDist(t.dist);
  $('tripTime').textContent = fmtMin(secs);
  $('tripAvg').textContent = `${secs > 30 ? Math.round((t.dist / 1000) / (secs / 3600)) : 0} km/h`;
  $('tripMax').textContent = `${Math.round(t.max)} km/h`;
  $('tripSheet').classList.remove('hidden');
}

/** Hoy No Circula (programa permanente CDMX/Edomex). Devuelve {color} si hoy no circulas. */
function hoyNoCircula(now = new Date()) {
  if (S.plateDigit === '' || !S.holo || S.holo === '0' || S.holo === '00') return null;
  const local = new Date(now.toLocaleString('en-US', { timeZone: 'America/Mexico_City' }));
  const digit = Number(S.plateDigit);
  const groups = { 1: [[5, 6], 'amarillo'], 2: [[7, 8], 'rosa'], 3: [[3, 4], 'rojo'], 4: [[1, 2], 'verde'], 5: [[9, 0], 'azul'] };
  const colorOf = Object.values(groups).find(([ds]) => ds.includes(digit))[1];
  const wd = local.getDay();
  if (wd >= 1 && wd <= 5) return groups[wd][0].includes(digit) ? { color: colorOf } : null;
  if (wd === 6) {
    if (S.holo === '2') return { color: colorOf, saturday: true };
    const nth = Math.ceil(local.getDate() / 7); // holograma 1: un sábado al mes según engomado
    return groups[nth] && groups[nth][0].includes(digit) ? { color: colorOf, saturday: true } : null;
  }
  return null;
}
function refreshHnc() {
  const h = hoyNoCircula();
  const el = $('hncBanner');
  el.classList.toggle('hidden', !h || !!state.nav);
  if (h) el.textContent = `Hoy no circula tu auto (engomado ${h.color}) de 5:00 a 22:00. Revisa si hay contingencia ambiental.`;
  $('hncStatus').textContent = S.plateDigit === '' || !S.holo ? 'Captura tu placa y holograma para avisarte.'
    : h ? `Hoy NO circulas (engomado ${h.color}).` : 'Hoy sí circulas (sin contingencia).';
}

// ============================================================ Botones flotantes
$('btnLocate').addEventListener('click', () => {
  if (!state.pos) { toast('Buscando tu ubicación…'); return; }
  setFollow(true);
  map.flyTo({ center: [state.pos.lng, state.pos.lat], zoom: 16, pitch: S.view3d ? 58 : 0, duration: 900 });
});
$('btnTraffic').addEventListener('click', () => {
  S.traffic = !S.traffic; saveSettings();
  $('btnTraffic').classList.toggle('on', S.traffic);
  if (map.getLayer('traffic')) map.setLayoutProperty('traffic', 'visibility', S.traffic ? 'visible' : 'none');
});
$('btn3d').addEventListener('click', () => cycleCamMode());
$('btnFullscreen').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => toast('Para pantalla completa, instala la app: menú ⋮ → "Agregar a pantalla principal".'));
});

// ============================================================ Mi Tinoco (ajustes)
$('btnSettings').addEventListener('click', () => { renderSettings(); $('settings').classList.remove('hidden'); });
$('btnCloseSettings').addEventListener('click', () => $('settings').classList.add('hidden'));

function renderSettings() {
  $('setName').value = S.name;
  $('setVoice').checked = S.voice;
  $('setRadars').checked = S.radars;
  $('setBuildings').checked = S.buildings;
  $('setSim').checked = S.sim;
  $('setSpeedLimit').value = S.speedLimit;
  $('speedLimitLabel').textContent = S.speedLimit ? `${S.speedLimit} km/h` : 'apagado';
  const row = $('accentRow');
  row.innerHTML = '';
  ACCENTS.forEach((c) => {
    const b = document.createElement('button');
    b.style.background = c;
    b.className = c === S.accent ? 'sel' : '';
    b.setAttribute('aria-label', `Color ${c}`);
    b.addEventListener('click', () => { S.accent = c; saveSettings(); applyAccent(); renderSettings(); });
    row.appendChild(b);
  });
  document.querySelectorAll('#segLight button').forEach((b) => b.classList.toggle('sel', b.dataset.v === S.light));

  const vr = $('vehicleRow');
  vr.innerHTML = '';
  Object.entries(VEHICLES).forEach(([key, v]) => {
    const b = document.createElement('button');
    b.className = key === S.vehicle ? 'sel' : '';
    b.innerHTML = `${v.svg(vehicleColor())}<span>${v.label}</span>`;
    b.addEventListener('click', () => { S.vehicle = key; saveSettings(); renderVehicle(); renderSettings(); });
    vr.appendChild(b);
  });
  const vc = $('vehicleColorRow');
  vc.innerHTML = '';
  VEHICLE_COLORS.forEach((c) => {
    const b = document.createElement('button');
    b.style.background = c === 'accent' ? `conic-gradient(${ACCENTS.join(',')}, ${ACCENTS[0]})` : c;
    b.className = c === S.vehicleColor ? 'sel' : '';
    b.title = c === 'accent' ? 'Igual que el tablero' : c;
    b.addEventListener('click', () => { S.vehicleColor = c; saveSettings(); renderVehicle(); renderSettings(); });
    vc.appendChild(b);
  });
  $('setVehicleSize').value = S.vehicleSize;
  $('setPlate').value = S.plateDigit;
  $('setHolo').value = S.holo;
  refreshHnc();
}
$('setVehicleSize').addEventListener('input', (e) => { S.vehicleSize = Number(e.target.value); saveSettings(); renderVehicle(); });
$('setPlate').addEventListener('change', (e) => { S.plateDigit = e.target.value; saveSettings(); refreshHnc(); });
$('setHolo').addEventListener('change', (e) => { S.holo = e.target.value; saveSettings(); refreshHnc(); });

$('setName').addEventListener('input', (e) => { S.name = e.target.value.trim(); saveSettings(); });
$('setVoice').addEventListener('change', (e) => { S.voice = e.target.checked; saveSettings(); });
$('setRadars').addEventListener('change', (e) => {
  S.radars = e.target.checked; saveSettings();
  if (map.getLayer('radars')) map.setLayoutProperty('radars', 'visibility', S.radars ? 'visible' : 'none');
});
$('setBuildings').addEventListener('change', (e) => {
  S.buildings = e.target.checked; saveSettings();
  try { map.setConfigProperty('basemap', 'show3dObjects', S.buildings); } catch { /* cargando */ }
});
$('setSim').addEventListener('change', (e) => { S.sim = e.target.checked; saveSettings(); });
$('setSpeedLimit').addEventListener('input', (e) => {
  S.speedLimit = Number(e.target.value); saveSettings();
  $('speedLimitLabel').textContent = S.speedLimit ? `${S.speedLimit} km/h` : 'apagado';
});
document.querySelectorAll('#segLight button').forEach((b) => b.addEventListener('click', () => {
  S.light = b.dataset.v; saveSettings(); setLight(); renderSettings();
}));
$('btnTestVoice').addEventListener('click', () => {
  const was = S.voice; S.voice = true;
  say(`${greeting()} Soy Tinoco. Ojo, radar a 300 metros en Insurgentes.`, true);
  S.voice = was;
});
$('btnClearFavs').addEventListener('click', () => { S.home = null; S.work = null; saveSettings(); renderQuick(false); toast('Casa y Trabajo borrados'); });

function applyAccent() {
  document.documentElement.style.setProperty('--accent', S.accent);
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', '#0A0A0A');
  if (map.getLayer('route-sel')) map.setPaintProperty('route-sel', 'line-color', routeColorExpr());
  if (map.getLayer('route-glow')) map.setPaintProperty('route-glow', 'line-color', S.accent);
  renderVehicle();
  if (state.routes.length) renderCards();
}

// ============================================================ Toast
let toastTimer = null;
function toast(msg, ms = 3000, actionLabel, action) {
  const el = $('toast');
  el.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = msg;
  el.appendChild(span);
  if (actionLabel) {
    const b = document.createElement('button');
    b.className = 'btn primary';
    b.textContent = actionLabel;
    b.addEventListener('click', () => { el.classList.add('hidden'); action(); });
    el.appendChild(b);
  }
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

// ============================================================ Arranque
$('btnTraffic').classList.toggle('on', S.traffic);
$('btn3d').textContent = S.view3d ? '3D' : '2D';
applyAccent();
renderQuick(false);
refreshHnc();
// Mostrar el vehículo aunque todavía no haya GPS (en tu última ubicación conocida).
if (S.lastPos) puck.setLngLat([S.lastPos.lng, S.lastPos.lat]).addTo(map);
if (!TOKEN) toast('Falta el token de Mapbox en config.js', 10000);
else if (S.name) setTimeout(() => toast(`${greeting()} ¿A dónde vamos hoy?`, 3500), 1200);

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').then((reg) => reg.update()).catch(() => {});
  let swReloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!swReloaded) { swReloaded = true; location.reload(); } });
}
window.addEventListener('offline', () => toast('Sin internet: el mapa guardado y tus rutas recientes siguen disponibles.', 5000));
