/* Base de datos interna de Tinoco (IndexedDB, dentro del navegador del dispositivo).
   - profiles: cada usuario/conductor del dispositivo (nombre, vehículo, ajustes completos).
   - trips:    cada viaje registrado (destino, ruta, km, tiempo, velocidades, modo auto/moto).
   - clips:    videos de la cámara (dashcam / cámara de casco).
   Nada sale del dispositivo: no hay servidor. Se puede exportar a JSON desde "Viajes". */
'use strict';

const TinocoDB = (() => {
  const NAME = 'tinoco-db';
  const VERSION = 1;
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(new Error('Sin IndexedDB')); return; }
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('profiles')) db.createObjectStore('profiles', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('trips')) {
          const t = db.createObjectStore('trips', { keyPath: 'id' });
          t.createIndex('byProfile', 'profileId');
          t.createIndex('byDate', 'startedAt');
        }
        if (!db.objectStoreNames.contains('clips')) {
          const c = db.createObjectStore('clips', { keyPath: 'id' });
          c.createIndex('byProfile', 'profileId');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }

  async function tx(store, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      const out = fn(s);
      t.oncomplete = () => resolve(out?.result ?? out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  const all = (store, index, key) => tx(store, 'readonly', (s) => (index ? s.index(index).getAll(key) : s.getAll()));
  const id = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  return {
    id,
    put: (store, obj) => tx(store, 'readwrite', (s) => s.put(obj)),
    get: (store, key) => tx(store, 'readonly', (s) => s.get(key)),
    del: (store, key) => tx(store, 'readwrite', (s) => s.delete(key)),
    profiles: () => all('profiles'),
    trips: (profileId) => all('trips', 'byProfile', profileId),
    clips: (profileId) => all('clips', 'byProfile', profileId),
    async exportAll(profileId) {
      const [profile, trips] = await Promise.all([this.get('profiles', profileId), this.trips(profileId)]);
      return { app: 'Tinoco DriveOS', exportedAt: new Date().toISOString(), profile, trips };
    },
  };
})();
