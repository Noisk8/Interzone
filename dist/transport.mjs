// Motor de transporte musical unificado (24 PPQN).
// Módulo puro sin DOM: gobierna MIDI Clock, metrónomo, cuenta regresiva exacta y mapa de tempo.

export const PPQN = 24;
export const BEATS_PER_BAR = 4;

export function defaultClockMs(bpm) {
  return 60000 / (bpm * PPQN);
}

export function createTransport({
  clockMs = defaultClockMs,
  lookaheadMs = 70,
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
      if (midiClock) onMidiStart(nextMs);
      onScheduleZero(zeroMs);
    }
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
        if (tick === 0 && !scheduledZero) {
          scheduledZero = true;
          zeroMs = t;
          tempos = [{ ms: 0, bpm }];
          if (midiClock) onMidiStart(t);
          onScheduleZero(zeroMs);
        }
        if (midiClock) onMidiTick(t, tick);
        if (tick % PPQN === 0) {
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
      onCountInDone(zeroMs);
    }
    return active;
  }

  function stop(reason = 'Detenido') {
    if (!active) return;
    const wasMidi = midiClock;
    active = false;
    midiClock = false;
    if (wasMidi) onMidiStop(reason);
  }

  function inCountInAt(now = lastNow) {
    return active && countInBeats > 0 && (!scheduledZero || now < zeroMs);
  }

  return {
    start,
    advance,
    stop,
    setBpm,
    inCountInAt,
    get active() { return active; },
    get midiClock() { return midiClock; },
    get bpm() { return bpm; },
    get tick() { return tick; },
    get zeroMs() { return zeroMs; },
    get inCountIn() { return inCountInAt(lastNow); },
    get tempos() { return tempos.slice(); },
  };
}
