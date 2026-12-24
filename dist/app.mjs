import {midi} from './codec.mjs';
import {
 MAX_INSTRUMENTS,NO_AUDIO,ANY_MIDI_PORT,normalizeMidiMessage,parseMidiPacket,describeMidiMessage,
 instrumentsForMidi,instrumentsForPort,trackLabels,makeTracks,routeMidiEvent,routeAudioChunk,captureDelayFrames,panicMessages
} from './instruments.mjs';
import {createTransport,defaultClockMs,sendMidiStop,isHardwareStopMessage} from './transport.mjs';
import {tempoMap,noteSpans,demoTake} from './arrange.mjs';
import {
 moveClip,trimClip,nudgeClip,resetClip,fullSpans,clipSpans,arrangementEndMs,clipStartMs,
 clipEndMs,clipEndBeat,clipLength,replaceClip,fmtBeat,beatToPx,pxToBeat,clipIdFor,
 findClipForInstrument,trackSource
} from './clips.mjs';
import {serializeSession,parseSession} from './session.mjs';
import {saveAutosave,loadAutosave,createLiveJournal,recoverInterruptedTake,acquireRecordingLock} from './autosave.mjs';
import {createProject} from './project.mjs';
import {renderInstrumentRack} from './rack.mjs';
import {createPeakCache,buildPeakCache} from './peaks.mjs';
import {createPerfMonitor,adaptiveLookahead,estimateTakeBytes,defaultBudgetBytes,memoryStatus,fmtMB,createPaintGovernor} from './perf.mjs';
import {createHeartbeat} from './heartbeat.mjs';
import {renderMaster,renderStem} from './render-offline.mjs';
import {createDesktopBridge} from './desktop-bridge.mjs';

const $=id=>document.getElementById(id),ui=(id,fn)=>$(id)?.addEventListener('click',fn);
const status=(m,error=false)=>{$('status').textContent=m;$('status').className=error?'error':'';};
const mono=performance;
const desktop=createDesktopBridge();
const project=createProject({initialBpm:120,initialLatencyMs:0});

let engine,access,chosen=new Set(),uncheckedClockNames=new Set(),outputs=[],take=null,audio=null,audioBusy=false,activeRecLock=null;
function releaseRecordingLock(){if(activeRecLock){const l=activeRecLock;activeRecLock=null;l.release();}}
let unsavedChanges=false,autosaveTimer=null,liveFlushTimer=null;
// Una instantánea anterior nunca debe retirar el diario de una toma posterior.
let storageTail=Promise.resolve();
function queueStorage(operation){
 storageTail=storageTail.then(operation).catch(err=>onStorageFailure(err.message||String(err)));
}
const notifyTransport=m=>$('transport').textContent=m;

fetch('./clock.wasm')
 .then(r=>{if(!r.ok)throw Error(r.status);return r.arrayBuffer();})
 .then(b=>WebAssembly.instantiate(b))
 .then(o=>{engine=o.instance.exports;notifyTransport(desktop.active?'Detenido · motor Nativo Rust + WASM listo':'Detenido · motor WASM listo');})
 .catch(()=>status('No cargó el motor WASM. Abre la app desde localhost o HTTPS.',true));

function fmtClockTime(ts){
 return new Date(ts).toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
}
function onStorageFailure(msg){
 $('session-mode').textContent='Aviso: fallo de autoguardado local · Exporta .zone';
 status(msg,true);
}

// ---- Metrónomo Web Audio + Transporte Unificado (24 PPQN) ----
let clickCtx,metroOn=false,pendingTakeStart=false,lastClockStartMs=0;
function metroClick(accent,whenPerfMs=mono.now()){
 try{
  clickCtx||=new AudioContext();
  if(clickCtx.state==='suspended')void clickCtx.resume();
  const t=clickCtx.currentTime+Math.max(0,(whenPerfMs-mono.now())/1000);
  const osc=clickCtx.createOscillator(),g=clickCtx.createGain();
  osc.type='triangle';osc.frequency.setValueAtTime(accent?1100:780,t);
  g.gain.setValueAtTime(accent?.28:.16,t);g.gain.exponentialRampToValueAtTime(.0001,t+.025);
  osc.connect(g);g.connect(clickCtx.destination);osc.start(t);osc.stop(t+.03);
 }catch{}
}

// La cola Web MIDI sigue entregando pulsos aunque la UI deje de atender al Worker.
const midiReserveMs=180;
let queuedUntil=0;
const transport=createTransport({
 clockMs:b=>engine?engine.clock_ms(b):defaultClockMs(b),
 onMidiStart(t){queuedUntil=t;if(!desktop.active)for(const p of outputs)p.send([0xfa],t);},
 onMidiTick(t){queuedUntil=t;if(!desktop.active)for(const p of outputs)p.send([0xf8],t);},
 onMidiStop(reason){
  const now=mono.now();
  const drainMs=desktop.active?0:Math.max(transport.lookaheadMs,queuedUntil-now);
  if(desktop.active)void desktop.stopNativeClock();
  else sendMidiStop(outputs,now,drainMs);
  transport.setLookahead(70);
  outputs=[];$('stop').disabled=true;notifyTransport(reason);ports();
  // Respeta también los pulsos ya encolados antes de reducir la ventana adaptable.
  $('start').disabled=true;setTimeout(()=>{if(!transport.midiClock)$('start').disabled=false;},drainMs+50);
 },
 onCountIn(beatNum,total,accent,whenMs){
  $('take').textContent=`Cuenta regresiva: ${beatNum}/${total}`;
  metroClick(accent,whenMs);
 },
 onScheduleZero(zeroMs){
  // Pre-programa la captura AudioWorklet con compensación exacta de frames hasta zeroMs
  if(pendingTakeStart){pendingTakeStart=false;activateRecordingTake(zeroMs);}
 },
 onCountInDone(){
  if(take&&!take.done){
   project.saved=null;
   const nm=take.tracks.filter(t=>t.portId).length,na=take.tracks.filter(t=>t.deviceKey!==null).length;
   $('take').textContent=`Grabando ${nm} pista(s) MIDI y ${na} pista(s) de audio…`;
  }
 },
 onBeat(_beat,accent,whenMs){if(metroOn)metroClick(accent,whenMs);},
 onDrift(){if(!take)stopTransportLoop();}
});

// El Worker genera el latido; advance y send se ejecutan en el hilo principal.
const perf=createPerfMonitor();
let lastTickAt=0;
const heartbeat=createHeartbeat({
 intervalMs:12,
 onTick(){
  const now=mono.now();
  if(lastTickAt)perf.record('lateness',Math.max(0,now-lastTickAt-12));
  lastTickAt=now;
  try{if(!transport.advance(now)&&!take)stopTransportLoop();}
  catch(e){transport.stop('Clock detenido: '+e.message);if(!take)stopTransportLoop();}
 }
});
function ensureTransportLoop(){heartbeat.start();}
function stopTransportLoop(){heartbeat.stop();lastTickAt=0;}

ui('metro',()=>{
 metroOn=!metroOn;
 const b=$('metro');if(b){b.setAttribute('aria-pressed',String(metroOn));b.classList.toggle('primary',metroOn);}
 if(metroOn&&!transport.active&&!take){
  applyTempo();transport.start({now:mono.now(),initialBpm:project.bpm,sendMidiClock:false,countIn:0});ensureTransportLoop();
 }else if(!metroOn&&transport.active&&!transport.midiClock&&!take&&!pendingTakeStart){
  transport.stop('Detenido');stopTransportLoop();
 }
});

function applyTempo(){
 const v=$('bpm').valueAsNumber;
 if(!Number.isFinite(v)||v<30||v>300){$('bpm').value=project.bpm;return;}
 if(v!==project.bpm){
  const now=mono.now();project.bpm=v;transport.setBpm(v,now);
  if(desktop.active&&transport.midiClock)void desktop.setNativeClockBpm(v);
  if(take&&!take.done){
   if(now<take.zero)take.tempos=[{ms:0,bpm:v}];
   else take.tempos.push({ms:Math.max(0,now-take.zero),bpm:v});
  }
  scheduleAutosave();
 }
 if(transport.midiClock)notifyTransport(`Enviando clock · ${project.bpm} BPM → ${outputs.map(p=>(p.name||p.id).trim()).join(', ')}`);
}
$('bpm').onchange=applyTempo;
$('bpm').addEventListener('input',()=>{const v=$('bpm').valueAsNumber;if(Number.isFinite(v)&&v>=30&&v<=300)applyTempo();});
$('latency')?.addEventListener('change',()=>{
 const v=$('latency').valueAsNumber;
 project.latencyMs=Number.isFinite(v)?v:0;
 $('latency').value=project.latencyMs;
 invalidatePreview();scheduleAutosave();
});

function stopClock(m='Detenido'){
 if(!transport.midiClock)return;
 if(take||metroOn){transport.disableMidiClock(m);ensureTransportLoop();}
 else{transport.stop(m);stopTransportLoop();}
}

