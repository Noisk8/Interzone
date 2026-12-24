// Autoguardado local en IndexedDB + diario incremental de grabación en vivo (crash recovery).
// Nunca silencia errores de cuota: notifica mediante callback y permite inyectar backend en tests.

import { makeTracks } from './instruments.mjs';
import { makeClips } from './clips.mjs';

const DB_NAME = 'interzone-local-db';
const DB_VERSION = 2;
const SNAPSHOT_STORE = 'autosave';
const JOURNAL_STORE = 'live_journal';
const SNAPSHOT_KEY = 'current-session';
const HEADER_KEY = '0000-header';
const RECORDING_LOCK_NAME = 'interzone-active-recording';
const defaultLocks = typeof navigator !== 'undefined' && navigator.locks ? navigator.locks : null;

export function createMemoryLockManager() {
  const held = new Set();
  return {
    async request(name, opts, cb) {
      await Promise.resolve();
      const callback = typeof opts === 'function' ? opts : cb;
      const options = typeof opts === 'object' && opts ? opts : {};
      if (held.has(name)) {
        if (options.ifAvailable) return callback(null);
        throw new Error(`Lock ocupado: ${name}`);
      }
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
    async query() {
      return { held: [...held].map((name) => ({ name })), pending: [] };
    },
  };
}

export async function hasActiveRecordingLock({ locks = defaultLocks } = {}) {
  if (!locks?.query) return false;
  try {
    const state = await locks.query();
    return Array.isArray(state?.held) && state.held.some((l) => l?.name === RECORDING_LOCK_NAME);
  } catch (err) {
    return Boolean(err && false);
  }
}

export function acquireRecordingLock({ locks = defaultLocks } = {}) {
  if (!locks?.request) return Promise.resolve({ ok: true, release() {} });
  return new Promise((resolve) => {
    let released = false;
    let releaseFn = () => { released = true; };
    locks.request(RECORDING_LOCK_NAME, { ifAvailable: true }, (lock) => {
      if (!lock) {
        resolve({
          ok: false,
          message: 'Ya hay una grabación activa en otra pestaña de INTERZONE. Detén esa toma antes de grabar aquí.',
        });
        return;
      }
      return new Promise((holdDone) => {
        releaseFn = () => {
          if (!released) { released = true; holdDone(); }
        };
        if (released) holdDone();
        resolve({ ok: true, release: releaseFn });
      });
    }).catch(() => resolve({ ok: true, release() {} }));
  });
}

// Backend en memoria para pruebas deterministas (con simulación opcional de cuota máxima en bytes).
export function createMemoryAutosaveBackend({ quotaBytes = Infinity } = {}) {
  const stores = {
    [SNAPSHOT_STORE]: new Map(),
    [JOURNAL_STORE]: new Map(),
  };
  function approxBytes(val) {
    if (!val) return 0;
    if (val.buffer instanceof ArrayBuffer) return val.buffer.byteLength + 64;
    if (val.tracks) {
      let b = 128;
      const seen = new Set();
      const addBuf = (arr) => {
        if (arr?.buffer && !seen.has(arr.buffer)) {
          seen.add(arr.buffer);
          b += arr.byteLength;
        }
      };
      for (const buf of val.pcmPool || []) addBuf(buf);
      for (const t of val.tracks) {
        b += (t.events?.length || 0) * 24 + (t.chunks?.length || 0) * 16;
        for (const c of t.chunks || []) {
          addBuf(c.left);
          addBuf(c.right);
        }
      }
      return b;
    }
    return JSON.stringify(val).length * 2;
  }
  function usedBytes() {
    let sum = 0;
    for (const m of Object.values(stores)) {
      for (const v of m.values()) sum += approxBytes(v);
    }
    return sum;
  }
  return {
    async put(store, key, value) {
      const m = stores[store];
      const prev = m.has(key) ? approxBytes(m.get(key)) : 0;
      const next = approxBytes(value);
      if (usedBytes() - prev + next > quotaBytes) {
        const err = new Error('QuotaExceededError: almacenamiento local lleno.');
        err.name = 'QuotaExceededError';
        throw err;
      }
      m.set(key, structuredClone(value));
    },
    async get(store, key) {
      const v = stores[store].get(key);
      return v === undefined ? null : structuredClone(v);
    },
    async getAllEntries(store) {
      return [...stores[store].entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, value]) => ({ key, value: structuredClone(value) }));
    },
    async delete(store, key) {
      stores[store].delete(key);
    },
    async clear(store) {
      stores[store].clear();
    },
  };
}

