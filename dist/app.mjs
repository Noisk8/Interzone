import {wav,midi} from './codec.mjs';
import {tempoMap,noteSpans,audioPeaks,demoTake} from './arrange.mjs';
import {makeClips,moveClip,trimClip,nudgeClip,resetClip,createHistory,fullSpans,clipSpans,arrangedExport,arrangementEndMs,clipStartMs,clipEndMs,clipEndBeat,clipLength,replaceClip,fmtBeat,beatToPx,pxToBeat,snapBeat} from './clips.mjs';
import {serializeSession,parseSession} from './session.mjs';
const $=id=>document.getElementById(id),ui=(id,fn)=>$(id).addEventListener('click',fn);
const status=(m,error=false)=>{$('status').textContent=m;$('status').className=error?'error':'';};
const mono=performance;
let engine, access, input, chosen=new Set(), outputs=[], timer=null, next=0, bpm=120, take, saved, audio, audioBusy=false;
const notifyTransport=m=>$('transport').textContent=m;
fetch('./clock.wasm').then(r=>{if(!r.ok)throw Error(r.status);return r.arrayBuffer();}).then(b=>WebAssembly.instantiate(b)).then(o=>{engine=o.instance.exports;notifyTransport('Detenido · motor WASM listo');}).catch(()=>status('No cargó el motor WASM. Abre la app desde localhost o HTTPS.',true));
function setMenu(menu, entries, blank){
 const keep=menu.value;menu.replaceChildren(...(blank!==null?[new Option(blank,'')]:[]),...entries.map(x=>new Option(x.name,x.id)));
 if([...menu.options].some(o=>o.value===keep))menu.value=keep;
}
function ports(){
 const inputs=[...access.inputs.values()].filter(p=>p.state==='connected'), outs=[...access.outputs.values()].filter(p=>p.state==='connected');
 if(timer!==null&&outputs.some(p=>!outs.includes(p)))stop('Clock detenido: se desconectó una salida.');
 if(input&&!inputs.includes(input)&&take&&!take.done){status('La entrada MIDI se desconectó. Se cierra la toma.',true);end();}
 setMenu($('input'),inputs.map(p=>({name:p.name||p.id,id:p.id})),'Sin entrada MIDI');bind();
 $('ports').replaceChildren();
 if(!outs.length)$('ports').textContent='No se detectan salidas MIDI.';
 for(const p of outs){const label=document.createElement('label'),box=document.createElement('input');box.type='checkbox';box.checked=chosen.has(p.id);box.disabled=timer!==null;
 box.onchange=()=>box.checked?chosen.add(p.id):chosen.delete(p.id);label.append(box,p.name||p.id);$('ports').append(label);}
}
function bind(){if(input)input.onmidimessage=null;input=access?.inputs.get($('input').value);if(input)input.onmidimessage=event=>{
 const [s,n,v]=event.data;const type=s&240;if(type!==128&&type!==144)return;
 $('message').textContent=(type===144&&v?'Nota ON':'Nota OFF')+' · '+n+' · canal '+((s&15)+1);
 if(take&&!take.done&&event.timeStamp>=take.zero&&take.events.length<100000)take.events.push({ms:event.timeStamp-take.zero,bytes:[s,n,v]});
 };}
 $('input').onchange=bind;
 ui('midi',async()=>{try{if(!navigator.requestMIDIAccess)throw Error('Web MIDI no está disponible aquí. Prueba Chrome o Chromium de escritorio en HTTPS o localhost.');access??=await navigator.requestMIDIAccess({sysex:false});access.onstatechange=ports;ports();status('MIDI conectado al navegador.');}catch(e){status(e.message,true);}});
 function applyTempo(){
 const value=$('bpm').valueAsNumber;if(!Number.isFinite(value)||value<30||value>300){$('bpm').value=bpm;return;}
 if(value!==bpm){bpm=value;if(take&&!take.done)take.tempos.push({ms:Math.max(0,mono.now()-take.zero),bpm});if(timer!==null)clockTempos.push({ms:Math.max(0,mono.now()-clockZero),bpm});}
 if(timer!==null)notifyTransport('Enviando clock · '+bpm+' BPM');
 }
 $('bpm').onchange=applyTempo;
 function fill(){
 const now=mono.now();if(next<now-12){stop('Clock detenido: el navegador se retrasó. Vuelve a iniciar.');return;}
 try{while(next<now+70){for(const p of outputs)p.send([0xf8],next);next+=engine.clock_ms(bpm);}}catch(e){stop('Clock detenido: '+e.message);}
 }
 function stop(m='Detenido'){
 if(timer===null)return;clearInterval(timer);timer=null;
 for(const p of outputs){try{p.clear();p.send([0xfc]);}catch{}}
 outputs=[];$('start').disabled=false;$('stop').disabled=true;notifyTransport(m);ports();
 }
 ui('start',async()=>{
 if(!engine){status('El motor WASM todavía no está disponible.',true);return;}
 if(!access){$('devices').open=true;status('Primero detecta los dispositivos MIDI.',true);return;}
 outputs=[...access.outputs.values()].filter(p=>p.state==='connected'&&chosen.has(p.id));
 if(!outputs.length){$('devices').open=true;status('Selecciona al menos una salida de reloj.',true);return;}
 $('start').disabled=true;
 try{await Promise.all(outputs.map(p=>p.open()));if(document.hidden)throw Error('Mantén abierta la pestaña.');
 applyTempo();const t=mono.now()+20;clockZero=t;clockTempos=[{ms:0,bpm}];next=t+1;for(const p of outputs)p.send([0xfa],t);
 timer=setInterval(fill,12);$('stop').disabled=false;ports();notifyTransport('Enviando clock · '+bpm+' BPM');fill();
 }catch(e){for(const p of outputs){try{p.clear();p.send([0xfc]);}catch{}}outputs=[];$('start').disabled=false;status(e.message,true);}
 });
 ui('stop',()=>stop());
 document.addEventListener('visibilitychange',()=>{if(document.hidden)stop('Clock detenido: la pestaña quedó en segundo plano.');});
 async function openAudio(id){
 if(audioBusy||take)return;audioBusy=true;$('audio').disabled=true;$('device').disabled=true;
 let stream,ctx;
 try{
 if(!navigator.mediaDevices?.getUserMedia)throw Error('La captura de audio requiere HTTPS o localhost.');
 stream=await navigator.mediaDevices.getUserMedia({audio:{...(id?{deviceId:{exact:id}}:{}),echoCancellation:false,autoGainControl:false,noiseSuppression:false,channelCount:{ideal:2}},video:false});
 ctx=new AudioContext();await ctx.resume();await ctx.audioWorklet.addModule('./capture.js');
 const node=new AudioWorkletNode(ctx,'pulso-capture',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]});
 const source=ctx.createMediaStreamSource(stream);source.connect(node);node.connect(ctx.destination); // El worklet genera silencio; la señal no sale a altavoces.
 const old=audio;audio={ctx,stream,node,source};
 if(old){old.stream.getTracks().forEach(t=>t.stop());void old.ctx.close();}
 node.port.onmessage=({data})=>{
 if(audio?.node!==node)return;
 if(data.peak!==undefined){$('level').value=data.peak;$('peak').textContent=data.peak<0.00001?'Sin señal':(20*Math.log10(data.peak)).toFixed(1)+' dBFS'+(data.peak>=.999?' · saturación':'');}
 if(data.left&&take&&data.id===take.zero){take.chunks.push(data);take.channels=Math.max(take.channels,data.channels);}
 if(data.stop&&take&&data.id===take.zero)finish();
 };
 const track=stream.getAudioTracks()[0];
 track.addEventListener('ended',()=>{if(audio?.node===node){status('Se perdió la entrada de audio.',true);if(take&&!take.done)end();}});
 const devices=(await navigator.mediaDevices.enumerateDevices()).filter(x=>x.kind==='audioinput');
 setMenu($('device'),devices.map((d,i)=>({name:d.label||'Entrada '+(i+1),id:d.deviceId})),null);
 if([...$('device').options].some(o=>o.value===track.getSettings().deviceId))$('device').value=track.getSettings().deviceId;
 $('audioinfo').textContent=(track.label||'Entrada activa')+' · '+ctx.sampleRate+' Hz';
 status('Entrada de audio lista. El navegador no reproduce la señal.');
 }catch(e){stream?.getTracks().forEach(t=>t.stop());if(ctx&&audio?.ctx!==ctx)void ctx.close();status('Audio: '+e.message,true);}finally{audioBusy=false;$('audio').disabled=false;$('device').disabled=!audio;}
 }
 ui('audio',()=>openAudio($('device').value));$('device').onchange=()=>openAudio($('device').value);
 ui('record',()=>{
 if(audioBusy)return;
 if(saved&&!saved.demo&&!window.confirm('La toma anterior se reemplazará. ¿Ya descargaste los archivos que necesitas?'))return;
 if(!input&&!audio){$('devices').open=true;status('Habilita una entrada MIDI o de audio antes de grabar.',true);return;}
 resetPlayer();$('play').disabled=true;$('demo').disabled=true;$('session-mode').textContent='Toma local · Sin subir archivos';
 applyTempo();take={zero:mono.now(),events:[],tempos:[{ms:0,bpm}],chunks:[],channels:1,rate:audio?.ctx.sampleRate,done:false};saved=null;
 for(const id of ['wav','mid','record','input','device','audio','midi'])$(id).disabled=true;
 $('end').disabled=false;$('take').textContent='Grabando'+(input&&audio?' MIDI y audio':input?' MIDI':' audio')+'…';
 audio?.node.port.postMessage({cmd:'start',id:take.zero});take.limit=setTimeout(end,300000);
 });
 ui('end',end);
 function end(){
 if(!take||take.done)return;take.done=true;take.duration=mono.now()-take.zero;clearTimeout(take.limit);$('end').disabled=true;
 if(audio){audio.node.port.postMessage({cmd:'stop',id:take.zero});take.flush=setTimeout(()=>{status('El audio no confirmó el cierre; se guardan los bloques recibidos.',true);finish();},1500);}
 else finish();
 }
 function finish(){
 if(!take)return;clearTimeout(take.flush);saved=take;take=null;
 for(const id of ['record','input','audio','midi','demo'])$(id).disabled=false;$('device').disabled=!audio;
 displayClip(saved);
 }
 function download(data,type,ext){const href=URL.createObjectURL(new Blob([data],{type}));const a=document.createElement('a');a.href=href;a.download='interzone-'+new Date().toISOString().replace(/[:.]/g,'-')+'.'+ext;a.click();setTimeout(()=>URL.revokeObjectURL(href),15000);}
 ui('wav',()=>{const a=saved&&arrangedExport(saved,hist.present).audio;if(a)download(wav(a.chunks,a.rate,a.channels),'audio/wav','wav');});
 ui('mid',()=>{const m=saved&&arrangedExport(saved,hist.present).midi;if(m)download(midi(m.events,m.tempos,m.duration),'audio/midi','mid');});