ui('start',async()=>{
 if(!engine){status('El motor WASM todavía no está disponible.',true);return;}
 if(!access)await detectMidi();
 if(!access){$('devices').open=true;status('Primero detecta los dispositivos MIDI.',true);return;}
 ports();
 outputs=[...access.outputs.values()].filter(p=>p.state==='connected'&&chosen.has(p.id));
 if(!outputs.length){$('devices').open=true;status('Selecciona al menos una salida de reloj en Dispositivos y ruteo.',true);return;}
 $('start').disabled=true;
 try{
  await Promise.all(outputs.map(p=>p.open()));
  if(document.hidden&&!desktop.active)throw Error('Mantén abierta la pestaña.');
  applyTempo();
  if(desktop.active)await desktop.startNativeClock({bpm:project.bpm,outputIds:outputs.map(p=>p.id)});
  transport.setLookahead(Math.max(midiReserveMs,transport.lookaheadMs));
  lastClockStartMs=mono.now();
  transport.start({now:lastClockStartMs,initialBpm:project.bpm,sendMidiClock:true,countIn:0,leadMs:desktop.active?0:20});
  ensureTransportLoop();$('stop').disabled=false;ports();
  const names=outputs.map(p=>(p.name||p.id).trim()).join(', ');
  notifyTransport(`Enviando clock${desktop.active?' nativo':''} · ${project.bpm} BPM → ${names}`);
  status(`Clock MIDI iniciado (${project.bpm} BPM) hacia: ${names}`);
  transport.advance(mono.now());
 }catch(e){
  if(desktop.active)void desktop.stopNativeClock();
  else sendMidiStop(outputs,mono.now(),transport.lookaheadMs);
  outputs=[];$('start').disabled=false;status(e.message,true);
 }
});
ui('stop',()=>stopClock());
ui('panic',async()=>{
 if(desktop.active){
  try{await desktop.sendNativePanic();status('Pánico MIDI nativo enviado (All Notes Off / All Sound Off en 16 canales).');}
  catch(e){status('Pánico MIDI: '+e.message,true);}
  return;
 }
 if(!access){status('No hay salidas MIDI conectadas.',true);return;}
 const outs=[...access.outputs.values()].filter(p=>p.state==='connected');
 if(!outs.length){status('No se detectan salidas MIDI para enviar Pánico.',true);return;}
 const msgs=panicMessages();
 let failed=0;
 for(const p of outs){try{await p.open();for(const m of msgs)p.send(m);}catch{failed++;}}
 status(failed?`Pánico MIDI: ${failed} salida(s) no respondieron.`:'Pánico MIDI enviado (All Notes Off / All Sound Off en 16 canales).',!!failed);
});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&!desktop.active)stopClock('Clock detenido: la pestaña quedó en segundo plano.');});
// Cerrar/recargar la pestaña con el clock activo dejaba al hardware corriendo sin 0xFC: envía Stop siempre.
window.addEventListener('pagehide',()=>{if(transport.midiClock){const outs=outputs;outputs=[];sendMidiStop(outs,mono.now(),Math.max(transport.lookaheadMs,queuedUntil-mono.now()));if(desktop.active)void desktop.stopNativeClock();transport.stop('Detenido');}});

// ---- Dispositivos MIDI y Audio ----
const arrangement=$('arrangement'),viewport=document.querySelector('.viewport'),player=$('player');
let draft=null,snapOn=true,focusedTime=0,previewHref='',lastClip=null,lastDone=false,drawNeeded=true,clipped=false;
let previewEpoch=0,budgetWarned=false,lastTotalNotes=0,savedBytes=0,savedBytesFor=null;
const budgetBytes=defaultBudgetBytes(typeof navigator!=='undefined'?navigator.deviceMemory:undefined);
const paintGov=createPaintGovernor(50),uiGov=createPaintGovernor(50),perfGov=createPaintGovernor(500);
const tmapCache={key:'',map:null};
function cachedTempoMap(tempos){
 const last=tempos[tempos.length-1]||{ms:0,bpm:0};
 const key=tempos.length+':'+tempos[0]?.bpm+':'+last.ms+':'+last.bpm;
 if(tmapCache.key!==key){tmapCache.key=key;tmapCache.map=tempoMap(tempos);}
 return tmapCache.map;
}
let trackCaches=new Map(),dynamicRows=[];

function setMenu(menu,entries,blank){
 const keep=menu.value;
 menu.replaceChildren(...(blank!==null?[new Option(blank,'')]:[]),...entries.map(x=>new Option(x.name,x.id)));
 if([...menu.options].some(o=>o.value===keep))menu.value=keep;
}
function midiPortOptions(){
 return access?[...access.inputs.values()].filter(p=>p.state==='connected').map(p=>({id:p.id,name:p.name||'Entrada MIDI'})):[];
}
function pickPreferredPort(inputs,exclude=new Set()){
 const real=inputs.filter(p=>!/midi through/i.test(p.name||'')&&!exclude.has(p.id));
 return (real[0]||inputs.find(p=>!exclude.has(p.id)))?.id||'';
}

function ports(){
 if(!access)return;
 const inputs=[...access.inputs.values()].filter(p=>p.state==='connected');
 const outs=[...access.outputs.values()].filter(p=>p.state==='connected');
 const outIds=new Set(outs.map(o=>o.id));
 if(transport.midiClock&&outputs.some(p=>!outIds.has(p.id)))stopClock('Clock detenido: se desconectó una salida.');
 // Pre-marca automáticamente salidas hardware reales (no Midi Through) salvo que el usuario las haya desmarcado
 for(const p of outs){
  const nm=(p.name||p.id).trim();
  const isThrough=/midi through/i.test(nm);
  if(!isThrough&&!uncheckedClockNames.has(nm))chosen.add(p.id);
 }
 if(take&&!take.done){
  const activeIds=new Set(inputs.map(p=>p.id));
  if(take.tracks?.some(tr=>tr.portId&&tr.portId!==ANY_MIDI_PORT&&!activeIds.has(tr.portId))){
   status('Aviso: una entrada MIDI asignada se desconectó durante la toma.',true);
  }
 }
 // Re-vincula automáticamente por nombre si el ID de puerto ALSA/USB cambió al reconectar
 for(const inst of project.instruments){
  if(inst.portId&&inst.portId!==ANY_MIDI_PORT&&!inputs.some(p=>p.id===inst.portId)&&inst.portName){
   const byName=inputs.find(p=>(p.name||'').trim()===inst.portName.trim());
   if(byName)inst.portId=byName.id;
  }
  if(inst.portId&&inst.portId!==ANY_MIDI_PORT){
   const curPort=inputs.find(p=>p.id===inst.portId);
   if(curPort)inst.portName=(curPort.name||'').trim();
  }
 }
 const i0=project.instruments[0];
 if(i0&&!i0.portId&&inputs.length&&!project.saved){
  i0.portId=pickPreferredPort(inputs);
  i0.portName=(inputs.find(p=>p.id===i0.portId)?.name||'').trim();
 }
 setMenu($('input'),inputs.map(p=>({name:p.name||p.id,id:p.id})),'Sin entrada MIDI');
 if(i0?.portId&&[...$('input').options].some(o=>o.value===i0.portId))$('input').value=i0.portId;
 bindAll();
 $('ports').replaceChildren();
 if(!outs.length)$('ports').textContent='No se detectan salidas MIDI.';
 for(const p of outs){
  const nm=(p.name||p.id).trim();
  const label=document.createElement('label'),box=document.createElement('input');
  box.type='checkbox';box.checked=chosen.has(p.id);box.disabled=transport.midiClock;
  box.onchange=()=>{
   if(box.checked){chosen.add(p.id);uncheckedClockNames.delete(nm);}
   else{chosen.delete(p.id);uncheckedClockNames.add(nm);}
  };
  label.append(box,nm);$('ports').append(label);
 }
 renderInstruments();
}

const portRunningStatus=new Map();
function bindAll(){
 if(!access)return;
 for(const p of access.inputs.values()){
  if(p.state==='connected'){
   p.onmidimessage=e=>onMidi(p,e);
   try{void p.open();}catch{}
  }else{
   p.onmidimessage=null;
  }
 }
}

function onMidi(port,event){
 const raw=event.data;
 if(!raw||!raw.length)return;
 const now=mono.now();
 const portLabel=(port.name||'MIDI').trim();
 // Si el usuario pulsa STOP físicamente en el controlador (ej. SMK-37 Pro envía 0xFC), detiene el clock maestro
 if(transport.midiClock&&now-lastClockStartMs>250&&!/midi through/i.test(portLabel)&&isHardwareStopMessage(raw)){
  stopClock(`Clock detenido desde ${portLabel}`);
  status(`Stop MIDI recibido desde ${portLabel}: reloj externo detenido.`);
  return;
 }
 const msgs=parseMidiPacket(raw,portRunningStatus.get(port.id)||0);
 if(!msgs.length){
  // Detecta si el sintetizador/secuenciador (ej. X0X FM-1) solo está enviando MIDI Clock/Start/Stop sin notas
  const hasRealtime=[...raw].some(b=>b===0xf8||b===0xfa||b===0xfb||b===0xfc);
  if(hasRealtime){
   for(const inst of instrumentsForPort(project.instruments,port.id)){
    if(now-inst.lastActive>1500){
     const msg='Clock MIDI recibido (sin notas · revisa MIDI TX en el equipo)';
     inst.lastMsg=msg;
     const act=document.querySelector(`.inst-card[data-inst-id="${inst.id}"] .inst-activity`);
     if(act)act.textContent=msg;
    }
   }
  }
  return;
 }
 portRunningStatus.set(port.id,msgs[msgs.length-1][0]);

 for(const bytes of msgs){
  const summary=describeMidiMessage(bytes);
  const inCh=(bytes[0]&0x0f)+1;
  const hits=instrumentsForMidi(project.instruments,port.id,bytes[0]);
  for(const inst of hits){
   inst.lastActive=now;inst.lastMsg=summary;
   const card=document.querySelector(`.inst-card[data-inst-id="${inst.id}"]`);
   card?.querySelector('.inst-led')?.classList.add('on');
   const act=card?.querySelector('.inst-activity');if(act){act.textContent=summary;act.classList.add('live');}
  }
  // Si el puerto está asignado a un instrumento pero filtrando OTRO canal MIDI, avisa directamente en la tarjeta
  for(const inst of instrumentsForPort(project.instruments,port.id)){
   if(inst.midiChannel>0&&inst.midiChannel!==inCh){
    const warn=`Señal en Ch ${inCh} (tu filtro está en Ch ${inst.midiChannel})`;
    inst.lastMsg=warn;
    const act=document.querySelector(`.inst-card[data-inst-id="${inst.id}"] .inst-activity`);
    if(act){act.textContent=warn;act.classList.add('live');}
   }
  }
  $('message').textContent=(port.name||'MIDI').trim()+' · '+summary+(hits.length?' → '+hits.map(i=>i.name).join(', '):' · sin instrumento en ese canal');
  if(take&&!take.done){
   const rawTs=Number.isFinite(event.timeStamp)&&event.timeStamp>0&&Math.abs(event.timeStamp-now)<500?event.timeStamp:now;
   const relMs=rawTs-take.zero;
   if(routeMidiEvent(take.tracks,port.id,relMs,bytes)>0)drawNeeded=true;
  }
 }
}

$('input').onchange=()=>{
 if(take||!project.instruments[0])return;
 project.instruments[0].portId=$('input').value;bindAll();renderInstruments();scheduleAutosave();
};