function createIndexedDbBackend() {
  if (typeof indexedDB === 'undefined') return null;
  function openDb() {
    return new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE);
          if (!db.objectStoreNames.contains(JOURNAL_STORE)) db.createObjectStore(JOURNAL_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('No se pudo abrir IndexedDB.'));
      } catch (e) {
        reject(e);
      }
    });
  }
  return {
    async put(store, key, value, { replaceJournal = false } = {}) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        // La instantánea y la retirada del diario deben confirmarse o revertirse juntas.
        const stores = replaceJournal && store !== JOURNAL_STORE ? [store, JOURNAL_STORE] : store;
        const tx = db.transaction(stores, 'readwrite');
        try {
          if (replaceJournal) tx.objectStore(JOURNAL_STORE).clear();
          tx.objectStore(store).put(value, key);
        } catch (err) {
          tx.abort();
          db.close();
          reject(err);
          return;
        }
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { const err = tx.error || new Error('Error al escribir en IndexedDB.'); db.close(); reject(err); };
        tx.onabort = () => { const err = tx.error || new Error('Escritura abortada (cuota agotada).'); db.close(); reject(err); };
      });
    },
    async get(store, key) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const req = tx.objectStore(store).get(key);
        req.onsuccess = () => { db.close(); resolve(req.result ?? null); };
        req.onerror = () => { const err = tx.error || new Error('Error al leer IndexedDB.'); db.close(); reject(err); };
      });
    },
    async getAllEntries(store) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readonly');
        const os = tx.objectStore(store);
        const entries = [];
        const req = os.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (cursor) {
            entries.push({ key: String(cursor.key), value: cursor.value });
            cursor.continue();
          } else {
            db.close();
            resolve(entries);
          }
        };
        req.onerror = () => { const err = req.error || new Error('Error al recorrer diario IndexedDB.'); db.close(); reject(err); };
      });
    },
    async delete(store, key) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).delete(key);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { const err = tx.error || new Error('Error al borrar en IndexedDB.'); db.close(); reject(err); };
      });
    },
    async clear(store) {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).clear();
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { const err = tx.error || new Error('Error al limpiar IndexedDB.'); db.close(); reject(err); };
      });
    },
  };
}

const defaultBackend = createIndexedDbBackend();

function formatStorageError(err) {
  if (!err) return 'Error desconocido de almacenamiento local.';
  if (err.name === 'QuotaExceededError' || /quota/i.test(err.message || '')) {
    return 'Espacio de almacenamiento local agotado (QuotaExceeded). Exporta tu sesión .zone manualmente.';
  }
  return `No se pudo guardar en almacenamiento local: ${err.message || err}`;
}

async function replaceJournal(backend, store, key, value) {
  if (backend === defaultBackend) {
    return backend.put(store, key, value, { replaceJournal: true });
  }
  if (store === JOURNAL_STORE) await backend.clear(JOURNAL_STORE);
  await backend.put(store, key, value);
  if (store !== JOURNAL_STORE) await backend.clear(JOURNAL_STORE);
}

export async function saveAutosave(
  buffer,
  { backend = defaultBackend, onError = null, locks = defaultLocks, holdsRecordingLock = false } = {}
) {
  if (!backend) {
    onError?.('Almacenamiento local no disponible. Exporta tu sesión .zone.');
    return { ok: false, unavailable: true };
  }
  if (!holdsRecordingLock && await hasActiveRecordingLock({ locks })) {
    const message = 'Otra pestaña está grabando en vivo: autoguardado en pausa para proteger su diario.';
    onError?.(message);
    return { ok: false, locked: true, message };
  }
  try {
    const savedAt = Date.now();
    await replaceJournal(backend, SNAPSHOT_STORE, SNAPSHOT_KEY, { savedAt, buffer });
    return { ok: true, savedAt };
  } catch (err) {
    const message = formatStorageError(err);
    onError?.(message, err);
    return { ok: false, error: err, message };
  }
}

