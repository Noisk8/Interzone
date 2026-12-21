// Vista del Rack Multi-Instrumento (tarjetas de MIDIs activos, mezcla por canal y stems).
import { MAX_INSTRUMENTS, NO_AUDIO, ANY_MIDI_PORT, trackLabels } from './instruments.mjs';

export function renderInstrumentRack({
  container,
  countEl,
  addBtn,
  instruments,
  isRecording,
  midiPorts,
  audioOptions,
  getTrackSource,
  now = 0,
  onRename,
  onToggleArm,
  onToggleMute,
  onToggleSolo,
  onMoveOrder,
  onRemove,
  onChangeMidiPort,
  onChangeMidiChannel,
  onChangeAudioDevice,
  onChangeAudioChannel,
  onChangeVolume,
  onExportStem,
}) {
  if (!container) return;
  if (countEl) countEl.textContent = `${instruments.length}/${MAX_INSTRUMENTS}`;
  if (addBtn) addBtn.disabled = isRecording || instruments.length >= MAX_INSTRUMENTS;

  container.replaceChildren(
    ...instruments.map((inst, idx) => {
      const labels = trackLabels(idx);
      const card = document.createElement('div');
      card.className = 'inst-card';
      card.dataset.instId = inst.id;
      card.style.setProperty('--inst-color', inst.color);

      const head = document.createElement('div');
      head.className = 'inst-head';
      const led = document.createElement('span');
      led.className = 'inst-led' + (now - inst.lastActive < 350 ? ' on' : '');
      led.title = 'Indicador de actividad MIDI en vivo';
      const tag = document.createElement('span');
      tag.className = 'inst-tag';
      tag.textContent = labels.num;
      const name = document.createElement('input');
      name.className = 'inst-name';
      name.value = inst.name;
      name.disabled = isRecording;
      name.setAttribute('aria-label', `Nombre del instrumento ${labels.num}`);
      name.oninput = () => onRename(inst, name.value);

      const armBtn = document.createElement('button');
      armBtn.type = 'button';
      armBtn.className = 'inst-mini arm' + (inst.armed !== false ? ' on' : '');
      armBtn.textContent = '●';
      armBtn.title = 'Armar pista para grabación';
      armBtn.disabled = isRecording;
      armBtn.onclick = () => onToggleArm(inst);

      const muteBtn = document.createElement('button');
      muteBtn.type = 'button';
      muteBtn.className = 'inst-mini mute' + (inst.mute ? ' on' : '');
      muteBtn.textContent = 'M';
      muteBtn.title = 'Silenciar pista (Mute)';
      muteBtn.onclick = () => onToggleMute(inst);

      const soloBtn = document.createElement('button');
      soloBtn.type = 'button';
      soloBtn.className = 'inst-mini solo' + (inst.solo ? ' on' : '');
      soloBtn.textContent = 'S';
      soloBtn.title = 'Aislar pista (Solo)';
      soloBtn.onclick = () => onToggleSolo(inst);

      head.append(led, tag, name, armBtn, muteBtn, soloBtn);
      if (instruments.length > 1) {
        if (idx > 0) {
          const up = document.createElement('button');
          up.type = 'button';
          up.className = 'inst-mini';
          up.textContent = '↑';
          up.title = 'Mover instrumento arriba';
          up.disabled = isRecording;
          up.onclick = () => onMoveOrder(inst.id, -1);
          head.append(up);
        }
        if (idx < instruments.length - 1) {
          const dn = document.createElement('button');
          dn.type = 'button';
          dn.className = 'inst-mini';
          dn.textContent = '↓';
          dn.title = 'Mover instrumento abajo';
          dn.disabled = isRecording;
          dn.onclick = () => onMoveOrder(inst.id, 1);
          head.append(dn);
        }
        const del = document.createElement('button');
        del.className = 'inst-del';
        del.type = 'button';
        del.textContent = '×';
        del.title = 'Quitar instrumento';
        del.disabled = isRecording;
        del.onclick = () => onRemove(inst);
        head.append(del);
      }

      const midiRow = document.createElement('div');
      midiRow.className = 'inst-grid';
      const midiLbl = document.createElement('label');
      midiLbl.textContent = `${labels.midi} · Entrada`;
      const mSel = document.createElement('select');
      mSel.disabled = isRecording;
      mSel.append(new Option('Sin asignar', ''), new Option('Todas (*)', ANY_MIDI_PORT));
      for (const o of midiPorts) mSel.append(new Option(o.name, o.id));
      if (inst.portId && ![...mSel.options].some((o) => o.value === inst.portId)) {
        mSel.append(new Option(`(Desconectado) ${inst.portId}`, inst.portId));
      }
      mSel.value = inst.portId || '';
      mSel.onchange = () => onChangeMidiPort(inst, mSel.value, idx);
      midiLbl.append(mSel);

      const chLbl = document.createElement('label');
      chLbl.textContent = 'Canal';
      const chSel = document.createElement('select');
      chSel.disabled = isRecording;
      chSel.append(new Option('Todos', '0'));
      for (let c = 1; c <= 16; c++) chSel.append(new Option('Ch ' + c, String(c)));
      chSel.value = String(inst.midiChannel || 0);
      chSel.onchange = () => onChangeMidiChannel(inst, Number(chSel.value) || 0);
      chLbl.append(chSel);
      midiRow.append(midiLbl, chLbl);

      const audRow = document.createElement('div');
      audRow.className = 'inst-grid';
      const audLbl = document.createElement('label');
      audLbl.textContent = `${labels.audio} · Interfaz`;
      const aSel = document.createElement('select');
      aSel.disabled = isRecording;
      for (const o of audioOptions) aSel.append(new Option(o.name, o.id));
      if (inst.audioDeviceId && inst.audioDeviceId !== NO_AUDIO && ![...aSel.options].some((o) => o.value === inst.audioDeviceId)) {
        aSel.append(new Option('Dispositivo guardado', inst.audioDeviceId));
      }
      aSel.value = inst.audioDeviceId ?? '';
      aSel.onchange = () => onChangeAudioDevice(inst, aSel.value);
      audLbl.append(aSel);

      const modeLbl = document.createElement('label');
      modeLbl.textContent = 'Entrada';
      const modeSel = document.createElement('select');
      modeSel.disabled = isRecording || inst.audioDeviceId === NO_AUDIO;
      modeSel.append(new Option('L+R Est', 'stereo'), new Option('Canal L', 'left'), new Option('Canal R', 'right'));
      modeSel.value = inst.audioChannel || 'stereo';
      modeSel.onchange = () => onChangeAudioChannel(inst, modeSel.value);
      modeLbl.append(modeSel);
      audRow.append(audLbl, modeLbl);

      const foot = document.createElement('div');
      foot.className = 'inst-foot';
      const volWrap = document.createElement('label');
      volWrap.className = 'inst-vol';
      volWrap.title = 'Volumen de mezcla de la pista';
      volWrap.textContent = 'VOL';
      const vol = document.createElement('input');
      vol.type = 'range';
      vol.min = '0';
      vol.max = '1.5';
      vol.step = '0.05';
      vol.value = String(inst.volume ?? 1);
      vol.onchange = () => onChangeVolume(inst, Number(vol.value));
      volWrap.append(vol);

      const stems = document.createElement('div');
      stems.className = 'inst-stems';
      const trSrc = getTrackSource(inst.id, idx);
      const bMid = document.createElement('button');
      bMid.type = 'button';
      bMid.className = 'inst-mini';
      bMid.textContent = '↓MID';
      bMid.title = `Exportar MIDI de ${inst.name}`;
      bMid.disabled = isRecording || !trSrc?.events?.length;
      bMid.onclick = () => onExportStem(inst.id, 'mid');
      const bWav = document.createElement('button');
      bWav.type = 'button';
      bWav.className = 'inst-mini';
      bWav.textContent = '↓WAV';
      bWav.title = `Exportar WAV de ${inst.name}`;
      bWav.disabled = isRecording || !trSrc?.chunks?.length;
      bWav.onclick = () => onExportStem(inst.id, 'wav');
      stems.append(bMid, bWav);
      foot.append(volWrap, stems);

      const act = document.createElement('div');
      act.className = 'inst-activity' + (now - inst.lastActive < 1500 ? ' live' : '');
      act.textContent = inst.lastMsg || 'Sin actividad MIDI';

      card.append(head, midiRow, audRow, foot, act);
      return card;
    })
  );
}
