// Puente nativo zero-npm para INTERZONE Desktop (Tauri v2 + Rust midir / cpal / disco atómico).
// En navegador web permanece inactivo (active === false) sin alterar ninguna ruta Web MIDI / AudioWorklet / IndexedDB.

export const WEB_MAX_TAKE_MS = 300000;      // 5 min en RAM de navegador
export const DESKTOP_MAX_TAKE_MS = 3600000; // 60 min con streaming directo a disco en Desktop

function resolveTauriApi(win = globalThis) {
  if (!win || typeof win !== 'object') return null;
  const api = win.__TAURI__;
  if (api?.core?.invoke) {
    return {
      invoke: (cmd, args = {}) => api.core.invoke(cmd, args),
      listen: api.event?.listen ? (ev, fn) => api.event.listen(ev, fn) : async () => () => {},
    };
  }
  const internals = win.__TAURI_INTERNALS__;
  if (internals?.invoke) {
    return {
      invoke: (cmd, args = {}) => internals.invoke(cmd, args),
      listen: win.__TAURI_EVENT_PLUGIN_INTERNALS__?.listen
        ? (ev, fn) => win.__TAURI_EVENT_PLUGIN_INTERNALS__.listen(ev, fn)
        : async () => () => {},
    };
  }
  return null;
}

export function isDesktopRuntime(win = globalThis) {
  return resolveTauriApi(win) !== null;
}