ui('save-zone',()=>{
 if(take){status('Detén la grabación antes de guardar la sesión.',true);return;}
 const data=serializeSession({name:'Sesión INTERZONE',bpm,take:saved||null,clips:hist.present});
 download(data,'application/octet-stream','zone');
 status('Sesión .zone exportada.');
});
ui('load-zone',()=>{if(!take)$('zone-file').click();});
$('zone-file').onchange=async e=>{
 const file=e.target.files?.[0];e.target.value='';
 if(!file||take)return;
 try{
  const s=parseSession(await file.arrayBuffer());
  if(Number.isFinite(s.bpm)&&s.bpm>=30&&s.bpm<=300){bpm=s.bpm;$('bpm').value=bpm;}
  if(s.take){displayClip(s.take);hist=createHistory(s.clips.length?s.clips:makeClips(s.take));selected=null;draft=null;refreshEditUi();}
  else{resetPlayer();saved=null;hist=createHistory(s.clips);selected=null;draft=null;lastClip=null;lastDone=false;spanCache=[];peakCache=null;$('take').textContent='Sin grabación';refreshEditUi();}
  status('Sesión importada: '+file.name);
 }catch(err){status('No se pudo importar .zone: '+err.message,true);}
};
 window.addEventListener('beforeunload',e=>{if(take){e.preventDefault();e.returnValue='';}});


