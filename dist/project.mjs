// Controlador puro del proyecto INTERZONE (sin DOM).
// Garantiza:
//  1) Identidad permanente por instId al eliminar o reordenar instrumentos (nunca mezcla grabaciones).
//  2) Preservación exacta de interfaces de audio/MIDI al restaurar sesiones (nunca sobrescribe NO_AUDIO ni deviceId).

import {
  MAX_INSTRUMENTS,
  NO_AUDIO,
  createInstrument,
  addInstrument,
  removeInstrument,
  reorderInstrument,
} from './instruments.mjs';
import {
  makeClips,
  createHistory,
  arrangedExport,
  exportTrackStem,
  clipInstId,
} from './clips.mjs';

export function createProject({ initialBpm = 120, initialLatencyMs = 0 } = {}) {
  let bpm = initialBpm;
  let latencyMs = initialLatencyMs;
  let instruments = addInstrument([], { name: 'Instrumento 01', audioDeviceId: '' });
  let saved = null;
  let hist = createHistory([]);
  let selected = null;

  function syncPrimaryTakeAliases() {
    if (!saved?.tracks) return;
    const t0 = saved.tracks[0];
    saved.events = t0?.events || [];
    saved.chunks = t0?.chunks || [];
    saved.channels = t0?.channels || 1;
    if (t0?.rate) saved.rate = t0.rate;
  }

  function addSlot(overrides = {}) {
    if (instruments.length >= MAX_INSTRUMENTS) return instruments;
    instruments = addInstrument(instruments, { latencyMs, ...overrides });
    return instruments;
  }

  // Elimina un instrumento por su ID permanente junto con sus clips asociados,
  // manteniendo intactas las grabaciones y clips de todos los demás instrumentos.
  function removeSlot(instId) {
    if (instruments.length <= 1) return false;
    if (!instruments.some((i) => i.id === instId)) return false;
    instruments = removeInstrument(instruments, instId);
    if (saved) {
      if (Array.isArray(saved.tracks)) {
        saved = {
          ...saved,
          tracks: saved.tracks.filter((tr) => tr.instId !== instId),
        };
        syncPrimaryTakeAliases();
      }
      const filteredClips = hist.present.filter((c) => clipInstId(c) !== instId);
      if (filteredClips.length !== hist.present.length) {
        hist.commit(filteredClips);
      }
      if (selected && !hist.present.some((c) => c.id === selected)) {
        selected = null;
      }
    }
    return true;
  }

  function reorderSlot(instId, delta) {
    const next = reorderInstrument(instruments, instId, delta);
    if (next === instruments) return false;
    instruments = next;
    return true;
  }

  function setTake(take, customClips = null) {
    saved = take;
    hist = createHistory(customClips && customClips.length ? customClips : (take ? makeClips(take) : []));
    selected = null;
  }

  function applySession(s) {
    if (Number.isFinite(s.bpm) && s.bpm >= 30 && s.bpm <= 300) bpm = s.bpm;
    if (Number.isFinite(s.latencyMs)) latencyMs = Math.max(-250, Math.min(250, s.latencyMs));
    if (Array.isArray(s.instruments) && s.instruments.length) {
      instruments = s.instruments.slice(0, MAX_INSTRUMENTS).map((raw, idx) => createInstrument(idx, raw));
    } else if (s.take?.tracks?.length) {
      instruments = s.take.tracks.slice(0, MAX_INSTRUMENTS).map((tr, idx) =>
        createInstrument(idx, {
          id: tr.instId || undefined,
          name: tr.name,
          color: tr.color,
          portId: tr.portId,
          midiChannel: tr.midiChannel,
          audioChannel: tr.audioChannel,
          latencyMs: tr.latencyMs ?? latencyMs,
          mute: tr.mute,
          solo: tr.solo,
          volume: tr.volume,
        })
      );
    }
    setTake(s.take || null, s.clips || []);
  }

  // Determina qué dispositivos de audio deben abrirse al iniciar o restaurar una sesión,
  // respetando estrictamente NO_AUDIO ('__none__') y los deviceId guardados en cada instrumento.
  function audioRequestsForStartup() {
    const seen = new Set();
    const requests = [];
    for (const inst of instruments) {
      if (inst.audioDeviceId === NO_AUDIO) continue;
      const key = inst.audioDeviceId ?? '';
      if (seen.has(key)) continue;
      seen.add(key);
      requests.push({ inst, deviceId: key });
    }
    return requests;
  }

  function exportMaster() {
    if (!saved) return {};
    return arrangedExport(saved, hist.present, instruments);
  }

  function exportStem(instIdOrIndex) {
    if (!saved) return {};
    return exportTrackStem(saved, hist.present, instIdOrIndex, instruments);
  }

  return {
    get bpm() { return bpm; },
    set bpm(v) { if (Number.isFinite(v) && v >= 30 && v <= 300) bpm = v; },
    get latencyMs() { return latencyMs; },
    set latencyMs(v) {
      if (Number.isFinite(v)) {
        latencyMs = Math.max(-250, Math.min(250, v));
        for (const i of instruments) i.latencyMs = latencyMs;
      }
    },
    get instruments() { return instruments; },
    set instruments(list) { instruments = list; },
    get saved() { return saved; },
    set saved(t) { saved = t; },
    get hist() { return hist; },
    set hist(h) { hist = h; },
    get selected() { return selected; },
    set selected(id) { selected = id; },
    addSlot,
    removeSlot,
    reorderSlot,
    setTake,
    applySession,
    audioRequestsForStartup,
    exportMaster,
    exportStem,
  };
}
