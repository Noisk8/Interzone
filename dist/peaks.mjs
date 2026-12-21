// Caché de picos multirresolución incremental (equivalente a los .reapeaks de Reaper).
// - append() es O(muestras nuevas): nunca recorre de nuevo el audio ya grabado.
// - view(maxPeaks) devuelve el nivel de detalle adecuado al zoom (mipmap), sin recalcular.

const BASE = 256; // frames por pico en el nivel 0 (~5,3 ms a 48 kHz)

export function createPeakCache(base = BASE) {
  let l0 = new Float32Array(2048);
  let n0 = 0;
  let acc = 0;
  let accN = 0;
  let frames = 0;
  const derived = []; // derived[k] = nivel k (k>=1): máximo de pares del nivel anterior

  function pushBase(v) {
    if (n0 === l0.length) {
      const grown = new Float32Array(l0.length * 2);
      grown.set(l0);
      l0 = grown;
    }
    l0[n0++] = v;
  }

  function append(left, right) {
    const r = right || left;
    const same = r === left;
    for (let i = 0; i < left.length; i++) {
      const a = left[i] < 0 ? -left[i] : left[i];
      let m = a;
      if (!same) {
        const b = r[i] < 0 ? -r[i] : r[i];
        if (b > m) m = b;
      }
      if (m > acc) acc = m;
      if (++accN === base) {
        pushBase(acc);
        acc = 0;
        accN = 0;
      }
    }
    frames += left.length;
  }

  function level(k) {
    if (k === 0) return { data: l0, n: n0 };
    let L = derived[k];
    const prev = level(k - 1);
    const target = prev.n >> 1;
    if (!L) L = derived[k] = { data: new Float32Array(Math.max(16, target + 16)), n: 0 };
    if (L.data.length < target) {
      const grown = new Float32Array(target * 2);
      grown.set(L.data);
      L.data = grown;
    }
    while (L.n < target) {
      const i = L.n * 2;
      const a = prev.data[i];
      const b = prev.data[i + 1];
      L.data[L.n++] = a > b ? a : b;
    }
    return L;
  }

  // Elige el nivel más fino con como máximo maxPeaks picos.
  function view(maxPeaks = 1024) {
    let k = 0;
    while (true) {
      const count = k === 0 ? n0 : n0 >> k;
      if (count <= maxPeaks || count <= 1) break;
      k++;
    }
    const L = level(k);
    const bucketFrames = base * Math.pow(2, k);
    return {
      peaks: L.data.subarray(0, L.n),
      frames: L.n * bucketFrames, // frames realmente cubiertos: el mapeo tiempo→índice es exacto
      bucketFrames,
      level: k,
    };
  }

  return {
    append,
    view,
    get frames() { return frames; },
    get baseCount() { return n0; },
  };
}

export function buildPeakCache(chunks, base = BASE) {
  const pc = createPeakCache(base);
  for (const c of chunks || []) pc.append(c.left, c.right);
  return pc;
}