// Arranger view. Recording and hardware controls above remain independent.
const arrangement=$('arrangement'),viewport=document.querySelector('.viewport'),player=$('player');
let hist=createHistory([]),selected=null,draft=null,snapOn=true,spanCache=[],focusedTime=0,previewHref='',lastClip,lastDone=false,peakCache,noteCache=[],drawNeeded=true,clockZero=0,clockTempos=[];
function resetPlayer(){
 player.pause();player.removeAttribute('src');player.load();
 if(previewHref)URL.revokeObjectURL(previewHref);
 previewHref='';focusedTime=0;$('pause').disabled=true;
}
function displayClip(t){
 resetPlayer();saved=t;hist=createHistory(makeClips(t));selected=null;draft=null;refreshEditUi();
 $('take').textContent=t.demo?'Demo · sintetizador simulado · 8 s':('Toma lista · '+(t.duration/1000).toFixed(1)+' s · '+t.events.length+' eventos MIDI'+(t.chunks.length?' · audio capturado':' · sin audio'));
 $('session-mode').textContent=t.demo?'Demo · no usa ni envía MIDI al hardware':'Toma local · Sin subir archivos';
 drawNeeded=true;
}
ui('demo',()=>{
 if(take)return;
 if(saved&&!saved.demo&&!window.confirm('La toma actual se reemplazará. ¿Ya descargaste los archivos que necesitas?'))return;
 displayClip(demoTake());status('Demo cargada. Puedes escucharla sin conectar dispositivos.');
});
ui('play',async()=>{
 if(!hasClip('audio')||take)return;
 try{
   if(!previewHref){
     const a=arrangedExport(saved,hist.present).audio;if(!a)return;
     previewHref=URL.createObjectURL(new Blob([wav(a.chunks,a.rate,a.channels)],{type:'audio/wav'}));
     player.src=previewHref;player.currentTime=focusedTime/1000; // el WAV incluye el silencio inicial: 0 = inicio del arreglo
   }
   if(player.ended)player.currentTime=0;
   await player.play();$('pause').disabled=false;$('play').disabled=true;
 }catch(e){status('No se pudo reproducir el audio: '+e.message,true);}
});
ui('pause',()=>player.pause());
player.addEventListener('pause',()=>{$('play').disabled=!!take||!hasClip('audio');$('pause').disabled=true;});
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