export async function loadAutosave({ backend = defaultBackend, onError = null } = {}) {
  if (!backend) return null;
  try {
    return await backend.get(SNAPSHOT_STORE, SNAPSHOT_KEY);
  } catch (err) {
    onError?.(formatStorageError(err), err);
    return null;
  }
}

export async function clearAutosave({ backend = defaultBackend } = {}) {
  if (!backend) return false;
  try {
    await backend.delete(SNAPSHOT_STORE, SNAPSHOT_KEY);
    await backend.clear(JOURNAL_STORE);
    return true;
  } catch {
    return false;
  }
}

// Diario incremental durante grabación activa: escribe únicamente deltas nuevos sin bloquear ni re-serializar todo.
export async function createLiveJournal(
  { bpm = 120, latencyMs = 0, instruments = [], tempos = [{ ms: 0, bpm: 120 }] } = {},
  { backend = defaultBackend, onError = null, locks = defaultLocks, holdsRecordingLock = false } = {}
) {
  const eventCursors = new Map();
  const chunkCursors = new Map();
  let seq = 0;
  let busy = false;

  const header = {
    active: true, startedAt: Date.now(), bpm, latencyMs,
    instruments: instruments.map(i => ({ ...i })), tempos: tempos.slice(),
  };
  let ready = false;
  async function initialize() {
    if (!backend) throw new Error('Almacenamiento local no disponible.');
    if (!holdsRecordingLock && await hasActiveRecordingLock({ locks })) {
      throw new Error('Ya hay una grabación activa en otra pestaña de INTERZONE.');
    }
    await replaceJournal(backend, JOURNAL_STORE, HEADER_KEY, header);
    ready = true;
  }
  try {
    await initialize();
  } catch (err) {
    onError?.(formatStorageError(err), err);
  }

  async function flush(take, elapsedMs) {
    if (!backend || !take || busy) return { ok: false, skipped: true };
    busy = true;
    try {
      if (!ready) await initialize();
      const trackDeltas = [];
      const pending = [];
      const pcmPool = [];
      const poolMap = new Map();
      const internBuffer = (arr) => {
        if (!arr) return -1;
        let idx = poolMap.get(arr);
        if (idx !== undefined) return idx;
        idx = pcmPool.length;
        pcmPool.push(Float32Array.from(arr));
        poolMap.set(arr, idx);
        return idx;
      };
      for (const tr of take.tracks || []) {
        const key = tr.instId || String(tr.index || 0);
        const eCur = eventCursors.get(key) || 0;
        const cCur = chunkCursors.get(key) || 0;
        const newEvents = tr.events.slice(eCur);
        const rawChunks = tr.chunks.slice(cCur);
        if (!newEvents.length && !rawChunks.length) continue;
        const clonedChunks = rawChunks.map((c) => {
          const ch = c.channels === 2 ? 2 : 1;
          const leftRef = internBuffer(c.left);
          const rightRef = ch === 2 && c.right ? internBuffer(c.right) : leftRef;
          return { leftRef, rightRef, channels: ch };
        });
        trackDeltas.push({
          instId: tr.instId,
          rate: tr.rate || take.rate || 48000,
          channels: tr.channels || 1,
          events: newEvents.map((e) => ({ ms: e.ms, bytes: e.bytes.slice() })),
          chunks: clonedChunks,
        });
        pending.push({ key, events: tr.events.length, chunks: tr.chunks.length });
      }
      const savedAt = Date.now();
      const deltaKey = `delta-${String(seq + 1).padStart(6, '0')}`;
      await backend.put(JOURNAL_STORE, deltaKey, {
        savedAt,
        elapsedMs: Math.max(20, elapsedMs || 0),
        tempos: (take.tempos || []).slice(),
        ...(pcmPool.length ? { pcmPool } : {}),
        tracks: trackDeltas,
      });
      // Solo confirmar el prefijo copiado: la captura sigue creciendo durante el await.
      for (const cursor of pending) {
        eventCursors.set(cursor.key, cursor.events);
        chunkCursors.set(cursor.key, cursor.chunks);
      }
      seq++;
      return { ok: true, savedAt, seq };
    } catch (err) {
      const message = formatStorageError(err);
      onError?.(message, err);
      return { ok: false, error: err, message };
    } finally {
      busy = false;
    }
  }

  async function clear() {
    if (!backend) return;
    try { await backend.clear(JOURNAL_STORE); } catch {}
  }

  return { flush, clear };
}