export function createDesktopBridge(win = globalThis) {
  const tauri = resolveTauriApi(win);
  if (!tauri) {
    return {
      active: false,
      maxTakeMs: WEB_MAX_TAKE_MS,
      async dispose() {},
    };
  }

  const unlisteners = [];
  const midiInputs = new Map();
  const midiOutputs = new Map();
  const audioCaptures = new Map();
  let midiAccessObj = null;
  let listenersReady = null;

  async function ensureListeners() {
    if (listenersReady) return listenersReady;
    listenersReady = (async () => {
      unlisteners.push(
        await tauri.listen('iz://midi-in', (event) => {
          const p = event?.payload;
          if (!p || !Array.isArray(p.bytes)) return;
          const port = midiInputs.get(p.portId);
          if (port && typeof port.onmidimessage === 'function') {
            port.onmidimessage({
              data: Uint8Array.from(p.bytes),
              timeStamp: Number.isFinite(p.timeStampMs) ? p.timeStampMs : performance.now(),
            });
          }
        }),
        await tauri.listen('iz://midi-ports-changed', async () => {
          await syncMidiPorts();
          if (midiAccessObj && typeof midiAccessObj.onstatechange === 'function') {
            midiAccessObj.onstatechange();
          }
        }),
        await tauri.listen('iz://audio-meter', (event) => {
          const p = event?.payload;
          const entry = p && audioCaptures.get(p.deviceKey ?? '');
          if (entry) entry.onData({ peak: Number(p.peak) || 0, xruns: Number(p.xruns) || 0 });
        }),
        await tauri.listen('iz://audio-chunk', (event) => {
          const p = event?.payload;
          const entry = p && audioCaptures.get(p.deviceKey ?? '');
          if (!entry || !Array.isArray(p.left)) return;
          const left = Float32Array.from(p.left);
          const ch = p.channels === 2 && Array.isArray(p.right) ? 2 : 1;
          const right = ch === 2 ? Float32Array.from(p.right) : left;
          entry.onData({ id: p.id, channels: ch, left, right });
        }),
        await tauri.listen('iz://audio-stopped', (event) => {
          const p = event?.payload;
          const entry = p && audioCaptures.get(p.deviceKey ?? '');
          if (entry) entry.onData({ stop: true, id: p.id });
        }),
        await tauri.listen('iz://audio-error', (event) => {
          const p = event?.payload;
          const entry = p && audioCaptures.get(p.deviceKey ?? '');
          if (entry && entry.onEnded) entry.onEnded(p.message || 'Dispositivo desconectado');
        })
      );
    })();
    return listenersReady;
  }

  async function syncMidiPorts() {
    const res = await tauri.invoke('midi_list_ports');
    const seenIn = new Set();
    for (const raw of res?.inputs || []) {
      seenIn.add(raw.id);
      const prev = midiInputs.get(raw.id);
      if (prev) {
        prev.name = raw.name;
        prev.state = 'connected';
      } else {
        midiInputs.set(raw.id, {
          id: raw.id,
          name: raw.name,
          state: 'connected',
          onmidimessage: null,
          async open() {
            await tauri.invoke('midi_open_input', { portId: raw.id });
          },
        });
      }
    }
    for (const [id, port] of midiInputs) {
      if (!seenIn.has(id)) port.state = 'disconnected';
    }

    const seenOut = new Set();
    for (const raw of res?.outputs || []) {
      seenOut.add(raw.id);
      const prev = midiOutputs.get(raw.id);
      if (prev) {
        prev.name = raw.name;
        prev.state = 'connected';
      } else {
        midiOutputs.set(raw.id, {
          id: raw.id,
          name: raw.name,
          state: 'connected',
          async open() {
            await tauri.invoke('midi_open_output', { portId: raw.id });
          },
          clear() {},
          send(bytes) {
            void tauri.invoke('midi_send', { portId: raw.id, bytes: [...bytes] });
          },
        });
      }
    }
    for (const [id, port] of midiOutputs) {
      if (!seenOut.has(id)) port.state = 'disconnected';
    }
  }

  async function requestMIDIAccess() {
    await ensureListeners();
    await syncMidiPorts();
    if (!midiAccessObj) {
      midiAccessObj = {
        inputs: midiInputs,
        outputs: midiOutputs,
        onstatechange: null,
      };
    }
    return midiAccessObj;
  }

  async function startNativeClock({ bpm, outputIds }) {
    return tauri.invoke('midi_clock_start', { bpm: Number(bpm) || 120, outputIds: [...(outputIds || [])] });
  }

  async function setNativeClockBpm(bpm) {
    return tauri.invoke('midi_clock_set_bpm', { bpm: Number(bpm) || 120 });
  }

  async function stopNativeClock() {
    return tauri.invoke('midi_clock_stop');
  }

  async function sendNativePanic() {
    return tauri.invoke('midi_panic');
  }

  async function listAudioInputs() {
    await ensureListeners();
    const list = await tauri.invoke('audio_list_inputs');
    return Array.isArray(list) ? list : [];
  }

  async function openAudioCapture(deviceId, onData, { onEnded = null } = {}) {
    await ensureListeners();
    const key = deviceId || '';
    const info = await tauri.invoke('audio_open_input', { deviceId: key });
    const sampleRate = Number(info?.sampleRate) || 48000;
    const baseLatency = (Number(info?.baseLatencyMs) || 0) / 1000;

    async function startTake({ id, delayFrames = 0 }) {
      return tauri.invoke('audio_start_take', {
        deviceId: key,
        takeId: Number(id) || 0,
        delayFrames: Math.max(0, Math.floor(delayFrames || 0)),
      });
    }

    async function stopTake(id) {
      return tauri.invoke('audio_stop_take', { deviceId: key, takeId: Number(id) || 0 });
    }

    const cap = {
      key,
      label: info?.label || 'Interfaz nativa cpal',
      peak: 0,
      stopped: true,
      startTake,
      stopTake,
      stream: {
        getTracks() {
          return [{ stop() {} }];
        },
      },
      ctx: {
        sampleRate,
        baseLatency,
        async close() {
          audioCaptures.delete(key);
          await tauri.invoke('audio_close_input', { deviceId: key });
        },
      },
      node: {
        port: {
          postMessage(msg) {
            if (!msg) return;
            if (msg.cmd === 'start') void startTake({ id: msg.id, delayFrames: msg.delayFrames });
            else if (msg.cmd === 'stop') void stopTake(msg.id);
          },
        },
      },
    };
    audioCaptures.set(key, { cap, onData, onEnded });
    return cap;
  }

  async function saveNativeAutosave(arrayBuffer) {
    try {
      const bytes = Array.from(new Uint8Array(arrayBuffer));
      const res = await tauri.invoke('storage_autosave_write', { bytes });
      return { ok: true, savedAt: res?.savedAt || Date.now() };
    } catch (err) {
      return { ok: false, error: err, message: String(err?.message || err) };
    }
  }

  async function loadNativeAutosave() {
    const res = await tauri.invoke('storage_autosave_read');
    if (!res || !Array.isArray(res.bytes)) return null;
    return {
      savedAt: res.savedAt || Date.now(),
      buffer: Uint8Array.from(res.bytes).buffer,
    };
  }

  async function exportNativeFile({ data, defaultName, ext }) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    return tauri.invoke('storage_export_file', {
      defaultName,
      ext,
      bytes: Array.from(u8),
    });
  }

  async function dispose() {
    while (unlisteners.length) {
      const off = unlisteners.pop();
      if (typeof off === 'function') off();
    }
    audioCaptures.clear();
    listenersReady = null;
  }

  return {
    active: true,
    maxTakeMs: DESKTOP_MAX_TAKE_MS,
    requestMIDIAccess,
    startNativeClock,
    setNativeClockBpm,
    stopNativeClock,
    sendNativePanic,
    listAudioInputs,
    openAudioCapture,
    saveNativeAutosave,
    loadNativeAutosave,
    exportNativeFile,
    dispose,
  };
}