// ---- Edición de clips (no destructiva; los datos fuente nunca se modifican) ----
const cur=()=>draft??hist.present;
const hasClip=kind=>!!saved&&hist.present.some(c=>c.kind===kind);
const clipOf=(kind,list=cur())=>list.find(c=>c.kind===kind);
const smap=()=>tempoMap((take??saved)?.tempos??[{ms:0,bpm:bpm}]);
const zoomW=()=>+$('zoom').value;
function geo(c,map=smap(),w=zoomW()){const sMs=clipStartMs(c,map);return{l:beatToPx(c.start,w),r:beatToPx(map.beat(sMs+clipLength(c)),w)};}
function invalidatePreview(){
 player.pause();if(previewHref){player.removeAttribute('src');player.load();URL.revokeObjectURL(previewHref);previewHref='';}
 $('pause').disabled=true;
}
function describeSelection(){
 const c=selected&&clipOf(selected);if(!c||!saved)return 'Sin clip seleccionado. Haz clic en un clip o enfoca una pista y usa el teclado.';
 const map=tempoMap(saved.tempos);
 return (c.kind==='midi'?'Clip MIDI':'Clip de audio')+' · inicia en compás.pulso '+fmtBeat(c.start)+' · dura '+(clipLength(c)/1000).toFixed(2)+' s · toma '+(c.srcStart/1000).toFixed(2)+'–'+(c.srcEnd/1000).toFixed(2)+' s de '+(saved.duration/1000).toFixed(2)+' s';
}
function refreshEditUi(){
 const ok=!!saved&&!take,c=selected&&clipOf(selected);
 $('undo').disabled=!ok||!hist.canUndo;$('redo').disabled=!ok||!hist.canRedo;
 for(const id of ['reset-clip','m-left','m-right','s-left','s-right','e-left','e-right'])$(id).disabled=!ok||!c;
 $('wav').disabled=!ok||!hasClip('audio');$('mid').disabled=!ok||!hasClip('midi');
 if(!take)$('play').disabled=!ok||!hasClip('audio')||!player.paused;
 $('clip-info').textContent=describeSelection();drawNeeded=true;
}
function edited(msg){invalidatePreview();refreshEditUi();if(msg)status(msg);}
function select(id){if(selected!==id){selected=id;refreshEditUi();}}
function commitClips(next,msg){if(next&&hist.commit(next))edited(msg);}
function applyOp(op,dir){
 const c=selected&&clipOf(selected,hist.present);if(!c||!saved||take)return;
 const next=nudgeClip(c,op,dir,tempoMap(saved.tempos),saved.duration,snapOn);
 if(next===c){status('El clip ya está en el límite.');return;}
 commitClips(replaceClip(hist.present,next),op==='move'?'Clip movido.':'Recorte aplicado.');
}
$('snap').onchange=()=>{snapOn=$('snap').checked;status(snapOn?'Ajuste a la cuadrícula de negra activado.':'Ajuste a la cuadrícula desactivado: movimiento libre.');};
function undo(){if(!take&&hist.undo())edited('Deshacer.');}
function redo(){if(!take&&hist.redo())edited('Rehacer.');}
ui('undo',undo);ui('redo',redo);
ui('reset-clip',()=>{const c=selected&&clipOf(selected,hist.present);if(c&&saved)commitClips(replaceClip(hist.present,resetClip(c,saved.duration)),'Recorte restablecido (conserva la posición).');});
const KEYBTN={'m-left':['move',-1],'m-right':['move',1],'s-left':['start',-1],'s-right':['start',1],'e-left':['end',-1],'e-right':['end',1]};
for(const [id,[op,dir]] of Object.entries(KEYBTN))ui(id,()=>applyOp(op,dir));
document.addEventListener('keydown',e=>{
 const tag=e.target.tagName;if(tag==='INPUT'||tag==='SELECT'||tag==='TEXTAREA')return;
 if((e.ctrlKey||e.metaKey)&&!e.altKey){const k=e.key.toLowerCase();if(k==='z'){e.preventDefault();e.shiftKey?redo():undo();}else if(k==='y'){e.preventDefault();redo();}}
 else if(e.key==='Escape'&&drag){draft=null;drag=null;drawNeeded=true;refreshEditUi();}
 else if((e.key==='Enter'||e.code==='Space')&&!e.repeat&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&tag!=='BUTTON'&&tag!=='A'&&tag!=='SUMMARY'){
  if(!take&&hasClip('audio')){e.preventDefault();(player.paused?$('play'):$('pause')).click();}
 }
});
let drag=null;
for(const [laneId,kind] of [['midi-lane','midi'],['audio-lane','audio']]){
 const lane=$(laneId);lane.tabIndex=0;lane.setAttribute('role','group');
 lane.setAttribute('aria-label',(kind==='midi'?'Pista MIDI':'Pista de audio')+'. Flechas: mover; Alt y flechas: recorte de inicio; Mayús y flechas: recorte de fin.');
 lane.addEventListener('focus',()=>{if(!take&&saved&&clipOf(kind,hist.present))select(kind);});
 lane.addEventListener('keydown',e=>{
  if(e.ctrlKey||e.metaKey||(e.key!=='ArrowLeft'&&e.key!=='ArrowRight'))return;
  if(take||!saved||!clipOf(kind,hist.present))return;
  e.preventDefault();select(kind);applyOp(e.altKey?'start':e.shiftKey?'end':'move',e.key==='ArrowLeft'?-1:1);
 });
 lane.addEventListener('pointerdown',e=>{
  if(take||!saved||e.button!==0)return;
  const c=clipOf(kind,hist.present);if(!c){select(null);return;}
  const map=tempoMap(saved.tempos),g=geo(c,map),x=e.clientX-lane.getBoundingClientRect().left,narrow=g.r-g.l<28,H=8;
  if(x<g.l-H||x>g.r+H){select(null);return;}
  const mode=!narrow&&Math.abs(x-g.l)<=H?'start':!narrow&&Math.abs(x-g.r)<=H?'end':'move';
  select(kind);lane.focus({preventScroll:true});lane.setPointerCapture(e.pointerId);
  drag={lane,id:kind,mode,orig:c,x0:x,map};e.preventDefault();
 });
 lane.addEventListener('pointermove',e=>{
  if(!drag||drag.lane!==lane)return;
  const w=zoomW(),d=pxToBeat(e.clientX-lane.getBoundingClientRect().left-drag.x0,w),o=drag.orig,map=drag.map;
  const next=drag.mode==='move'?moveClip(o,o.start+d,snapOn)
   :trimClip(o,drag.mode,(drag.mode==='start'?o.start:clipEndBeat(o,map))+d,map,saved.duration,snapOn);
  draft=replaceClip(hist.present,next);drawNeeded=true;$('clip-info').textContent=describeSelection();
 });
 const finishDrag=cancel=>e=>{
  if(!drag||drag.lane!==lane)return;
  const d=draft,m=drag.mode;drag=null;draft=null;
  if(!cancel&&d&&d!==hist.present&&JSON.stringify(d)!==JSON.stringify(hist.present))commitClips(d,m==='move'?'Clip movido.':'Recorte aplicado.');
  else refreshEditUi();
 };
 lane.addEventListener('pointerup',finishDrag(false));lane.addEventListener('pointercancel',finishDrag(true));
 lane.addEventListener('mousemove',e=>{
  if(drag||take||!saved)return;const c=clipOf(kind,hist.present);if(!c){lane.style.cursor='';return;}
  const g=geo(c),x=e.clientX-lane.getBoundingClientRect().left;
  lane.style.cursor=x<g.l-8||x>g.r+8?'':(g.r-g.l>=28&&(Math.abs(x-g.l)<=8||Math.abs(x-g.r)<=8))?'ew-resize':'grab';
 });
}
refreshEditUi();