async function detectMidi(){
 try{
  if(desktop.active){
   access??=await desktop.requestMIDIAccess();
   access.onstatechange=ports;ports();status('Motor MIDI nativo (Rust midir) conectado.');
   return;
  }
  if(!navigator.requestMIDIAccess)throw Error('Web MIDI no está disponible aquí. Prueba Chrome o Chromium de escritorio en HTTPS o localhost.');
  access??=await navigator.requestMIDIAccess({sysex:false});
  access.onstatechange=ports;ports();status('MIDI conectado al navegador.');
 }catch(e){status(e.message,true);}
}
ui('midi',detectMidi);

const captures=new Map(),opening=new Map();let audioDevices=[];
const capKey=id=>id||'';

async function refreshAudioDevices(){
 if(desktop.active){
  audioDevices=(await desktop.listAudioInputs()).map((d,i)=>({id:d.id,name:d.name||'Entrada nativa '+(i+1)}));
 }else{
  if(!navigator.mediaDevices?.enumerateDevices)return;
  audioDevices=(await navigator.mediaDevices.enumerateDevices()).filter(x=>x.kind==='audioinput').map((d,i)=>({id:d.deviceId,name:d.label||'Entrada '+(i+1)}));
 }
 setMenu($('device'),audioDevices,null);
 const k0=project.instruments[0]?.audioDeviceId;
 if(k0&&[...$('device').options].some(o=>o.value===k0))$('device').value=k0;
}

function onCapture(cap,data){
 if(data.xruns!==undefined)cap.xruns=data.xruns;
 if(data.peak!==undefined){
  cap.peak=data.peak;
  if(data.peak>=.99){clipped=true;const latch=$('clip-latch');if(latch)latch.hidden=false;}
  if(cap===audio){
   $('level').value=data.peak;const latch=$('clip-latch');if(latch)latch.hidden=!clipped;
   $('peak').textContent=data.peak<0.00001?(clipped?'Sin señal · saturación previa':'Sin señal'):(20*Math.log10(data.peak)).toFixed(1)+' dBFS'+(clipped?' · saturación':'');
  }
 }
 if(!take||data.id!==take.zero)return;
 if(data.left){
  if(!desktop.active&&cap.node?.port){
   const supply=data.channels===2?[new ArrayBuffer(2048*4),new ArrayBuffer(2048*4)]:[new ArrayBuffer(2048*4)];
   cap.node.port.postMessage({cmd:'supply',buffers:supply},supply);
  }
  if(routeAudioChunk(take.tracks,cap.key,data,(t,c)=>{(t.peaks??=createPeakCache()).append(c.left,c.right);})>0)drawNeeded=true;
 }
 if(data.stop){cap.stopped=true;if(take.done&&take.caps.every(c=>c.stopped))finish();}
}

async function ensureCapture(id){
 const key=capKey(id);
 if(captures.has(key))return captures.get(key);
 if(opening.has(key))return opening.get(key);
 const p=(async()=>{
  if(desktop.active){
   let capRef=null;
   const cap=await desktop.openAudioCapture(id,data=>{if(capRef)onCapture(capRef,data);},{
    onEnded(msg){
     status('Se perdió la entrada de audio nativa: '+msg,true);
     captures.delete(key);if(audio===capRef)audio=null;if(take&&!take.done)end();
    }
   });
   capRef=cap;
   captures.set(key,cap);
   return cap;
  }
  if(!navigator.mediaDevices?.getUserMedia)throw Error('La captura de audio requiere HTTPS o localhost.');
  const stream=await navigator.mediaDevices.getUserMedia({
   audio:{...(id?{deviceId:{exact:id}}:{}),echoCancellation:false,autoGainControl:false,noiseSuppression:false,channelCount:{ideal:2}},video:false
  });
  let ctx;
  try{
   ctx=new AudioContext({latencyHint:'interactive'});try{await ctx.resume();}catch{}
   await ctx.audioWorklet.addModule('./capture.js');
   const node=new AudioWorkletNode(ctx,'pulso-capture',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]});
   const source=ctx.createMediaStreamSource(stream);source.connect(node);node.connect(ctx.destination);
   const track=stream.getAudioTracks()[0];
   const cap={key,ctx,stream,node,source,peak:0,stopped:true,label:track?.label||'Entrada activa'};
   node.port.onmessage=({data})=>onCapture(cap,data);
   track?.addEventListener('ended',()=>{
    status('Se perdió la entrada de audio: '+cap.label,true);
    captures.delete(key);if(audio===cap)audio=null;if(take&&!take.done)end();
   });
   captures.set(key,cap);return cap;
  }catch(e){stream.getTracks().forEach(t=>t.stop());if(ctx)void ctx.close();throw e;}
 })();
 opening.set(key,p);
 try{return await p;}finally{opening.delete(key);}
}

function closeUnusedCaptures(){
 if(take)return;
 const used=new Set(project.instruments.filter(i=>i.audioDeviceId!==NO_AUDIO).map(i=>capKey(i.audioDeviceId)));
 for(const [k,cap] of captures)if(!used.has(k)){cap.stream.getTracks().forEach(t=>t.stop());void cap.ctx.close();captures.delete(k);if(audio===cap)audio=null;}
}

async function setInstrumentAudio(inst,id,{silent=false}={}){
 if(take)return;
 inst.audioDeviceId=id;
 try{
  if(id!==NO_AUDIO){
   const cap=await ensureCapture(id);
   if(inst===project.instruments[0]||!audio){audio=cap;$('audioinfo').textContent=cap.label+' · '+cap.ctx.sampleRate+' Hz · búfer '+((cap.ctx.baseLatency||0)*1000).toFixed(1)+' ms';}
  }else if(inst===project.instruments[0])audio=null;
  await refreshAudioDevices();
  if(!silent)status(id===NO_AUDIO?`${inst.name}: sin captura de audio.`:`${inst.name}: audio listo (${captures.get(capKey(id))?.label||'interfaz activa'}).`);
 }catch(e){if(!silent)status(`Audio (${inst.name}): `+e.message,true);}
 closeUnusedCaptures();renderInstruments();
 if(!silent)scheduleAutosave();
}

async function openAudio(id){
 if(audioBusy||take||!project.instruments[0])return;
 audioBusy=true;$('audio').disabled=true;$('device').disabled=true;
 try{await setInstrumentAudio(project.instruments[0],id);}
 finally{audioBusy=false;$('audio').disabled=false;$('device').disabled=!audio;}
}
ui('audio',()=>openAudio($('device').value||''));
$('device').onchange=()=>openAudio($('device').value);

// ---- Grabación con inicio programado por frame y diario incremental en vivo ----
function startLiveAutosaveLoop(recording){
 stopLiveAutosaveLoop();
 let queued=false;
 liveFlushTimer=setInterval(()=>{
  if(queued||recording!==take||recording.done)return;
  queued=true;
  queueStorage(async()=>{
   try{
    if(recording!==take||recording.done)return;
    const res=await recording.journal.flush(recording,mono.now()-recording.zero);
    if(res.ok&&recording===take&&!recording.done)$('session-mode').textContent=`Grabación protegida · guardado ${fmtClockTime(res.savedAt)}`;
   }finally{queued=false;}
  });
 },2000);
}
function stopLiveAutosaveLoop(){if(liveFlushTimer!==null){clearInterval(liveFlushTimer);liveFlushTimer=null;}}

function activateRecordingTake(startZeroMs=mono.now()){
 resetPlayer();$('play').disabled=true;$('demo').disabled=true;
 const tracks=makeTracks(project.instruments,key=>captures.get(key)?.ctx.sampleRate);
 for(const tr of tracks)if(tr.portId&&tr.portId!==ANY_MIDI_PORT&&access?.inputs.get(tr.portId)?.state!=='connected')tr.portId='';
 const t0=tracks[0]||{events:[],chunks:[],channels:1,rate:audio?.ctx.sampleRate};
 take={
  zero:startZeroMs,tempos:[{ms:0,bpm:project.bpm}],tracks,
  events:t0.events,chunks:t0.chunks,channels:1,
  rate:t0.rate??tracks.find(t=>t.rate)?.rate??48000,done:false
 };
 // Hasta el pulso inicial la cuenta puede cancelarse sin sustituir la toma anterior.
 if(startZeroMs<=mono.now())project.saved=null;
 trackCaches.clear();
 take.caps=[...new Set(tracks.map(t=>t.deviceKey).filter(k=>k!==null))].map(k=>captures.get(k)).filter(Boolean);
 for(const c of take.caps)c.xrunBase=c.xruns||0;
 budgetWarned=false;
 for(const id of ['wav','mid','record','input','device','audio','midi'])$(id).disabled=true;
 const nm=tracks.filter(t=>t.portId).length,na=tracks.filter(t=>t.deviceKey!==null).length;
 $('end').disabled=false;
 const now=mono.now();
 if(startZeroMs<=now+5)$('take').textContent=`Grabando ${nm} pista(s) MIDI y ${na} pista(s) de audio…`;
 for(const c of take.caps){
  c.stopped=false;
  // Calcula frames exactos de espera hasta zeroMs; latencyMs se compensa una sola vez y sin pérdida en audioChunks
  const delayFrames=captureDelayFrames(startZeroMs,mono.now(),c.ctx.sampleRate);
  c.node.port.postMessage({cmd:'start',id:take.zero,delayFrames});
 }
 clearTimeout(autosaveTimer);
 const recording=take;
 const header={bpm:project.bpm,latencyMs:project.latencyMs,instruments:project.instruments.map(i=>({...i})),tempos:take.tempos.slice()};
 $('session-mode').textContent='Grabando · pendiente de autoguardado';
 queueStorage(async()=>{
  recording.journal=await createLiveJournal(header,{onError:onStorageFailure,holdsRecordingLock:true});
 });
 startLiveAutosaveLoop(recording);
 take.limit=setTimeout(end,desktop.maxTakeMs);
 renderInstruments();drawNeeded=true;
}

