// Modelo puro de instrumentos multipista (hasta 10) con identidad permanente (instId)
// y buffers de audio compartidos sin copias innecesarias.

export const MAX_INSTRUMENTS = 10;
export const NO_AUDIO = '__none__';
export const ANY_MIDI_PORT = '*';

export const INSTRUMENT_COLORS = [
  '#38bdf8', // 01 sky
  '#f43f5e', // 02 rose
  '#34d399', // 03 emerald
  '#fbbf24', // 04 amber
  '#a78bfa', // 05 violet
  '#fb923c', // 06 orange
  '#22d3ee', // 07 cyan
  '#e879f9', // 08 fuchsia
  '#a3e635', // 09 lime
  '#f87171', // 10 red
];

let seq = 0;
export function createInstrument(index, overrides = {}) {
  const n = index + 1;
  return {
    id: overrides.id ?? `inst-${Date.now().toString(36)}-${++seq}`,
    name: overrides.name ?? `Instrumento ${String(n).padStart(2, '0')}`,
    portId: overrides.portId ?? '',
    portName: overrides.portName ?? '',
    midiChannel: Number.isInteger(overrides.midiChannel) && overrides.midiChannel >= 0 && overrides.midiChannel <= 16
      ? overrides.midiChannel
      : 0,
    audioDeviceId: overrides.audioDeviceId ?? '',
    audioChannel: ['stereo', 'left', 'right'].includes(overrides.audioChannel) ? overrides.audioChannel : 'stereo',
    latencyMs: Number.isFinite(overrides.latencyMs) ? Math.max(-250, Math.min(250, overrides.latencyMs)) : 0,
    armed: overrides.armed !== undefined ? !!overrides.armed : true,
    mute: !!overrides.mute,
    solo: !!overrides.solo,
    volume: Number.isFinite(overrides.volume) ? Math.max(0, Math.min(1.5, overrides.volume)) : 1,
    color: overrides.color ?? INSTRUMENT_COLORS[index % INSTRUMENT_COLORS.length],
    lastActive: overrides.lastActive ?? 0,
  };
}

export function addInstrument(list, overrides = {}) {
  if (list.length >= MAX_INSTRUMENTS) return list;
  const used = new Set(list.map((i) => i.color));
  const color = overrides.color ?? INSTRUMENT_COLORS.find((c) => !used.has(c)) ?? INSTRUMENT_COLORS[list.length % INSTRUMENT_COLORS.length];
  let name = overrides.name;
  if (name === undefined) {
    const usedNames = new Set(list.map((i) => i.name));
    for (let k = 1; k <= MAX_INSTRUMENTS; k++) {
      const candidate = `Instrumento ${String(k).padStart(2, '0')}`;
      if (!usedNames.has(candidate)) { name = candidate; break; }
    }
  }
  return [...list, createInstrument(list.length, { ...overrides, ...(name ? { name } : {}), color })];
}

export function removeInstrument(list, id) {
  return list.filter((i) => i.id !== id);
}

// Reordena visualmente un instrumento (-1 arriba, +1 abajo) sin alterar su id permanente.
export function reorderInstrument(list, id, delta) {
  const idx = list.findIndex((i) => i.id === id);
  if (idx < 0) return list;
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= list.length) return list;
  const copy = list.slice();
  const [item] = copy.splice(idx, 1);
  copy.splice(nextIdx, 0, item);
  return copy;
}

export function colorForPort(list, portId) {
  if (!portId) return null;
  const hit = list.find((i) => i.portId === portId || i.portId === ANY_MIDI_PORT);
  return hit ? hit.color : null;
}

// Extrae TODOS los mensajes de voz de canal de un paquete USB/Web MIDI (soporta múltiples mensajes
// por paquete, Running Status y bytes Real-Time 0xF8..0xFF intercalados por secuenciadores hardware como X0X/303).
export function parseMidiPacket(data, prevStatus = 0) {
  if (!data || !data.length) return [];
  const out = [];
  let running = prevStatus >= 0x80 && prevStatus < 0xf0 ? prevStatus : 0;
  let i = 0;
  while (i < data.length) {
    const b = data[i] & 0xff;
    // Mensajes System Real-Time (1 byte: 0xF8 clock, 0xFA start, 0xFC stop, 0xFE active sensing) no rompen running status
    if (b >= 0xf8) { i++; continue; }
    // System Common / SysEx (0xF0..0xF7): limpia running status y avanza hasta el próximo status byte
    if (b >= 0xf0) {
      running = 0;
      i++;
      while (i < data.length && (data[i] & 0x80) === 0) i++;
      continue;
    }
    let status = running;
    if (b >= 0x80) {
      status = b;
      running = b;
      i++;
    }
    if (!status) { i++; continue; }
    // Salta posibles bytes Real-Time intercalados dentro de un mensaje
    const nextDataByte = () => {
      while (i < data.length && (data[i] & 0xff) >= 0xf8) i++;
      if (i >= data.length || (data[i] & 0x80) !== 0) return null;
      return data[i++] & 0x7f;
    };
    const type = status & 0xf0;
    const d1 = nextDataByte();
    if (d1 === null) continue;
    if (type === 0xc0 || type === 0xd0) {
      out.push([status, d1]);
    } else {
      const d2 = nextDataByte();
      if (d2 === null) continue;
      out.push([status, d1, d2]);
    }
  }
  return out;
}

export function normalizeMidiMessage(data) {
  const msgs = parseMidiPacket(data);
  return msgs[0] || null;
}