function render(now){
 const recording=!!take,t=take??saved,clock=timer!==null&&!recording;
 if(t!==lastClip||!!t?.done!==lastDone){
  lastClip=t;lastDone=!!t?.done;peakCache=t?.done?audioPeaks(t.chunks):null;
  spanCache=t?.done?fullSpans(t.events,t.duration):[];drawNeeded=true;
 }
 const elapsed=recording?Math.max(0,t.done?t.duration:now-t.zero):clock?Math.max(0,now-clockZero):focusedTime;
 const map=tempoMap(recording?t.tempos:clock?clockTempos:t?.tempos??[{ms:0,bpm}]);
 const sess=t&&!recording?tempoMap(t.tempos):map;     // mapa de tempo de la sesión
 const list=recording?[...(input?[{id:'midi',kind:'midi',start:0,srcStart:0,srcEnd:elapsed}]:[]),...(audio?[{id:'audio',kind:'audio',start:0,srcStart:0,srcEnd:elapsed}]:[])]:t?cur():[];
 const pos=Math.max(0,map.beat(elapsed));
 const clipBeat=list.reduce((m,c)=>Math.max(m,sess.beat(clipEndMs(c,sess))),0);
 const bars=Math.max(8,Math.ceil(Math.max(pos,clipBeat)/4)+1),w=+$('zoom').value;
 const labelWidth=$('midi-lane').previousElementSibling.offsetWidth;
 const gridKey=bars+':'+w+':'+labelWidth;
 if(arrangement.dataset.grid!==gridKey){
  arrangement.dataset.grid=gridKey;arrangement.style.setProperty('--bar',w+'px');arrangement.style.setProperty('--beat',w/4+'px');
  arrangement.style.width=labelWidth+bars*w+'px';
  $('ruler').replaceChildren(...Array.from({length:bars},(_,i)=>{
   const button=document.createElement('button');button.type='button';button.textContent=i+1;button.setAttribute('aria-label','Ir al compás '+(i+1));
   button.onclick=()=>{if(!saved||take||timer!==null)return;focusedTime=Math.min(arrangementEndMs(hist.present,tempoMap(saved.tempos)),tempoMap(saved.tempos).ms(i*4));if(previewHref)player.currentTime=Math.min(player.duration||Infinity,focusedTime/1000);drawNeeded=true;};
   return button;
  }));drawNeeded=true;
 }
 $('position').value=String(Math.floor(pos/4)+1).padStart(2,'0')+'.'+String(Math.floor(pos%4)+1).padStart(2,'0');
 arrangement.style.setProperty('--position',pos*w/4+'px');
 const label=labelWidth,width=Math.max(1,viewport.clientWidth-label),offset=viewport.scrollLeft;
 if((recording||clock||!player.paused)&&pos*w/4>offset+width-32)viewport.scrollLeft=Math.max(0,pos*w/4-width*.7);
 const midiClip=list.find(c=>c.kind==='midi'),audioClip=list.find(c=>c.kind==='audio');
 const liveSpans=recording?noteSpans(t.events.slice(-8000),elapsed).map(([a,b,n])=>({a,b,n})):null;
 const midiShown=midiClip?clipSpans(recording?liveSpans:spanCache,midiClip):[];
 const hasAudio=!!audioClip&&(recording?!!audio:!!peakCache?.frames);
 $('midi-empty').hidden=!!midiShown.length;$('audio-empty').hidden=hasAudio;
 updateMap(t,recording,midiShown.length,midiClip,audioClip);
 $('midi-track').textContent=input?.name||(t?.demo?'Demo MIDI':'Sin entrada');
 $('audio-track').textContent=audio?.stream.getAudioTracks()[0]?.label||(t?.demo?'Demo estéreo':'Sin entrada');
 if(drawNeeded||recording){
  drawNeeded=false;
  const X=(c,srcT)=>sess.beat(clipStartMs(c,sess)+srcT-c.srcStart)*w/4-offset;
  const frame=(c,ctx,h,fill,sel)=>{
   const l=beatToPx(c.start,w)-offset,r=X(c,c.srcEnd);
   ctx.fillStyle=fill;ctx.fillRect(l,8,r-l,h-16);
   if(sel&&!recording){ctx.strokeStyle='#ff4a3d';ctx.lineWidth=2;ctx.strokeRect(l+1,9,r-l-2,h-18);ctx.fillStyle='#ff4a3d';ctx.fillRect(l,8,4,h-16);ctx.fillRect(r-4,8,4,h-16);ctx.lineWidth=1;}
  };
  paint($('notes'),$('midi-lane'),width,offset,(ctx,h)=>{
   if(!midiClip||!midiShown.length&&recording)return;
   frame(midiClip,ctx,h,'#0f1a36',selected==='midi');
   ctx.fillStyle='#7c9bff';
   for(const s of midiShown){const from=X(midiClip,s.a),to=X(midiClip,s.b);if(from>width||to<0)continue;
    const row=(Math.max(30,Math.min(90,s.n))-30)/60;ctx.fillRect(from,h-14-row*(h-30),Math.max(2,to-from),3);}
  });
  paint($('wave'),$('audio-lane'),width,offset,(ctx,h)=>{
   if(!hasAudio)return;
   frame(audioClip,ctx,h,'#220f0e',selected==='audio');
   ctx.strokeStyle='#ff6a5c';ctx.beginPath();
   if(peakCache?.frames&&t?.rate&&!recording){
    const {peaks,frames}=peakCache,total=frames/t.rate*1000;
    const i0=Math.max(0,Math.floor(audioClip.srcStart/total*peaks.length)),i1=Math.min(peaks.length,Math.ceil(audioClip.srcEnd/total*peaks.length));
    for(let i=i0;i<i1;i++){
     const sx=X(audioClip,i/peaks.length*total),a=peaks[i]*(h*.39);
     if(sx>=0&&sx<=width){ctx.moveTo(sx,h/2-a);ctx.lineTo(sx,h/2+a);}
    }
   }else{ctx.moveTo(Math.max(0,X(audioClip,audioClip.srcStart)),h/2);ctx.lineTo(Math.min(width,X(audioClip,audioClip.srcEnd)),h/2);}
   ctx.stroke();
  });
 }
 requestAnimationFrame(render);
}
requestAnimationFrame(render);