ui('record',async()=>{
 if(audioBusy||pendingTakeStart||take)return;
 if(project.saved&&!project.saved.demo&&!window.confirm('La toma anterior se reemplazará. ¿Ya descargaste o guardaste tu sesión .zone?'))return;
 const lock=await acquireRecordingLock();
 if(!lock.ok){status(lock.message,true);return;}
 activeRecLock=lock;
 for(const req of project.audioRequestsForStartup()){
  if(!captures.has(capKey(req.deviceId))){try{await ensureCapture(req.deviceId);}catch{}}
 }
 await refreshAudioDevices();
 const hasMidi=project.instruments.some(i=>i.armed!==false&&i.portId&&(i.portId===ANY_MIDI_PORT||access?.inputs.get(i.portId)?.state==='connected'));
 const hasAud=project.instruments.some(i=>i.armed!==false&&i.audioDeviceId!==NO_AUDIO&&captures.has(capKey(i.audioDeviceId)));
 if(!hasMidi&&!hasAud){releaseRecordingLock();$('devices').open=true;status('Asigna una entrada MIDI conectada o habilita audio en un instrumento armado.',true);return;}
 applyTempo();
 const countInBeats=$('countin')?.checked?4:0;
 if(countInBeats>0){
  pendingTakeStart=true;$('record').disabled=true;$('end').disabled=false;
  if(transport.active&&transport.midiClock){
   transport.cueCountIn(countInBeats);
  }else{
   transport.start({now:mono.now(),initialBpm:project.bpm,sendMidiClock:false,countIn:countInBeats,leadMs:20});
  }
  ensureTransportLoop();transport.advance(mono.now());
  return;
 }
 if(!transport.active){transport.start({now:mono.now(),initialBpm:project.bpm,sendMidiClock:false,countIn:0,leadMs:0});ensureTransportLoop();}
 activateRecordingTake(mono.now());
});

ui('end',end);
function end(){
 if(pendingTakeStart){
  pendingTakeStart=false;transport.cancelCountIn();releaseRecordingLock();
  if(!transport.midiClock&&!metroOn){transport.stop('Detenido');stopTransportLoop();}
  $('record').disabled=false;$('end').disabled=true;$('take').textContent='Grabación cancelada';return;
 }
 if(!take||take.done)return;
 stopLiveAutosaveLoop();
 if(take.zero>mono.now()){
  // Cancelada durante los últimos milisegundos previos al pulso 1
  transport.cancelCountIn();
  for(const c of take.caps){try{c.node.port.postMessage({cmd:'stop',id:take.zero});}catch{}}
  const cancelled=take;
  clearTimeout(cancelled.limit);
  queueStorage(()=>cancelled.journal?.clear());
  take=null;
  $('session-mode').textContent='Grabación cancelada';
  scheduleAutosave(true,{releaseLock:true});
  if(!transport.midiClock&&!metroOn){transport.stop('Detenido');stopTransportLoop();}
  for(const id of ['record','input','audio','midi','demo'])$(id).disabled=false;
  $('end').disabled=true;$('take').textContent='Grabación cancelada';renderInstruments();return;
 }
 take.done=true;take.duration=Math.max(20,mono.now()-take.zero);
 clearTimeout(take.limit);$('end').disabled=true;
 if(!transport.midiClock&&!metroOn){transport.stop('Detenido');stopTransportLoop();}
 if(take.caps.length){
  for(const c of take.caps)c.node.port.postMessage({cmd:'stop',id:take.zero});
  take.flush=setTimeout(()=>{status('El audio no confirmó el cierre; se guardan los bloques recibidos.',true);finish();},1500);
 }else finish();
}

function finish(){
 if(!take)return;
 clearTimeout(take.flush);stopLiveAutosaveLoop();
 const t0=take.tracks?.[0];
 if(t0){take.channels=t0.channels;take.rate=t0.rate??take.rate;take.events=t0.events;take.chunks=t0.chunks;}
 for(const tr of take.tracks||[])tr.duration=take.duration;
 const finished=take;finished.xruns=(finished.caps||[]).reduce((s,c)=>s+Math.max(0,(c.xruns||0)-(c.xrunBase||0)),0);take=null;unsavedChanges=true;
 for(const id of ['record','input','audio','midi','demo'])$(id).disabled=false;
 $('device').disabled=!audio;
 displayClip(finished);
 // Conserva también la cola final si la instantánea completa no cabe.
 queueStorage(async()=>{
  await finished.journal?.flush(finished,finished.duration);
  delete finished.journal;
 });
 scheduleAutosave(true,{releaseLock:true});
}

// ---- Exportación y Persistencia ----
function download(data,type,ext,suffix=''){
 const fileName='interzone-'+(suffix?suffix+'-':'')+new Date().toISOString().replace(/[:.]/g,'-')+'.'+ext;
 if(desktop.active){
  void desktop.exportNativeFile({data,defaultName:fileName,ext}).then(res=>{
   if(res?.path)status('Archivo guardado en disco: '+res.path);
  }).catch(err=>status('No se pudo guardar archivo en disco: '+(err?.message||err),true));
  return;
 }
 const href=URL.createObjectURL(new Blob([data],{type}));
 const a=document.createElement('a');
 a.href=href;a.download=fileName;
 a.click();setTimeout(()=>URL.revokeObjectURL(href),15000);
}
// Render offline: la mezcla se calcula en un Worker (Reaper/Ableton no bloquean la interfaz al renderizar).
function cloneableTake(t){
 const o={duration:t.duration,rate:t.rate,channels:t.channels,tempos:t.tempos,demo:t.demo,events:t.events,chunks:t.chunks};
 if(t.tracks)o.tracks=t.tracks.map(tr=>({instId:tr.instId,name:tr.name,rate:tr.rate,channels:tr.channels,events:tr.events,chunks:tr.chunks,mute:tr.mute,solo:tr.solo,volume:tr.volume,latencyMs:tr.latencyMs,audioChannel:tr.audioChannel,midiChannel:tr.midiChannel,portId:tr.portId}));
 return o;
}
function buildOfflineJob(normalize,extra={}){
 return {
  take:cloneableTake(project.saved),
  clips:project.hist.present,
  instruments:project.instruments.map(i=>({id:i.id,name:i.name,mute:i.mute,solo:i.solo,volume:i.volume,latencyMs:i.latencyMs})),
  normalize:!!normalize,
  ...extra
 };
}
function runOfflineWorker(job,inline){
 if(typeof Worker==='undefined')return Promise.resolve(inline());
 return new Promise((resolve,reject)=>{
  let w;
  try{w=new Worker(new URL('./export-worker.mjs',import.meta.url),{type:'module'});}
  catch{resolve(inline());return;}
  const fallback=()=>{w.terminate();try{resolve(inline());}catch(err){reject(err);}};
  w.onmessage=e=>{w.terminate();if(!e.data.ok)reject(Error(e.data.error));else resolve(e.data.empty?null:e.data);};
  w.onerror=fallback;
  try{w.postMessage({id:1,job});}catch{fallback();}
 });
}
function renderMasterOffline(normalize){
 const job=buildOfflineJob(normalize);
 return runOfflineWorker(job,()=>renderMaster(job));
}
function renderStemOffline(instId,normalize){
 const job=buildOfflineJob(normalize,{stemInstId:instId});
 return runOfflineWorker(job,()=>renderStem({...job,instId}));
}
let exporting=false;
ui('wav',async()=>{
 if(exporting||!project.saved)return;
 exporting=true;$('wav').disabled=true;
 status('Renderizando la mezcla fuera del hilo de la interfaz…');
 const t0=performance.now();
 try{
  const r=await renderMasterOffline($('norm-wav')?.checked);
  if(!r){status('No hay audio audible para exportar (Mute/Solo).',true);return;}
  download(r.buffer,'audio/wav','wav');
  const ms=Math.round(performance.now()-t0);
  if(r.peak>1&&!$('norm-wav')?.checked)status(`La mezcla superaba 0 dBFS (pico ${(20*Math.log10(r.peak)).toFixed(1)} dBFS): se normalizó a -1 dBFS para evitar distorsión. Render: ${ms} ms.`,true);
  else status(`Mezcla renderizada en ${ms} ms.`);
 }catch(e){status('Error al renderizar la mezcla: '+e.message,true);}
 finally{exporting=false;refreshEditUi();}
});
ui('mid',()=>{
 const m=project.exportMaster().midi;
 if(m)download(midi(m.events,m.tempos,m.duration),'audio/midi','mid');
});
async function exportInstrumentStem(instId,kind){
 if(exporting||!project.saved||take)return;
 const inst=project.instruments.find(i=>i.id===instId);
 const slug=(inst?.name||instId).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
 if(kind==='wav'){
  exporting=true;
  status(`Renderizando stem WAV (${inst?.name||slug}) fuera del hilo de la interfaz…`);
  const t0=performance.now();
  try{
   const r=await renderStemOffline(instId,$('norm-wav')?.checked);
   if(!r){status(`La pista ${inst?.name||slug} no tiene audio exportable.`,true);return;}
   download(r.buffer,'audio/wav','wav',slug);
   const ms=Math.round(performance.now()-t0);
   if(r.peak>1&&!$('norm-wav')?.checked)status(`Stem ${inst?.name||slug} superaba 0 dBFS: se normalizó a -1 dBFS (${ms} ms).`,true);
   else status(`Stem WAV (${inst?.name||slug}) renderizado en ${ms} ms.`);
  }catch(e){status('Error al renderizar stem: '+e.message,true);}
  finally{exporting=false;refreshEditUi();}
 }else if(kind==='mid'){
  const stem=project.exportStem(instId);
  if(stem.midi)download(midi(stem.midi.events,stem.midi.tempos,stem.midi.duration),'audio/midi','mid',slug);
 }
}

function scheduleAutosave(immediate=false,{releaseLock=false}={}){
 clearTimeout(autosaveTimer);
 const run=()=>{
  if(take){if(releaseLock)releaseRecordingLock();return;}
  const holds=!!activeRecLock;
  try{
   const buf=serializeSession({
    name:'Sesión INTERZONE',bpm:project.bpm,latencyMs:project.latencyMs,
    instruments:project.instruments,take:project.saved||null,clips:project.hist.present
   });
   queueStorage(async()=>{
    try{
     const res=desktop.active
      ?await desktop.saveNativeAutosave(buf)
      :await saveAutosave(buf,{onError:onStorageFailure,holdsRecordingLock:holds});
     if(!res.ok&&res.message)onStorageFailure(res.message);
     if(res.ok&&!take&&!project.saved?.demo)$('session-mode').textContent=`Autoguardado ${desktop.active?'en disco':'local'} · ${fmtClockTime(res.savedAt)}`;
    }finally{
     if(releaseLock)releaseRecordingLock();
    }
   });
  }catch(err){
   if(releaseLock)releaseRecordingLock();
   onStorageFailure(err.message||String(err));
  }
 };
 if(immediate)void run();else autosaveTimer=setTimeout(run,350);
}