// Reconstruye una grabación interrumpida si el navegador se cerró a mitad de una toma.
export async function recoverInterruptedTake({ backend = defaultBackend, onError = null } = {}) {
  if (!backend) return null;
  try {
    const entries = await backend.getAllEntries(JOURNAL_STORE);
    if (!entries.length) return null;
    const headerEntry = entries.find((e) => e.key === HEADER_KEY);
    const header = headerEntry?.value;
    if (!header?.active || !Array.isArray(header.instruments) || !header.instruments.length) return null;

    const deltas = entries.filter((e) => e.key.startsWith('delta-')).map((e) => e.value);
    if (!deltas.length) return null;

    const tracks = makeTracks(header.instruments, () => 48000);
    const byId = new Map(tracks.map((t) => [t.instId, t]));
    let duration = 0;
    let tempos = header.tempos || [{ ms: 0, bpm: header.bpm || 120 }];
    let savedAt = header.startedAt || Date.now();
    let totalData = 0;

    for (const d of deltas) {
      if (d.elapsedMs > duration) duration = d.elapsedMs;
      if (d.savedAt > savedAt) savedAt = d.savedAt;
      if (Array.isArray(d.tempos) && d.tempos.length) tempos = d.tempos;
      const pool = Array.isArray(d.pcmPool) ? d.pcmPool.map((b) => new Float32Array(b)) : null;
      for (const td of d.tracks || []) {
        const tr = byId.get(td.instId);
        if (!tr) continue;
        if (td.rate) tr.rate = td.rate;
        if (td.channels) tr.channels = Math.max(tr.channels, td.channels);
        for (const ev of td.events || []) {
          tr.events.push(ev);
          totalData++;
          if (ev.ms > duration) duration = ev.ms + 20;
        }
        for (const ch of td.chunks || []) {
          const isStereo = ch.channels === 2;
          const left = pool && Number.isInteger(ch.leftRef) && pool[ch.leftRef]
            ? pool[ch.leftRef]
            : new Float32Array(ch.left);
          const right = isStereo
            ? (pool && Number.isInteger(ch.rightRef) && pool[ch.rightRef]
              ? pool[ch.rightRef]
              : (ch.right ? new Float32Array(ch.right) : left))
            : left;
          tr.chunks.push({ left, right, channels: isStereo ? 2 : 1 });
          totalData++;
        }
      }
    }

    for (const tr of tracks) {
      if (tr.chunks.length && tr.rate) {
        const frames = tr.chunks.reduce((n, c) => n + c.left.length, 0);
        const audioMs = (frames / tr.rate) * 1000;
        if (audioMs > duration) duration = audioMs;
      }
    }
    if (totalData === 0) return null;

    duration = Math.max(50, Math.round(duration));
    for (const tr of tracks) tr.duration = duration;
    const t0 = tracks[0];
    const take = {
      demo: false,
      done: true,
      recovered: true,
      duration,
      rate: t0?.rate || 48000,
      channels: t0?.channels || 1,
      tempos,
      tracks,
      events: t0?.events || [],
      chunks: t0?.chunks || [],
    };
    return {
      recoveredLive: true,
      savedAt,
      bpm: header.bpm || 120,
      latencyMs: header.latencyMs || 0,
      instruments: header.instruments,
      take,
      clips: makeClips(take),
    };
  } catch (err) {
    onError?.(formatStorageError(err), err);
    return null;
  }
}