function setText(id,v){const e=$(id);if(e.textContent!==v)e.textContent=v;}
function updateMap(t,recording,notes,mc,ac){
 const pad=n=>String(n).padStart(3,'0'),at=c=>c?fmtBeat(c.start):'—',len=c=>c?(clipLength(c)/1000).toFixed(1)+' s':'';
 setText('midi-lcd','NOTAS '+pad(notes)+' · '+(mc?'@'+at(mc)+' '+len(mc):'SIN CLIP'));
 setText('audio-lcd',(t?.rate?(t.rate/1000).toFixed(1)+' kHz '+(t.channels===2?'EST':'MONO'):'—')+' · '+(ac?'@'+at(ac)+' '+len(ac):'SIN CLIP'));
 setText('mm-transport',$('transport').textContent+' · '+bpm+' BPM · 24 PPQN');
 setText('mm-midi',(input?.name||'sin entrada')+' · '+chosen.size+' salida(s) de clock');
 setText('mm-audio',audio?(audio.stream.getAudioTracks()[0]?.label||'entrada activa')+' · '+audio.ctx.sampleRate+' Hz':(t?.demo?'demo estéreo simulado':'sin entrada'));
 setText('mm-clips',t&&!recording?hist.present.length+' clip(s) · '+(selected?'sel. '+selected:'sin selección')+' · deshacer '+(hist.canUndo?'sí':'no'):recording?'grabando…':'—');
 setText('mm-take',t?(recording?'grabando':(t.duration/1000).toFixed(1)+' s · '+t.events.length+' eventos MIDI'+(t.chunks.length?' · audio':'')):'sin toma');
}
