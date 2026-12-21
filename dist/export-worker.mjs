// Worker de render offline: recibe un trabajo, devuelve el WAV como ArrayBuffer transferible.
import { renderMaster } from './render-offline.mjs';

export function handleRenderMessage(data) {
  try {
    const r = renderMaster(data.job);
    if (!r) return { reply: { id: data.id, ok: true, empty: true }, transfer: [] };
    return {
      reply: { id: data.id, ok: true, buffer: r.buffer, peak: r.peak, normalized: r.normalized },
      transfer: [r.buffer],
    };
  } catch (err) {
    return { reply: { id: data.id, ok: false, error: String(err?.message || err) }, transfer: [] };
  }
}

if (typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = (e) => {
    const { reply, transfer } = handleRenderMessage(e.data);
    self.postMessage(reply, transfer);
  };
}