export function describeMidiMessage(bytes) {
  const norm = normalizeMidiMessage(bytes);
  if (!norm) return 'Actividad MIDI';
  const [s, d1, d2 = 0] = norm;
  const type = s & 0xf0;
  const ch = (s & 0x0f) + 1;
  if (type === 0x90 && d2 > 0) return `Nota ON · ${d1} (vel ${d2}) · ch ${ch}`;
  if (type === 0x80 || (type === 0x90 && d2 === 0)) return `Nota OFF · ${d1} · ch ${ch}`;
  if (type === 0xb0) {
    const label = d1 === 64 ? 'CC 64 Sustain' : d1 === 1 ? 'CC 1 Mod' : d1 === 74 ? 'CC 74 Cutoff' : `CC ${d1}`;
    return `${label} · ${d2} · ch ${ch}`;
  }
  if (type === 0xe0) {
    const bend = ((d2 << 7) | d1) - 8192;
    return `Pitch Bend · ${bend >= 0 ? '+' + bend : bend} · ch ${ch}`;
  }
  if (type === 0xd0) return `Aftertouch · ${d1} · ch ${ch}`;
  if (type === 0xa0) return `Poly AT · ${d1} (${d2}) · ch ${ch}`;
  if (type === 0xc0) return `Programa · ${d1} · ch ${ch}`;
  return `MIDI · ch ${ch}`;
}

export function matchesInstrumentMidi(inst, portId, statusByte) {
  if (!inst || !portId || !inst.portId) return false;
  if (inst.portId !== ANY_MIDI_PORT && inst.portId !== portId) return false;
  if (inst.midiChannel > 0 && ((statusByte & 0x0f) + 1) !== inst.midiChannel) return false;
  return true;
}

export function instrumentsForMidi(list, portId, statusByte = 0x90) {
  return list.filter((inst) => matchesInstrumentMidi(inst, portId, statusByte));
}

export function instrumentsForPort(list, portId) {
  return portId ? list.filter((i) => i.portId === portId || i.portId === ANY_MIDI_PORT) : [];
}

export function trackLabels(index) {
  const n = String(index + 1).padStart(2, '0');
  return { num: n, midi: `MIDI ${n}`, audio: `AUDIO ${n}` };
}

// Vista zero-copy sobre buffers PCM inmutables: evita duplicar memoria cuando varias pistas comparten interfaz.
export function pickChannel(chunk, mode = 'stereo') {
  if (mode === 'left') {
    return { left: chunk.left, right: chunk.left, channels: 1 };
  }
  if (mode === 'right') {
    const src = chunk.right || chunk.left;
    return { left: src, right: src, channels: 1 };
  }
  return {
    left: chunk.left,
    right: chunk.right || chunk.left,
    channels: chunk.channels === 2 ? 2 : 1,
  };
}

export function makeTracks(list, rateFor = () => undefined) {
  return list.map((inst, index) => {
    const armed = inst.armed !== false;
    const rawKey = !armed || inst.audioDeviceId === NO_AUDIO ? null : (inst.audioDeviceId || '');
    const rate = rawKey === null ? undefined : rateFor(rawKey);
    return {
      index,
      instId: inst.id,
      name: inst.name,
      color: inst.color,
      armed,
      portId: armed ? inst.portId : '',
      midiChannel: inst.midiChannel || 0,
      deviceKey: rate === undefined ? null : rawKey,
      audioChannel: inst.audioChannel || 'stereo',
      latencyMs: Number.isFinite(inst.latencyMs) ? inst.latencyMs : 0,
      mute: !!inst.mute,
      solo: !!inst.solo,
      volume: Number.isFinite(inst.volume) ? inst.volume : 1,
      events: [],
      chunks: [],
      channels: 1,
      rate,
    };
  });
}

// Ignora eventos anteriores al instante cero (ms < 0), evitando notas prematuras durante la cuenta regresiva.
export function routeMidiEvent(tracks, portId, ms, rawBytes, limit = 100000) {
  if (!Number.isFinite(ms) || ms < 0) return 0;
  const bytes = normalizeMidiMessage(rawBytes);
  if (!bytes) return 0;
  let count = 0;
  for (const t of tracks) {
    if (t.armed === false) continue;
    if (!matchesInstrumentMidi(t, portId, bytes[0])) continue;
    if (t.events.length < limit) {
      t.events.push({ ms, bytes });
      count++;
    }
  }
  return count;
}

export function routeAudioChunk(tracks, deviceKey, chunk, onChunk = null) {
  let count = 0;
  for (const t of tracks) {
    if (t.armed === false) continue;
    if (t.deviceKey !== null && t.deviceKey === deviceKey) {
      const c = pickChannel(chunk, t.audioChannel);
      t.chunks.push(c);
      t.channels = Math.max(t.channels, c.channels);
      if (onChunk) onChunk(t, c);
      count++;
    }
  }
  return count;
}

// Calcula frames exactos de espera hasta el instante musical zeroMs sin descartar latencyMs de forma destructiva.
export function captureDelayFrames(startZeroMs, nowMs, sampleRate) {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return 0;
  const waitMs = Math.max(0, (Number.isFinite(startZeroMs) ? startZeroMs : 0) - (Number.isFinite(nowMs) ? nowMs : 0));
  return Math.round((waitMs * sampleRate) / 1000);
}

export function panicMessages() {
  const msgs = [];
  for (let ch = 0; ch < 16; ch++) {
    msgs.push([0xb0 | ch, 120, 0], [0xb0 | ch, 123, 0]);
  }
  return msgs;
}
