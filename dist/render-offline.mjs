// Render offline de mezcla maestra y stems individuales (fuera del hilo de audio/UI).
// Núcleo puro y testeable; export-worker.mjs lo ejecuta en un Worker para no congelar la interfaz.
import { arrangedExport, exportTrackStem } from './clips.mjs';
import { wav, normalizePeak, peakOf } from './codec.mjs';

function encodeRenderedAudio(audio, normalize) {
  if (!audio) return null;
  const peak = peakOf(audio.chunks);
  // Sumar pistas o capturar sobre 0 dBFS: se normaliza siempre en ese caso para no recortar en duro.
  const normalized = !!normalize || peak > 1;
  const chunks = normalized ? normalizePeak(audio.chunks, -1) : audio.chunks;
  // Los fades ya se aplicaron sobre los bordes reales de cada clip (no sobre el silencio inicial).
  const buffer = wav(chunks, audio.rate, audio.channels, 0);
  return { buffer, peak, normalized, rate: audio.rate, channels: audio.channels };
}

export function renderMaster({ take, clips, instruments = null, normalize = false, fadeMs = 5 }) {
  const mixed = arrangedExport(take, clips, instruments, { fadeMs }).audio;
  return encodeRenderedAudio(mixed, normalize);
}

export function renderStem({ take, clips, instId, instruments = null, normalize = false, fadeMs = 5 }) {
  const stem = exportTrackStem(take, clips, instId, instruments, { fadeMs }).audio;
  return encodeRenderedAudio(stem, normalize);
}