ui('save-zone',()=>{
 if(take){status('Detén la grabación antes de exportar la sesión .zone.',true);return;}
 const data=serializeSession({
  name:'Sesión INTERZONE',bpm:project.bpm,latencyMs:project.latencyMs,
  instruments:project.instruments,take:project.saved||null,clips:project.hist.present
 });
 unsavedChanges=false;download(data,'application/octet-stream','zone');
 status('Sesión .zone exportada con identidad permanente de pistas.');
});
ui('load-zone',()=>{if(!take)$('zone-file').click();});
$('zone-file').onchange=async e=>{
 const file=e.target.files?.[0];e.target.value='';
 if(!file||take)return;
 if(((project.saved&&!project.saved.demo)||project.hist.canUndo)&&!window.confirm('Importar una sesión .zone reemplazará el trabajo actual. ¿Deseas continuar?'))return;
 try{
  const s=parseSession(await file.arrayBuffer());
  applyLoadedSession(s);unsavedChanges=false;scheduleAutosave(true);
  status('Sesión importada: '+file.name);
 }catch(err){status('No se pudo importar .zone: '+err.message,true);}
};

function applyLoadedSession(s){
 project.applySession(s);
 $('bpm').value=project.bpm;if($('latency'))$('latency').value=project.latencyMs;
 transport.setBpm(project.bpm,mono.now());
 bindAll();renderInstruments();
 if(project.saved)displayClip(project.saved,project.hist.present);
 else{
  resetPlayer();lastClip=null;lastDone=false;trackCaches.clear();
  $('take').textContent='Sin grabación';refreshEditUi();
 }
}
window.addEventListener('beforeunload',e=>{
 if(take||pendingTakeStart||(unsavedChanges&&project.saved&&!project.saved.demo)||project.hist.canUndo){
  e.preventDefault();e.returnValue='';
 }
});

// ---- Rack Multi-Instrumento y Pares Consecutivos MIDI N / AUDIO N ----
function audioDeviceOptions(){
 const list=[{id:'',name:'Interfaz predeterminada'}];
 for(const d of audioDevices)if(d.id&&d.id!=='default')list.push(d);
 list.push({id:NO_AUDIO,name:'Sin pista de audio'});
 return list;
}

function renderInstruments(){
 renderInstrumentRack({
  container:$('inst-list'),countEl:$('inst-count'),addBtn:$('inst-add'),
  instruments:project.instruments,isRecording:!!take,
  midiPorts:midiPortOptions(),audioOptions:audioDeviceOptions(),
  getTrackSource:(instId,idx)=>project.saved?trackSource(project.saved,instId)||(!project.saved.tracks&&idx===0?project.saved:null):null,
  now:mono.now(),
  onRename(inst,val){inst.name=val;syncLaneHeaders();scheduleAutosave();},
  onToggleArm(inst){inst.armed=!(inst.armed!==false);renderInstruments();scheduleAutosave();},
  onToggleMute(inst){
   inst.mute=!inst.mute;
   const tr=project.saved?.tracks?.find(t=>t.instId===inst.id);if(tr)tr.mute=inst.mute;
   invalidatePreview();renderInstruments();scheduleAutosave();
  },
  onToggleSolo(inst){
   inst.solo=!inst.solo;
   const tr=project.saved?.tracks?.find(t=>t.instId===inst.id);if(tr)tr.solo=inst.solo;
   invalidatePreview();renderInstruments();scheduleAutosave();
  },
  onMoveOrder(instId,delta){
   if(project.reorderSlot(instId,delta)){renderInstruments();drawNeeded=true;scheduleAutosave();}
  },
  onRemove(inst){
   const hasRec=!!(project.saved&&trackSource(project.saved,inst.id));
   if(hasRec&&!window.confirm(`¿Eliminar ${inst.name} y su grabación asociada de la sesión?`))return;
   if(project.removeSlot(inst.id)){
    closeUnusedCaptures();bindAll();invalidatePreview();renderInstruments();refreshEditUi();scheduleAutosave();
   }
  },
  onChangeMidiPort(inst,val,idx){
   inst.portId=val;
   inst.portName=(midiPortOptions().find(o=>o.id===val)?.name||'').trim();
   if(idx===0&&[...$('input').options].some(o=>o.value===val))$('input').value=val;
   bindAll();syncLaneHeaders();scheduleAutosave();
  },
  onChangeMidiChannel(inst,ch){inst.midiChannel=ch;syncLaneHeaders();scheduleAutosave();},
  onChangeAudioDevice(inst,devId){void setInstrumentAudio(inst,devId);},
  onChangeAudioChannel(inst,mode){inst.audioChannel=mode;syncLaneHeaders();scheduleAutosave();},
  onChangeVolume(inst,vol){
   inst.volume=vol;
   const tr=project.saved?.tracks?.find(t=>t.instId===inst.id);if(tr)tr.volume=vol;
   invalidatePreview();scheduleAutosave();
  },
  onExportStem:exportInstrumentStem
 });
 rebuildArrangementLanes();
}

function describeMidiBinding(inst,isDemo){
 if(isDemo)return 'Demo MIDI';
 if(!inst.portId)return 'Sin entrada MIDI';
 const pName=inst.portId===ANY_MIDI_PORT?'Todas las entradas':(midiPortOptions().find(o=>o.id===inst.portId)?.name||'Puerto MIDI');
 return pName+(inst.midiChannel?` · Ch ${inst.midiChannel}`:' · Ch 1-16');
}
function describeAudioBinding(inst,isDemo){
 if(isDemo)return 'Demo estéreo';
 if(inst.audioDeviceId===NO_AUDIO)return 'Sin captura de audio';
 const cap=captures.get(capKey(inst.audioDeviceId));
 const base=cap?.label||(audioDevices.find(d=>d.id===inst.audioDeviceId)?.name)||'Interfaz predeterminada';
 return base+(inst.audioChannel==='left'?' · Canal L':inst.audioChannel==='right'?' · Canal R':' · Estéreo');
}

function activeClipIdFor(kind,inst,idx){
 const t=take??project.saved;
 if(t&&!t.tracks&&idx===0)return kind;
 const hit=t?findClipForInstrument(take?[]:project.hist.present,kind,inst.id,idx):null;
 return hit?.id||clipIdFor(kind,inst.id);
}

function syncLaneHeaders(){
 const t=take??project.saved,list=project.instruments,first=list[0];
 if(first){
  for(const id of ['midi-head','audio-head','midi-lane','audio-lane'])$(id)?.style.setProperty('--inst-color',first.color);
  setText('midi-tag','MIDI 01');setText('midi-title',first.name);setText('midi-track',describeMidiBinding(first,!!t?.demo));
  setText('audio-tag','AUDIO 01');setText('audio-title',first.name);setText('audio-track',describeAudioBinding(first,!!t?.demo));
  $('midi-lane').dataset.clipId=activeClipIdFor('midi',first,0);
  $('audio-lane').dataset.clipId=activeClipIdFor('audio',first,0);
 }
 for(const row of dynamicRows){
  const inst=list[row.idx];if(!inst)continue;
  const labels=trackLabels(row.idx);
  for(const el of [row.midiHead,row.audioHead,row.midiLane,row.audioLane])el.style.setProperty('--inst-color',inst.color);
  row.midiLane.dataset.clipId=activeClipIdFor('midi',inst,row.idx);
  row.audioLane.dataset.clipId=activeClipIdFor('audio',inst,row.idx);
  row.midiTag.textContent=labels.midi;row.midiTitle.textContent=inst.name;row.midiSub.textContent=describeMidiBinding(inst,false);
  row.midiEmpty.textContent=`Las notas de ${labels.midi} (${inst.name}) aparecerán aquí.`;
  row.audioTag.textContent=labels.audio;row.audioTitle.textContent=inst.name;row.audioSub.textContent=describeAudioBinding(inst,false);
  row.audioEmpty.textContent=`La forma de onda de ${labels.audio} (${inst.name}) aparecerán aquí.`;
 }
 drawNeeded=true;
}

function rebuildArrangementLanes(){
 const arr=$('arrangement');if(!arr)return;
 const needed=Math.max(0,project.instruments.length-1);
 if(dynamicRows.length===needed){syncLaneHeaders();return;}
 for(const r of dynamicRows){r.midiHead.remove();r.midiLane.remove();r.audioHead.remove();r.audioLane.remove();}
 dynamicRows=[];
 const playhead=$('playhead');
 for(let idx=1;idx<project.instruments.length;idx++){
  const labels=trackLabels(idx);
  const midiHead=document.createElement('div');midiHead.className='track-head midi-head inst-track-head';
  const midiTag=document.createElement('small'),midiTitle=document.createElement('strong'),midiSub=document.createElement('span'),midiLcd=document.createElement('output');
  midiLcd.className='lcd';midiLcd.textContent='NOTAS 000 · SIN CLIP';
  midiHead.append(midiTag,midiTitle,midiSub,midiLcd);

  const midiLane=document.createElement('div');midiLane.className='lane midi-lane inst-lane';
  const midiCanvas=document.createElement('canvas');midiCanvas.setAttribute('aria-hidden','true');
  const midiEmpty=document.createElement('span');midiEmpty.className='empty';
  midiLane.append(midiCanvas,midiEmpty);
  bindClipLane(midiLane,`Pista ${labels.midi}`);

  const audioHead=document.createElement('div');audioHead.className='track-head audio-head inst-track-head pair-end';
  const audioTag=document.createElement('small'),audioTitle=document.createElement('strong'),audioSub=document.createElement('span'),audioLcd=document.createElement('output');
  audioLcd.className='lcd';audioLcd.textContent='— · SIN CLIP';
  const meter=document.createElement('meter');meter.max=1;meter.value=0;meter.setAttribute('aria-label',`Nivel ${labels.audio}`);
  audioHead.append(audioTag,audioTitle,audioSub,audioLcd,meter);

  const audioLane=document.createElement('div');audioLane.className='lane audio-lane inst-lane pair-end';
  const audioCanvas=document.createElement('canvas');audioCanvas.setAttribute('aria-hidden','true');
  const audioEmpty=document.createElement('span');audioEmpty.className='empty';
  audioLane.append(audioCanvas,audioEmpty);
  bindClipLane(audioLane,`Pista ${labels.audio}`);

  arr.insertBefore(midiHead,playhead);arr.insertBefore(midiLane,playhead);
  arr.insertBefore(audioHead,playhead);arr.insertBefore(audioLane,playhead);
  dynamicRows.push({idx,midiHead,midiTag,midiTitle,midiSub,midiLcd,midiLane,midiCanvas,midiEmpty,audioHead,audioTag,audioTitle,audioSub,audioLcd,meter,audioLane,audioCanvas,audioEmpty});
 }
 syncLaneHeaders();
}

