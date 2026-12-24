// Worker de render offline: recibe un trabajo (master o stem), devuelve el WAV como ArrayBuffer transferible.
import { renderMaster, renderStem } from './render-offline.mjs';

export function handleRenderMessage(data) {
  try {
    const job = data.job;
    const r = job && job.stemInstId !== undefined
      ? renderStem({ ...job, instId: job.stemInstId })
      : renderMaster(job);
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
