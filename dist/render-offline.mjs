// Render offline de la mezcla maestra (Reaper renderiza fuera del hilo de audio/UI).
// Núcleo puro y testeable; export-worker.mjs lo ejecuta en un Worker para no congelar la interfaz.
import { arrangedExport } from './clips.mjs';
import { wav, normalizePeak, peakOf } from './codec.mjs';

export function renderMaster({ take, clips, instruments = null, normalize = false, fadeMs = 5 }) {
  const mixed = arrangedExport(take, clips, instruments).audio;
  if (!mixed) return null;
  const peak = peakOf(mixed.chunks);
  // Sumar pistas puede superar 0 dBFS: se normaliza siempre en ese caso para no recortar en duro.
  const normalized = !!normalize || peak > 1;
  const chunks = normalized ? normalizePeak(mixed.chunks, -1) : mixed.chunks;
  const buffer = wav(chunks, mixed.rate, mixed.channels, fadeMs);
  return { buffer, peak, normalized, rate: mixed.rate, channels: mixed.channels };
}