ui('inst-add',()=>{
 if(take||project.instruments.length>=MAX_INSTRUMENTS)return;
 const used=new Set(project.instruments.map(i=>i.portId).filter(Boolean));
 const inputs=access?[...access.inputs.values()].filter(p=>p.state==='connected'):[];
 project.addSlot({portId:pickPreferredPort(inputs,used),audioDeviceId:project.instruments[0]?.audioDeviceId??''});
 bindAll();renderInstruments();scheduleAutosave();
});
ui('clip-latch',()=>{clipped=false;const latch=$('clip-latch');if(latch)latch.hidden=true;$('peak').textContent='Sin señal';});

// ---- Reproducción y Edición de Clips ----
function resetPlayer(){
 player.pause();player.removeAttribute('src');player.load();
 if(previewHref)URL.revokeObjectURL(previewHref);
 previewHref='';focusedTime=0;$('pause').disabled=true;
}
function summarizeTake(t){
 if(t.demo)return 'Demo · sintetizador simulado · 8 s';
 const prefix=t.recovered?'Toma recuperada · ':'Toma lista · ';
 const evCount=t.tracks?t.tracks.reduce((s,tr)=>s+(tr.events?.length||0),0):(t.events?.length||0);
 const audCount=t.tracks?t.tracks.filter(tr=>tr.chunks?.length).length:(t.chunks?.length?1:0);
 return `${prefix}${(t.duration/1000).toFixed(1)} s · ${evCount} eventos MIDI · ${audCount?audCount+' pista(s) con audio':'sin audio'}${t.xruns?` · ⚠ ${t.xruns} interrupción(es) de audio`:''}`;
}
function displayClip(t,customClips=null){
 resetPlayer();project.setTake(t,customClips);
 draft=null;lastClip=null;lastDone=false;
 renderInstruments();refreshEditUi();
 $('take').textContent=summarizeTake(t);
 if(t.demo)$('session-mode').textContent='Demo · no usa ni envía MIDI al hardware';
 drawNeeded=true;
}
ui('demo',()=>{
 if(take)return;
 if(project.saved&&!project.saved.demo&&!window.confirm('La toma actual se reemplazará. ¿Ya descargaste o guardaste tu sesión .zone?'))return;
 unsavedChanges=false;displayClip(demoTake());status('Demo cargada. Puedes escucharla sin conectar dispositivos.');
});
ui('play',async()=>{
 if(!hasAnyAudioClip()||take)return;
 try{
  if(!previewHref){
   const epoch=previewEpoch;
   $('play').disabled=true;
   const r=await renderMasterOffline(false);
   if(epoch!==previewEpoch){$('play').disabled=!hasAnyAudioClip();return;} // se editó mientras se renderizaba
   if(!r){status('Todas las pistas con audio están silenciadas (Mute/Solo).',true);$('play').disabled=false;return;}
   previewHref=URL.createObjectURL(new Blob([r.buffer],{type:'audio/wav'}));
   player.src=previewHref;player.currentTime=focusedTime/1000;
  }
  if(player.ended)player.currentTime=0;
  await player.play();$('pause').disabled=false;$('play').disabled=true;
 }catch(e){status('No se pudo reproducir el audio: '+e.message,true);}
});
ui('pause',()=>player.pause());
ui('loop',()=>{player.loop=!player.loop;const b=$('loop');if(b){b.setAttribute('aria-pressed',String(player.loop));b.classList.toggle('primary',player.loop);}});
player.addEventListener('pause',()=>{$('play').disabled=!!take||!hasAnyAudioClip();$('pause').disabled=true;});
player.addEventListener('ended',()=>{focusedTime=0;player.currentTime=0;drawNeeded=true;});
player.addEventListener('timeupdate',()=>{if(previewHref)focusedTime=player.currentTime*1000;});
$('zoom').oninput=()=>{drawNeeded=true;};viewport.onscroll=()=>{drawNeeded=true;};
window.addEventListener('resize',()=>{drawNeeded=true;});
for(const id of ['start','record'])ui(id,()=>{if(!take)player.pause();});

function paint(canvas,lane,viewWidth,offset,draw){
 const h=lane.clientHeight,d=Math.min(2,devicePixelRatio||1);
 if(canvas.width!==Math.round(viewWidth*d)||canvas.height!==Math.round(h*d)){
  canvas.width=Math.round(viewWidth*d);canvas.height=Math.round(h*d);
 }
 canvas.style.width=viewWidth+'px';canvas.style.transform='translateX('+offset+'px)';
 const c=canvas.getContext('2d');c.setTransform(d,0,0,d,0,0);c.clearRect(0,0,viewWidth,h);draw(c,h);
}

const cur=()=>draft??project.hist.present;
const hasAnyAudioClip=()=>!!project.saved&&project.hist.present.some(c=>c.kind==='audio');
const hasAnyMidiClip=()=>!!project.saved&&project.hist.present.some(c=>c.kind==='midi');
const clipById=(id,list=cur())=>list.find(c=>c.id===id);
const smap=()=>tempoMap((take??project.saved)?.tempos??[{ms:0,bpm:project.bpm}]);
const zoomW=()=>+$('zoom').value;
function geo(c,map=smap(),w=zoomW()){const sMs=clipStartMs(c,map);return{l:beatToPx(c.start,w),r:beatToPx(map.beat(sMs+clipLength(c)),w)};}
function invalidatePreview(){
 previewEpoch++;
 player.pause();if(previewHref){player.removeAttribute('src');player.load();URL.revokeObjectURL(previewHref);previewHref='';}
 $('pause').disabled=true;if(project.saved)$('play').disabled=!!take||!hasAnyAudioClip();
}
function describeSelection(){
 const c=project.selected&&clipById(project.selected);
 if(!c||!project.saved)return 'Sin clip seleccionado. Haz clic en un clip o enfoca una pista y usa el teclado.';
 const idx=c.instId?project.instruments.findIndex(i=>i.id===c.instId):0;
 const safeIdx=idx>=0?idx:0,labels=trackLabels(safeIdx);
 return `${c.kind==='midi'?labels.midi:labels.audio} (${project.instruments[safeIdx]?.name||'Pista'}) · inicia en ${fmtBeat(c.start)} · dura ${(clipLength(c)/1000).toFixed(2)} s · tramo ${(c.srcStart/1000).toFixed(2)}–${(c.srcEnd/1000).toFixed(2)} s`;
}
function refreshEditUi(){
 const ok=!!project.saved&&!take,c=project.selected&&clipById(project.selected);
 $('undo').disabled=!ok||!project.hist.canUndo;$('redo').disabled=!ok||!project.hist.canRedo;
 for(const id of ['reset-clip','m-left','m-right','s-left','s-right','e-left','e-right'])$(id).disabled=!ok||!c;
 $('wav').disabled=!ok||!hasAnyAudioClip();$('mid').disabled=!ok||!hasAnyMidiClip();
 if(!take)$('play').disabled=!ok||!hasAnyAudioClip()||!player.paused;
 $('clip-info').textContent=describeSelection();drawNeeded=true;
}
function edited(msg){unsavedChanges=true;invalidatePreview();refreshEditUi();scheduleAutosave();if(msg)status(msg);}
function select(id){if(project.selected!==id){project.selected=id;refreshEditUi();}}
function commitClips(next,msg){if(next&&project.hist.commit(next))edited(msg);}
function applyOp(op,dir){
 const c=project.selected&&clipById(project.selected,project.hist.present);if(!c||!project.saved||take)return;
 const next=nudgeClip(c,op,dir,tempoMap(project.saved.tempos),project.saved.duration,snapOn);
 if(next===c){status('El clip ya está en el límite.');return;}
 commitClips(replaceClip(project.hist.present,next),op==='move'?'Clip movido.':'Recorte aplicado.');
}
$('snap').onchange=()=>{snapOn=$('snap').checked;status(snapOn?'Ajuste a la cuadrícula de negra activado.':'Ajuste a la cuadrícula desactivado: movimiento libre.');};
function undo(){if(!take&&project.hist.undo())edited('Deshacer.');}
function redo(){if(!take&&project.hist.redo())edited('Rehacer.');}
ui('undo',undo);ui('redo',redo);
ui('reset-clip',()=>{const c=project.selected&&clipById(project.selected,project.hist.present);if(c&&project.saved)commitClips(replaceClip(project.hist.present,resetClip(c,project.saved.duration)),'Recorte restablecido.');});
const KEYBTN={'m-left':['move',-1],'m-right':['move',1],'s-left':['start',-1],'s-right':['start',1],'e-left':['end',-1],'e-right':['end',1]};
for(const [id,[op,dir]] of Object.entries(KEYBTN))ui(id,()=>applyOp(op,dir));
document.addEventListener('keydown',e=>{
 const tag=e.target.tagName;if(tag==='INPUT'||tag==='SELECT'||tag==='TEXTAREA')return;
 if((e.ctrlKey||e.metaKey)&&!e.altKey){const k=e.key.toLowerCase();if(k==='z'){e.preventDefault();e.shiftKey?redo():undo();}else if(k==='y'){e.preventDefault();redo();}}
 else if(e.key==='Escape'&&drag){draft=null;drag=null;drawNeeded=true;refreshEditUi();}
 else if((e.key==='Enter'||e.code==='Space')&&!e.repeat&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&tag!=='BUTTON'&&tag!=='A'&&tag!=='SUMMARY'){
  if(!take&&hasAnyAudioClip()){e.preventDefault();(player.paused?$('play'):$('pause')).click();}
 }
});

