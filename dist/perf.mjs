// Instrumentación y gobierno de rendimiento (inspirado en el "Performance Meter" de Reaper y
// en el búfer anticipativo): mide jitter real del planificador, coste de frame, memoria y xruns,
// y adapta el lookahead del reloj MIDI cuando el hilo principal se carga.

export function createRing(size = 240) {
  const buf = new Float64Array(size);
  let n = 0;
  let head = 0;
  return {
    push(v) {
      buf[head] = v;
      head = (head + 1) % size;
      if (n < size) n++;
    },
    values() { return Array.from(buf.subarray(0, n)); },
    get length() { return n; },
    clear() { n = 0; head = 0; },
  };
}

export function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function createPerfMonitor({ size = 240 } = {}) {
  const rings = new Map();
  const ring = (name) => {
    let r = rings.get(name);
    if (!r) { r = createRing(size); rings.set(name, r); }
    return r;
  };
  return {
    record(name, value) {
      if (Number.isFinite(value)) ring(name).push(value);
    },
    stats(name) {
      const r = rings.get(name);
      if (!r || !r.length) return { n: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0 };
      const v = r.values().sort((a, b) => a - b);
      let sum = 0;
      for (const x of v) sum += x;
      return {
        n: v.length,
        mean: sum / v.length,
        p50: percentile(v, 50),
        p95: percentile(v, 95),
        p99: percentile(v, 99),
        max: v[v.length - 1],
      };
    },
    reset(name) { if (name) rings.get(name)?.clear(); else for (const r of rings.values()) r.clear(); },
  };
}

// Lookahead (ms) necesario para que el reloj MIDI no se quede sin mensajes programados aunque el hilo
// principal se retrase. Sube de inmediato; baja despacio (histéresis) para no oscilar.
export function adaptiveLookahead({ p99Lateness = 0, loopIntervalMs = 12, current = 70, min = 40, max = 250 } = {}) {
  const needed = Math.ceil((p99Lateness + loopIntervalMs) * 2.5 + 20);
  const target = Math.min(max, Math.max(min, needed));
  if (target > current) return target;
  if (target < current - 40) return Math.max(target, current - 10);
  return current;
}

// ---- Presupuesto de memoria (equivalente al "RAM mode" explícito de Ableton) ----
export function estimateTakeBytes(take) {
  if (!take) return 0;
  const seen = new Set();
  let bytes = 0;
  const add = (arr) => {
    if (arr && arr.buffer && !seen.has(arr.buffer)) {
      seen.add(arr.buffer);
      bytes += arr.byteLength;
    }
  };
  const addTrack = (tr) => {
    for (const c of tr.chunks || []) { add(c.left); add(c.right); }
    bytes += (tr.events?.length || 0) * 40;
  };
  if (Array.isArray(take.tracks) && take.tracks.length) take.tracks.forEach(addTrack);
  else addTrack(take);
  return bytes;
}

export function defaultBudgetBytes(deviceMemoryGB) {
  const mb = Number.isFinite(deviceMemoryGB) ? Math.min(2048, Math.max(512, deviceMemoryGB * 1024 * 0.25)) : 1024;
  return Math.round(mb * 1024 * 1024);
}

export function memoryStatus(bytes, budget) {
  const ratio = budget > 0 ? bytes / budget : 0;
  return { bytes, budget, ratio, level: ratio >= 0.95 ? 'critical' : ratio >= 0.75 ? 'warn' : 'ok' };
}

export function fmtMB(bytes) {
  return (bytes / 1048576).toFixed(bytes >= 104857600 ? 0 : 1) + ' MB';
}

// ---- Gobernador de repintado: limita los fps de dibujo pesado ----
export function createPaintGovernor(minIntervalMs = 50) {
  let last = -Infinity;
  return {
    due(now) { return now - last >= minIntervalMs; },
    mark(now) { last = now; },
    set interval(v) { minIntervalMs = v; },
    get interval() { return minIntervalMs; },
  };
}
