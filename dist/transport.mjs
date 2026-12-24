// Motor de transporte musical unificado (24 PPQN).
// Módulo puro sin DOM: gobierna MIDI Clock, metrónomo, cuenta regresiva exacta y mapa de tempo.

export const PPQN = 24;
export const BEATS_PER_BAR = 4;

export function defaultClockMs(bpm) {
  return 60000 / (bpm * PPQN);
}

// Envía MIDI Stop (0xFC) de forma segura en navegadores sin MIDIOutput.clear() (como Chrome/Chromium),
// emitiendo 0xFC inmediato y un 0xFC final tras vaciar la cola lookahead (70 ms) de pulsos 0xF8 pendientes.
export function sendMidiStop(outputs, now = 0, lookaheadMs = 70) {
  let sent = 0;
  for (const p of outputs || []) {
    if (!p) continue;
    try { if (typeof p.clear === 'function') p.clear(); } catch {}
    try {
      p.send([0xfc]);
      if (Number.isFinite(now) && now > 0) {
        p.send([0xfc], now + lookaheadMs + 12);
      }
      sent++;
    } catch {}
  }
  return sent;
}

// Detecta mensaje MIDI Stop (0xFC) o MMC Stop (F0 7F id 06 01 F7) enviado desde el botón Stop físico de un controlador.
export function isHardwareStopMessage(raw) {
  if (!raw || !raw.length) return false;
  for (let i = 0; i < raw.length; i++) {
    if ((raw[i] & 0xff) === 0xfc) return true;
    if (
      i + 5 < raw.length &&
      (raw[i] & 0xff) === 0xf0 &&
      (raw[i + 1] & 0xff) === 0x7f &&
      (raw[i + 3] & 0xff) === 0x06 &&
      (raw[i + 4] & 0xff) === 0x01 &&
      (raw[i + 5] & 0xff) === 0xf7
    ) {
      return true;
    }
  }
  return false;
}