let drag=null;
function bindClipLane(lane,ariaTitle){
 lane.tabIndex=0;lane.setAttribute('role','group');
 lane.setAttribute('aria-label',`${ariaTitle}. Flechas: mover; Alt y flechas: recorte de inicio; Mayús y flechas: recorte de fin.`);
 const cid=()=>lane.dataset.clipId;
 lane.addEventListener('focus',()=>{const id=cid();if(!take&&project.saved&&id&&clipById(id,project.hist.present))select(id);});
 lane.addEventListener('keydown',e=>{
  const id=cid();
  if(e.ctrlKey||e.metaKey||(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')||take||!project.saved||!id||!clipById(id,project.hist.present))return;
  e.preventDefault();select(id);applyOp(e.altKey?'start':e.shiftKey?'end':'move',e.key==='ArrowLeft'?-1:1);
 });
 lane.addEventListener('pointerdown',e=>{
  const id=cid();
  if(take||!project.saved||e.button!==0||!id)return;
  const c=clipById(id,project.hist.present);if(!c){select(null);return;}
  const map=tempoMap(project.saved.tempos),g=geo(c,map),x=e.clientX-lane.getBoundingClientRect().left,narrow=g.r-g.l<28,H=8;
  if(x<g.l-H||x>g.r+H){select(null);return;}
  const mode=!narrow&&Math.abs(x-g.l)<=H?'start':!narrow&&Math.abs(x-g.r)<=H?'end':'move';
  select(id);lane.focus({preventScroll:true});lane.setPointerCapture(e.pointerId);
  drag={lane,id,mode,orig:c,x0:x,map};e.preventDefault();
 });
 lane.addEventListener('pointermove',e=>{
  if(!drag||drag.lane!==lane)return;
  const w=zoomW(),d=pxToBeat(e.clientX-lane.getBoundingClientRect().left-drag.x0,w),o=drag.orig,map=drag.map;
  const next=drag.mode==='move'?moveClip(o,o.start+d,snapOn)
   :trimClip(o,drag.mode,(drag.mode==='start'?o.start:clipEndBeat(o,map))+d,map,project.saved.duration,snapOn);
  draft=replaceClip(project.hist.present,next);drawNeeded=true;$('clip-info').textContent=describeSelection();
 });
 const finishDrag=cancel=>()=>{
  if(!drag||drag.lane!==lane)return;
  const d=draft,m=drag.mode;drag=null;draft=null;
  if(!cancel&&d&&d!==project.hist.present&&JSON.stringify(d)!==JSON.stringify(project.hist.present))commitClips(d,m==='move'?'Clip movido.':'Recorte aplicado.');
  else refreshEditUi();
 };
 lane.addEventListener('pointerup',finishDrag(false));lane.addEventListener('pointercancel',finishDrag(true));
 lane.addEventListener('mousemove',e=>{
  const id=cid();if(drag||take||!project.saved||!id)return;
  const c=clipById(id,project.hist.present);if(!c){lane.style.cursor='';return;}
  const g=geo(c),x=e.clientX-lane.getBoundingClientRect().left;
  lane.style.cursor=x<g.l-8||x>g.r+8?'':(g.r-g.l>=28&&(Math.abs(x-g.l)<=8||Math.abs(x-g.r)<=8))?'ew-resize':'grab';
 });
}
bindClipLane($('midi-lane'),'Pista MIDI 01');
bindClipLane($('audio-lane'),'Pista AUDIO 01');

// ---- Renderizado por identidad permanente instId ----
function hexTint(hex,a=.16){
 const m=/^#?([0-9a-f]{6})$/i.exec(hex||'');if(!m)return `rgba(56,189,248,${a})`;
 const n=parseInt(m[1],16);return `rgba(${(n>>16)&255},${(n>>8)&255},${n&255},${a})`;
}
function buildTrackCaches(t){
 const map=new Map();if(!t?.done)return map;
 if(Array.isArray(t.tracks)){
  for(const tr of t.tracks){
   map.set(tr.instId,{
    peaks:null,
    pc:tr.peaks||(tr.chunks?.length?buildPeakCache(tr.chunks):null),
    spans:tr.events?.length?fullSpans(tr.events,t.duration):[]
   });
  }
 }else{
  map.set('__legacy_0__',{
   pc:t.chunks?.length?buildPeakCache(t.chunks):null,
   spans:t.events?.length?fullSpans(t.events,t.duration):[]
  });
 }
 return map;
}

function render(now){
 const frameT0=performance.now();
 const recording=!!take&&now>=take.zero,t=take??project.saved,clockActive=transport.active&&!take&&!transport.inCountInAt(now);
 if(t!==lastClip||!!t?.done!==lastDone){
  lastClip=t;lastDone=!!t?.done;trackCaches=t?.done?buildTrackCaches(t):new Map();syncLaneHeaders();drawNeeded=true;
 }
 if(uiGov.due(now)){
  uiGov.mark(now);
  document.querySelectorAll('.inst-card').forEach((card,i)=>{
   const inst=project.instruments[i];if(inst)card.querySelector('.inst-led')?.classList.toggle('on',now-inst.lastActive<320);
  });
  for(const row of dynamicRows){
   const inst=project.instruments[row.idx];
   const cap=!inst||inst.audioDeviceId===NO_AUDIO?null:captures.get(capKey(inst.audioDeviceId));
   row.meter.value=cap?.peak||0;
  }
 }
 if(perfGov.due(now)){perfGov.mark(now);updatePerf(now);}
 const elapsed=take?Math.max(0,take.done?take.duration:now-take.zero):clockActive?Math.max(0,now-transport.zeroMs):focusedTime;
 const map=cachedTempoMap(take?take.tempos:clockActive?transport.tempos:t?.tempos??[{ms:0,bpm:project.bpm}]);
 const sess=t&&!take?cachedTempoMap(t.tempos):map;

 const liveClips=[];
 if(take){
  for(const inst of project.instruments){
   const tr=take.tracks?.find(x=>x.instId===inst.id);
   if(tr?.portId||tr?.events?.length)liveClips.push({id:clipIdFor('midi',inst.id),kind:'midi',instId:inst.id,start:0,srcStart:0,srcEnd:Math.max(20,elapsed)});
   if((tr&&tr.deviceKey!==null)||tr?.chunks?.length)liveClips.push({id:clipIdFor('audio',inst.id),kind:'audio',instId:inst.id,start:0,srcStart:0,srcEnd:Math.max(20,elapsed)});
  }
 }
 const list=take?liveClips:t?cur():[];
 const pos=Math.max(0,map.beat(elapsed));
 const clipBeat=list.reduce((m,c)=>Math.max(m,sess.beat(clipEndMs(c,sess))),0);
 const bars=Math.max(8,Math.ceil(Math.max(pos,clipBeat)/4)+1),w=+$('zoom').value;
 const labelWidth=$('midi-lane').previousElementSibling.offsetWidth;
 const gridKey=bars+':'+w+':'+labelWidth+':'+project.instruments.length;
 if(arrangement.dataset.grid!==gridKey){
  arrangement.dataset.grid=gridKey;
  arrangement.style.setProperty('--bar',w+'px');arrangement.style.setProperty('--beat',w/4+'px');
  arrangement.style.width=labelWidth+bars*w+'px';
  $('ruler').replaceChildren(...Array.from({length:bars},(_,i)=>{
   const btn=document.createElement('button');btn.type='button';btn.textContent=i+1;btn.setAttribute('aria-label','Ir al compás '+(i+1));
   btn.onclick=()=>{
    if(!project.saved||take||transport.midiClock)return;
    focusedTime=Math.min(arrangementEndMs(project.hist.present,tempoMap(project.saved.tempos)),tempoMap(project.saved.tempos).ms(i*4));
    if(previewHref)player.currentTime=Math.min(player.duration||Infinity,focusedTime/1000);
    drawNeeded=true;
   };
   return btn;
  }));drawNeeded=true;
 }

 $('position').value=String(Math.floor(pos/4)+1).padStart(2,'0')+'.'+String(Math.floor(pos%4)+1).padStart(2,'0');
 arrangement.style.setProperty('--position',pos*w/4+'px');
 const width=Math.max(1,viewport.clientWidth-labelWidth),offset=viewport.scrollLeft;
 if((recording||clockActive||!player.paused)&&pos*w/4>offset+width-32)viewport.scrollLeft=Math.max(0,pos*w/4-width*.7);

 const pad=n=>String(n).padStart(3,'0'),at=c=>c?fmtBeat(c.start):'—',len=c=>c?(clipLength(c)/1000).toFixed(1)+' s':'';
 const X=(c,srcT)=>sess.beat(clipStartMs(c,sess)+srcT-c.srcStart)*w/4-offset;
 const drawFrame=(c,ctx,h,color,isSel)=>{
  const l=beatToPx(c.start,w)-offset,r=X(c,c.srcEnd);
  ctx.fillStyle=hexTint(color,.17);ctx.fillRect(l,8,Math.max(1,r-l),h-16);
  ctx.strokeStyle=hexTint(color,.45);ctx.strokeRect(l+.5,8.5,Math.max(1,r-l-1),h-17);
  if(isSel&&!take){
   ctx.strokeStyle=color;ctx.lineWidth=2;ctx.strokeRect(l+1,9,Math.max(1,r-l-2),h-18);
   ctx.fillStyle=color;ctx.fillRect(l,8,4,h-16);ctx.fillRect(r-4,8,4,h-16);ctx.lineWidth=1;
  }
 };

 let totalNotes=0;
 // Repintado pesado limitado a 20 fps mientras se graba (como el modo de bajo consumo de Reaper); el resto, bajo demanda.
 const shouldPaint=(drawNeeded||!!take)&&(!take||paintGov.due(now));
 if(shouldPaint){drawNeeded=false;paintGov.mark(now);}

 project.instruments.forEach((inst,idx)=>{
  if(!shouldPaint)return;
  const color=inst.color||'#38bdf8';
  const mClip=findClipForInstrument(list,'midi',inst.id,idx);
  const aClip=findClipForInstrument(list,'audio',inst.id,idx);
  const src=t?(t.tracks?trackSource(t,inst.id):(idx===0?t:null)):null;
  const cache=trackCaches.get(t?.tracks?inst.id:'__legacy_0__')||{pc:null,spans:[]};
  const liveSpans=take&&src?.events?.length?noteSpans(src.events.slice(-8000),Math.max(20,elapsed)).map(([a,b,n])=>({a,b,n})):[];
  const midiShown=mClip?clipSpans(take?liveSpans:cache.spans,mClip):[];
  const ccEvents=mClip&&src?.events?.length?src.events.filter(e=>{const tp=e.bytes[0]&240;return tp!==128&&tp!==144&&e.ms>=mClip.srcStart&&e.ms<=mClip.srcEnd;}):[];
  const hasMidi=midiShown.length>0||ccEvents.length>0;
  const hasAud=!!aClip&&(take?!!(src?.deviceKey!==null&&src?.chunks?.length):!!cache.pc?.frames);
  totalNotes+=midiShown.length;

  const row=idx===0?{
   midiEmpty:$('midi-empty'),audioEmpty:$('audio-empty'),midiLcd:$('midi-lcd'),audioLcd:$('audio-lcd'),
   midiLane:$('midi-lane'),midiCanvas:$('notes'),audioLane:$('audio-lane'),audioCanvas:$('wave')
  }:dynamicRows[idx-1];
  if(!row)return;

  row.midiEmpty.hidden=hasMidi||(!!take&&!!mClip);
  row.audioEmpty.hidden=hasAud||(!!take&&!!aClip);
  setTextObj(row.midiLcd,`NOTAS ${pad(midiShown.length)}${ccEvents.length?` · CC ${ccEvents.length}`:''} · ${mClip?'@'+at(mClip)+' '+len(mClip):'SIN CLIP'}`);
  const rateVal=src?.rate||t?.rate,chVal=src?.channels||t?.channels||1;
  setTextObj(row.audioLcd,(rateVal?(rateVal/1000).toFixed(1)+' kHz '+(chVal===2?'EST':'MONO'):'—')+' · '+(aClip?'@'+at(aClip)+' '+len(aClip):'SIN CLIP'));

  if(shouldPaint){
   paint(row.midiCanvas,row.midiLane,width,offset,(ctx,h)=>{
    if(!mClip)return;
    drawFrame(mClip,ctx,h,color,project.selected===mClip.id);
    ctx.fillStyle=color;
    for(const s of midiShown){
     const from=X(mClip,s.a),to=X(mClip,s.b);if(from>width||to<0)continue;
     const yRatio=(Math.max(30,Math.min(90,s.n))-30)/60;
     ctx.fillRect(from,h-16-yRatio*(h-34),Math.max(3,to-from),3.5);
    }
    if(ccEvents.length){
     ctx.fillStyle=hexTint(color,.85);
     for(const ce of ccEvents){const cx=X(mClip,ce.ms);if(cx>=0&&cx<=width)ctx.fillRect(cx,h-12,2,4);}
    }
   });
   paint(row.audioCanvas,row.audioLane,width,offset,(ctx,h)=>{
    if(!aClip)return;
    drawFrame(aClip,ctx,h,color,project.selected===aClip.id);
    ctx.strokeStyle=color;ctx.beginPath();
    if(cache.pc?.frames&&rateVal&&!take){
     const clipPx=Math.max(1,X(aClip,aClip.srcEnd)-X(aClip,aClip.srcStart));
     const {peaks,frames}=cache.pc.view(Math.max(64,Math.ceil(clipPx*1.5))),total=frames/rateVal*1000;
     const i0=Math.max(0,Math.floor(aClip.srcStart/total*peaks.length)),i1=Math.min(peaks.length,Math.ceil(aClip.srcEnd/total*peaks.length));
     for(let i=i0;i<i1;i++){const sx=X(aClip,i/peaks.length*total),amp=peaks[i]*(h*.39);if(sx>=0&&sx<=width){ctx.moveTo(sx,h/2-amp);ctx.lineTo(sx,h/2+amp);}}
    }else if(take&&src?.peaks&&rateVal){
     const lv=src.peaks.view(Math.max(64,Math.ceil(width*1.2))),total=Math.max(1,lv.frames/rateVal*1000);
     for(let i=0;i<lv.peaks.length;i++){const sx=X(aClip,i/lv.peaks.length*total),amp=lv.peaks[i]*(h*.39);if(sx>=0&&sx<=width){ctx.moveTo(sx,h/2-amp);ctx.lineTo(sx,h/2+amp);}}
    }else{ctx.moveTo(Math.max(0,X(aClip,aClip.srcStart)),h/2);ctx.lineTo(Math.min(width,X(aClip,aClip.srcEnd)),h/2);}
    ctx.stroke();
   });
  }
 });

 if(shouldPaint)lastTotalNotes=totalNotes;
 updateMap(t,!!take,lastTotalNotes);
 perf.record('frame',performance.now()-frameT0);
 requestAnimationFrame(render);
}

// Panel de rendimiento (estilo Performance Meter de Reaper) + presupuesto de memoria + lookahead adaptable.
function updatePerf(now){
 const fr=perf.stats('frame'),jit=perf.stats('lateness');
 if(transport.active&&jit.n>=40){
  const next=adaptiveLookahead({p99Lateness:jit.p99,loopIntervalMs:12,current:transport.lookaheadMs,min:transport.midiClock?midiReserveMs:40});
  if(next!==transport.lookaheadMs)transport.setLookahead(next);
 }
 let bytes=0,xr=0;
 if(take){
  bytes=estimateTakeBytes(take);
  xr=(take.caps||[]).reduce((s,c)=>s+Math.max(0,(c.xruns||0)-(c.xrunBase||0)),0);
 }else if(project.saved){
  if(savedBytesFor!==project.saved){savedBytesFor=project.saved;savedBytes=estimateTakeBytes(project.saved);}
  bytes=savedBytes;xr=project.saved.xruns||0;
 }
 const mem=memoryStatus(bytes,budgetBytes);
 if(take&&!take.done){
  if(mem.level==='critical'){status(`Memoria al ${Math.round(mem.ratio*100)}% del presupuesto (${fmtMB(budgetBytes)}): la toma se detuvo y se guardó para no perder datos.`,true);end();}
  else if(mem.level==='warn'&&!budgetWarned){budgetWarned=true;status(`Aviso: la toma usa ${fmtMB(bytes)} (${Math.round(mem.ratio*100)}% del presupuesto de ${fmtMB(budgetBytes)}). Considera detener pronto o reducir pistas armadas.`,true);}
 }
 const el=$('perf');
 if(el){
  const txt=`UI ${fr.mean.toFixed(1)} ms (máx ${fr.p99.toFixed(0)}) · jitter p99 ${jit.p99.toFixed(0)} ms · lookahead ${transport.lookaheadMs} ms · xruns ${xr} · RAM ${fmtMB(bytes)}/${fmtMB(budgetBytes)}`;
  if(el.textContent!==txt)el.textContent=txt;
  const cls='perf'+(mem.level==='critical'||xr>0||jit.p99>transport.lookaheadMs*.6?' critical':mem.level==='warn'||fr.p99>33?' warn':'');
  if(el.className!==cls)el.className=cls;
 }
}

function setTextObj(el,v){if(el&&el.textContent!==v)el.textContent=v;}
function setText(id,v){setTextObj($(id),v);}
function updateMap(t,isRec,totalNotes){
 const assignedMidi=project.instruments.filter(i=>i.portId).length;
 setText('mm-transport',$('transport').textContent+` · ${project.bpm} BPM · 24 PPQN · lat ${project.latencyMs} ms`);
 setText('mm-midi',`${project.instruments.length} instr. (${assignedMidi} MIDI) · ${chosen.size} salida(s) clock · ${totalNotes} nota(s)`);
 setText('mm-audio',captures.size?`${captures.size} interfaz(ces) activa(s) · ${audio?.ctx.sampleRate||48000} Hz`:(t?.demo?'demo estéreo simulado':'sin captura activa'));
 setText('mm-clips',t&&!isRec?`${project.hist.present.length} clip(s) · ${project.selected?'sel. '+project.selected:'sin selección'} · deshacer ${project.hist.canUndo?'sí':'no'}`:isRec?'grabando multipista…':'—');
 setText('mm-take',t?(isRec?'grabando…':summarizeTake(t)):'sin toma');
}

// ---- Arranque: recupera grabación interrumpida o sesión guardada SIN sobrescribir interfaces configuradas ----
renderInstruments();
refreshEditUi();
requestAnimationFrame(render);

(async()=>{
 const interrupted=await recoverInterruptedTake({onError:onStorageFailure});
 if(interrupted){
  applyLoadedSession(interrupted);
  unsavedChanges=true;
  $('session-mode').textContent=`Grabación interrumpida recuperada · ${fmtClockTime(interrupted.savedAt)}`;
  status('Se recuperó automáticamente una grabación en curso tras un cierre inesperado.');
  scheduleAutosave(true);
 }else{
  const draftSaved=desktop.active
   ?await desktop.loadNativeAutosave().catch(err=>{onStorageFailure('Error al leer sesión en disco: '+(err?.message||err));return null;})
   :await loadAutosave({onError:onStorageFailure});
  if(draftSaved?.buffer){
   try{
    const restored=parseSession(draftSaved.buffer);
    applyLoadedSession(restored);
    $('session-mode').textContent=`Sesión restaurada · ${fmtClockTime(draftSaved.savedAt||Date.now())}`;
    status('Sesión anterior restaurada automáticamente.');
   }catch(err){
    onStorageFailure('No se pudo restaurar la sesión autoguardada: '+(err?.message||err));
   }
  }
 }
 void detectMidi();
 // Abre únicamente los dispositivos de audio requeridos por los instrumentos, respetando NO_AUDIO y deviceId guardados
 for(const req of project.audioRequestsForStartup()){
  await setInstrumentAudio(req.inst,req.deviceId,{silent:true});
 }
})();
