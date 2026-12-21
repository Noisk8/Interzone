// Latido del planificador en un Worker dedicado.
// Los temporizadores del hilo principal se retrasan con el DOM ocupado y se estrangulan en pestañas
// en segundo plano; un Worker corrige la deriva con performance.now() y no depende del repintado.
// Si no hay Worker (tests, entornos restringidos) cae a setInterval sin cambiar el contrato.

const WORKER_SRC = `
let t = null, iv = 12, exp = 0;
function step() {
  const now = performance.now();
  postMessage(now);
  exp += iv;
  if (exp < now - iv * 4) exp = now + iv;
  t = setTimeout(step, Math.max(0, exp - performance.now()));
}
self.onmessage = (e) => {
  const d = e.data;
  if (d.cmd === 'start') { clearTimeout(t); iv = d.ms; exp = performance.now() + iv; t = setTimeout(step, iv); }
  else if (d.cmd === 'stop') { clearTimeout(t); t = null; }
};
`;

function defaultWorkerFactory() {
  if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return null;
  const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
  const w = new Worker(url);
  w.__url = url;
  return w;
}

export function createHeartbeat({ intervalMs = 12, onTick, workerFactory = defaultWorkerFactory } = {}) {
  let worker = null;
  let timer = null;
  let running = false;

  function start() {
    if (running) return;
    running = true;
    try {
      worker = workerFactory ? workerFactory() : null;
    } catch {
      worker = null;
    }
    if (worker) {
      worker.onmessage = () => { if (running) onTick(); };
      worker.onerror = () => {
        // Si el Worker falla, degrada a setInterval en vez de dejar al reloj sin latido.
        try { worker.terminate?.(); } catch {}
        worker = null;
        if (running && timer === null) timer = setInterval(onTick, intervalMs);
      };
      worker.postMessage({ cmd: 'start', ms: intervalMs });
    } else {
      timer = setInterval(onTick, intervalMs);
    }
  }

  function stop() {
    running = false;
    if (worker) {
      try { worker.postMessage({ cmd: 'stop' }); worker.terminate?.(); } catch {}
      if (worker.__url) { try { URL.revokeObjectURL(worker.__url); } catch {} }
      worker = null;
    }
    if (timer !== null) { clearInterval(timer); timer = null; }
  }

  return {
    start,
    stop,
    get running() { return running; },
    get usingWorker() { return !!worker; },
  };
}