export function createTransport({
  clockMs = defaultClockMs,
  lookaheadMs: initialLookaheadMs = 70,
  maxDriftMs = 24,
  onMidiStart = () => {},
  onMidiTick = () => {},
  onMidiStop = () => {},
  onBeat = () => {},
  onCountIn = () => {},
  onScheduleZero = () => {}, // Se emite dentro de la ventana lookahead con el timestamp futuro exacto zeroMs
  onCountInDone = () => {},  // Se emite únicamente cuando el reloj alcanza now >= zeroMs (sin adelanto de 70 ms)
  onDrift = () => {},
} = {}) {
  let lookaheadMs = initialLookaheadMs;
  let active = false;
  let midiClock = false;
  let bpm = 120;
  let tick = 0;
  let segOriginMs = 0;
  let segTicks = 0;
  let nextMs = 0;
  let zeroMs = 0;
  let lastNow = 0;
  let countInBeats = 0;
  let scheduledZero = false;
  let crossedZero = false;
  let tempos = [{ ms: 0, bpm: 120 }];
  let cueBeats = 0;
  let cueStartTick = 0;
  let cueZeroTick = 0;

  function clampBpm(v) {
    return Number.isFinite(v) && v >= 30 && v <= 300 ? v : bpm;
  }

  function start({
    now = 0,
    initialBpm = bpm,
    sendMidiClock = false,
    countIn = 0,
    leadMs = 20,
  } = {}) {
    bpm = clampBpm(initialBpm);
    lastNow = now;
    midiClock = !!sendMidiClock;
    countInBeats = Math.max(0, Math.floor(countIn));
    cueBeats = 0;
    cueStartTick = 0;
    cueZeroTick = 0;
    tick = -countInBeats * PPQN;
    segOriginMs = now + leadMs;
    segTicks = 0;
    nextMs = segOriginMs;
    const step = clockMs(bpm);
    zeroMs = nextMs + countInBeats * PPQN * step;
    scheduledZero = countInBeats === 0;
    crossedZero = countInBeats === 0;
    tempos = [{ ms: 0, bpm }];
    active = true;
    if (scheduledZero) {
      if (midiClock) onMidiStart(Math.max(now, zeroMs - 1));
      onScheduleZero(zeroMs);
    }
  }

  // Arma una cuenta regresiva cuantizada sobre un transporte/MIDI Clock ya activo sin interrumpir 0xF8 ni re-enviar 0xFA.
  function cueCountIn(beats = BEATS_PER_BAR) {
    const cleanBeats = Math.max(0, Math.floor(beats));
    if (!active || cleanBeats <= 0) return false;
    const alignTicks = cleanBeats >= BEATS_PER_BAR ? BEATS_PER_BAR * PPQN : PPQN;
    const baseTick = Math.max(0, tick);
    cueStartTick = Math.ceil(baseTick / alignTicks) * alignTicks;
    cueZeroTick = cueStartTick + cleanBeats * PPQN;
    cueBeats = cleanBeats;
    countInBeats = 0;
    scheduledZero = false;
    crossedZero = false;
    zeroMs = nextMs + (cueZeroTick - tick) * clockMs(bpm);
    return true;
  }

  function cancelCountIn() {
    if (cueBeats > 0) {
      cueBeats = 0;
      cueStartTick = 0;
      cueZeroTick = 0;
      scheduledZero = true;
      crossedZero = true;
      return true;
    }
    if (active && countInBeats > 0 && (!scheduledZero || lastNow < zeroMs)) {
      countInBeats = 0;
      scheduledZero = true;
      crossedZero = true;
      return true;
    }
    return false;
  }

  function setBpm(nextBpm, now = lastNow) {
    const clean = clampBpm(nextBpm);
    if (clean === bpm) return bpm;
    bpm = clean;
    if (active) {
      segOriginMs = nextMs;
      segTicks = 0;
      if (tick < 0) {
        zeroMs = nextMs + (-tick) * clockMs(bpm);
        tempos = [{ ms: 0, bpm }];
      } else if (cueBeats > 0 && !scheduledZero) {
        zeroMs = nextMs + (cueZeroTick - tick) * clockMs(bpm);
        tempos = [{ ms: 0, bpm }];
      } else {
        const rel = Math.max(0, now - zeroMs);
        tempos.push({ ms: rel, bpm });
      }
    }
    return bpm;
  }

  function advance(now) {
    if (!active) return false;
    lastNow = now;
    if (nextMs < now - maxDriftMs) {
      if (midiClock) {
        stop('Clock detenido: el navegador se retrasó. Vuelve a iniciar.');
        onDrift();
        return false;
      }
      nextMs = now;
      segOriginMs = now;
      segTicks = 0;
    }
    const horizon = now + lookaheadMs;
    while (active && nextMs <= horizon) {
      const t = nextMs;
      if (tick < 0) {
        if (tick % PPQN === 0) {
          const beatNum = countInBeats + tick / PPQN + 1;
          onCountIn(beatNum, countInBeats, beatNum === 1, t);
        }
      } else {
        if (cueBeats > 0) {
          if (tick >= cueStartTick && tick < cueZeroTick) {
            if ((tick - cueStartTick) % PPQN === 0) {
              const beatNum = (tick - cueStartTick) / PPQN + 1;
              onCountIn(beatNum, cueBeats, beatNum === 1, t);
            }
          } else if (tick === cueZeroTick && !scheduledZero) {
            scheduledZero = true;
            zeroMs = t;
            tempos = [{ ms: 0, bpm }];
            onScheduleZero(zeroMs);
          }
        } else if (tick === 0 && !scheduledZero) {
          scheduledZero = true;
          zeroMs = t;
          tempos = [{ ms: 0, bpm }];
          if (midiClock) onMidiStart(Math.max(now, t - 1));
          onScheduleZero(zeroMs);
        }
        if (midiClock) onMidiTick(t, tick);
        const inCueWindow = cueBeats > 0 && tick >= cueStartTick && tick < cueZeroTick;
        if (!inCueWindow && tick % PPQN === 0) {
          const beat = tick / PPQN;
          onBeat(beat, beat % BEATS_PER_BAR === 0, t);
        }
      }
      tick++;
      segTicks++;
      nextMs = segOriginMs + segTicks * clockMs(bpm);
    }
    // Activa el inicio real de cuenta regresiva únicamente cuando el tiempo actual llega a zeroMs
    if (active && scheduledZero && !crossedZero && now >= zeroMs) {
      crossedZero = true;
      cueBeats = 0;
      onCountInDone(zeroMs);
    }
    return active;
  }

  // Detiene únicamente el envío de MIDI Clock externo (emitiendo 0xFC) sin reiniciar la fase del metrónomo ni de una toma en curso.
  function disableMidiClock(reason = 'Detenido') {
    if (!active || !midiClock) return false;
    midiClock = false;
    onMidiStop(reason);
    return true;
  }

  function stop(reason = 'Detenido') {
    if (!active) return;
    const wasMidi = midiClock;
    active = false;
    midiClock = false;
    cueBeats = 0;
    if (wasMidi) onMidiStop(reason);
  }

  function inCountInAt(now = lastNow) {
    return active && (countInBeats > 0 || cueBeats > 0) && (!scheduledZero || now < zeroMs);
  }

  return {
    start,
    cueCountIn,
    cancelCountIn,
    disableMidiClock,
    advance,
    stop,
    setBpm,
    inCountInAt,
    setLookahead(ms) { if (Number.isFinite(ms)) lookaheadMs = Math.max(20, Math.min(400, ms)); return lookaheadMs; },
    get lookaheadMs() { return lookaheadMs; },
    get active() { return active; },
    get midiClock() { return midiClock; },
    get bpm() { return bpm; },
    get tick() { return tick; },
    get zeroMs() { return zeroMs; },
    get inCountIn() { return inCountInAt(lastNow); },
    get tempos() { return tempos.slice(); },
  };
}
