import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {wav,midi,normalizePeak} from './dist/codec.mjs';
test('WASM: 24 pulsos por negra',async()=>{
 const m=await WebAssembly.instantiate(readFileSync(new URL('./dist/clock.wasm',import.meta.url)));
 assert.ok(Math.abs(m.instance.exports.clock_ms(120)*24-500)<1e-8);
 assert.equal(m.instance.exports.clock_ms(100)*24,600);
});
test('WAV estéreo intercalado y clipping',()=>{
 const b=wav([{left:Float32Array.of(1.5,-1.5),right:Float32Array.of(0,.5)}],48000,2),v=new DataView(b);
 assert.equal(b.byteLength,52);
 assert.equal(v.getUint16(22,true),2);assert.equal(v.getUint32(24,true),48000);
 assert.deepEqual([44,46,48,50].map(i=>v.getInt16(i,true)),[32767,0,-32768,16383]);
});
test('WAV: fade in/out anti-clic en bordes',()=>{
 const left=Float32Array.from({length:10},()=>1),right=Float32Array.from({length:10},()=>-1);
 const b=wav([{left,right}],1000,2,3),v=new DataView(b);
 // fadeFrames = 3: inicio en 0, rampa creciente, centro intacto, fin en 0
 assert.equal(v.getInt16(44,true),0);
 assert.ok(v.getInt16(48,true)>0&&v.getInt16(48,true)<32767);
 assert.equal(v.getInt16(44+4*4,true),32767);
 assert.equal(v.getInt16(44+9*4,true),0);
});
test('WAV: normalización de pico a -1 dBFS',()=>{
 const low=[{left:Float32Array.of(0.25,-0.125),right:Float32Array.of(0,0.1)}];
 const norm=normalizePeak(low,-1);
 const expected=Math.pow(10,-1/20);
 assert.ok(Math.abs(norm[0].left[0]-expected)<1e-6);
 assert.ok(Math.abs(norm[0].left[1]+expected/2)<1e-6);
 const silence=[{left:Float32Array.of(0,0)}];
 assert.equal(normalizePeak(silence,-1),silence);
});
test('MIDI: 480 ticks por negra, cierre de nota y duración',()=>{
 const b=midi([{ms:0,bytes:[0x92,60,90]}],[{ms:0,bpm:120}],500);
 assert.equal(new DataView(b.buffer).getUint32(18),b.length-22);
 assert.deepEqual([...b.slice(22)],[0,255,81,3,7,161,32,0,0x92,60,90,0x83,0x60,0x82,60,0,0,255,47,0]);
});
test('MIDI conserva el mapa de tempo y delta',()=>{
 const b=midi([{ms:0,bytes:[144,62,64]},{ms:1500,bytes:[128,62,0]}],[{ms:0,bpm:120},{ms:500,bpm:60}],1500);
 assert.deepEqual([...b.slice(33,41)],[0x83,0x60,255,81,3,15,66,64]);
 assert.deepEqual([...b.slice(41,46)],[0x83,0x60,128,62,0]);
});
import vm from 'node:vm';
test('Worklet: PCM, vaciado final e identificador de toma',()=>{
 let Impl;
 const messages=[];
 vm.runInNewContext(readFileSync(new URL('./dist/capture.js',import.meta.url),'utf8'),{
   AudioWorkletProcessor:class{constructor(){this.port={postMessage:x=>messages.push(x)};}},
   registerProcessor:(name,klass)=>{assert.equal(name,'pulso-capture');Impl=klass;}
 });
 const a=new Impl();
 a.port.onmessage({data:{cmd:'start',id:7}});
 const l=Float32Array.of(.5,-.25),r=Float32Array.of(-.5,.25);
 a.process([[l,r]]);
 a.port.onmessage({data:{cmd:'stop',id:6}});assert.equal(messages.length,0);
 a.port.onmessage({data:{cmd:'stop',id:7}});
 assert.deepEqual([...messages[0].left],[.5,-.25]);
 assert.deepEqual([...messages[0].right],[-.5,.25]);
 assert.equal(messages[0].channels,2);assert.equal(messages[1].id,7);
});
import {tempoMap,noteSpans,audioPeaks,demoTake} from './dist/arrange.mjs';
test('Arreglo: compases y búsqueda tras cambio de tempo',()=>{
 const m=tempoMap([{ms:0,bpm:120},{ms:2000,bpm:60}]);
 assert.equal(m.beat(2000),4);assert.equal(m.beat(6000),8);assert.equal(m.ms(8),6000);
});
test('Demo: onda real y notas que se pueden exportar',()=>{
 const t=demoTake(),spans=noteSpans(t.events,t.duration),a=audioPeaks(t.chunks);
 assert.equal(spans.length,16);assert.deepEqual(spans[0],[0,330,36]);
 assert.equal(a.frames,192000);assert.ok(Math.max(...a.peaks)>.1);
 assert.equal(wav(t.chunks,t.rate,t.channels).byteLength,768044);
});

// ---------- Edición de clips ----------
import {makeClips,moveClip,trimClip,nudgeClip,resetClip,createHistory,fullSpans,clipSpans,midiEvents,audioChunks,arrangedExport,
  clipEndMs,clipEndBeat,beatToPx,pxToBeat,MIN_MS} from './dist/clips.mjs';
const near=(a,b,e=1e-6)=>assert.ok(Math.abs(a-b)<e,a+' ≉ '+b);
test('Clips: demo y toma generan un clip por pista disponible, sin tocar los datos fuente',()=>{
 const t=demoTake(),clips=makeClips(t);
 assert.deepEqual(clips.map(c=>[c.kind,c.start,c.srcStart,c.srcEnd]),[['midi',0,0,8000],['audio',0,0,8000]]);
 assert.deepEqual(makeClips({...t,chunks:[]}).map(c=>c.kind),['midi']);
 assert.deepEqual(makeClips({...t,events:[]}).map(c=>c.kind),['audio']);
 const before=t.events.length,frames=t.chunks[0].left.length;
 trimClip(moveClip(clips[1],3,true),'end',10,tempoMap(t.tempos),t.duration,true);
 assert.equal(t.events.length,before);assert.equal(t.chunks[0].left.length,frames);
});
test('Clips: mover con ajuste a negra, sin posiciones negativas',()=>{
 const c=makeClips(demoTake())[1];
 assert.equal(moveClip(c,4.4,true).start,4);assert.equal(moveClip(c,4.4,false).start,4.4);
 assert.equal(moveClip(c,-3,true).start,0);assert.equal(moveClip(c,-.2,false),c);
});
test('Clips: recorte no destructivo, límites y mínimo',()=>{
 const t=demoTake(),map=tempoMap(t.tempos),c=makeClips(t)[1];
 const a=trimClip(c,'start',2,map,t.duration,true);          // 2 negras = 1000 ms a 120 BPM
 assert.deepEqual([a.start,a.srcStart,a.srcEnd],[2,1000,8000]);
 const b=trimClip(a,'end',10,map,t.duration,true);           // fin en negra 10 → 5000 ms
 assert.equal(b.srcEnd,1000+(map.ms(10)-map.ms(2)));
 assert.deepEqual(trimClip(b,'start',0,map,t.duration,true).srcStart,0); // reversible
 assert.equal(trimClip(c,'end',99,map,t.duration,true).srcEnd,8000);     // no sale de la toma
 assert.equal(trimClip(c,'start',-5,map,t.duration,true),c);             // no sale por la izquierda
 const e=trimClip(c,'end',0,map,t.duration,false);assert.equal(e.srcEnd-e.srcStart,MIN_MS);
 const s=trimClip(c,'start',100,map,t.duration,false);assert.equal(s.srcEnd-s.srcStart,MIN_MS);
 assert.deepEqual(resetClip(b,t.duration),{...b,srcStart:0,srcEnd:8000});
});
test('Clips: deshacer y rehacer',()=>{
 const t=demoTake(),c0=makeClips(t),h=createHistory(c0);
 assert.ok(!h.canUndo);
 const c1=c0.map(c=>c.id==='audio'?moveClip(c,4,true):c);
 assert.ok(h.commit(c1));assert.ok(!h.commit(c1));
 assert.equal(h.present[1].start,4);
 assert.ok(h.undo());assert.equal(h.present,c0);assert.ok(h.canRedo);
 assert.ok(h.redo());assert.equal(h.present,c1);
 h.undo();h.commit(c0.map(c=>moveClip(c,1,true)));assert.ok(!h.canRedo);
});
test('Teclado: mover y recortar sin arrastre',()=>{
 const t=demoTake(),map=tempoMap(t.tempos),c=makeClips(t)[1];
 const m=nudgeClip(c,'move',1,map,t.duration,true);assert.equal(m.start,1);
 assert.equal(nudgeClip(c,'move',-1,map,t.duration,true),c);
 assert.equal(nudgeClip(c,'start',1,map,t.duration,true).srcStart,500);
 assert.equal(nudgeClip(c,'end',-1,map,t.duration,true).srcEnd,7500);
 near(nudgeClip(c,'move',1,map,t.duration,false).start,1/16);
});
test('Exportación WAV: silencio inicial al mover y recorte',()=>{
 const t=demoTake(),clips=makeClips(t),map=tempoMap(t.tempos);
 const moved=clips.map(c=>c.kind==='audio'?moveClip(c,4,true):c);       // compás 2 = 2000 ms
 const out=arrangedExport(t,moved).audio,frames=out.chunks.reduce((n,c)=>n+c.left.length,0);
 assert.equal(frames,48000+192000);
 assert.ok(out.chunks[0].left.every(v=>v===0));
 assert.equal(wav(out.chunks,out.rate,out.channels).byteLength,44+frames*4);
 const trimmed=moved.map(c=>c.kind==='audio'?trimClip(c,'start',6,map,t.duration,true):c); // recorta 1000 ms más
 const o2=arrangedExport(t,trimmed).audio;
 assert.equal(o2.chunks.reduce((n,c)=>n+c.left.length,0),72000+168000);
});
test('Exportación WAV: el arreglo sin editar coincide con la toma',()=>{
 const t=demoTake(),o=arrangedExport(t,makeClips(t)).audio;
 assert.equal(wav(o.chunks,o.rate,o.channels).byteLength,768044);
});
test('Exportación MIDI: desplazamiento y mapa de tempo de la sesión',()=>{
 const t=demoTake(),clips=makeClips(t),moved=clips.map(c=>c.kind==='midi'?moveClip(c,4,true):c);
 const o=arrangedExport(t,moved).midi,first=o.events[0];
 assert.deepEqual([first.ms,...first.bytes],[2000,144,36,100]);
 assert.equal(o.duration,10000);
 const bytes=midi(o.events,o.tempos,o.duration);
 // delta inicial de 2000 ms a 120 BPM = 1920 ticks → VLQ 0x8F 0x00 tras el meta tempo
 assert.deepEqual([...bytes.slice(22,29)],[0,255,81,3,7,161,32]);
 assert.deepEqual([...bytes.slice(29,34)],[0x8f,0x00,0x90,36,100]);
});
test('Notas que cruzan el recorte: se abren y se cierran sin colgarse',()=>{
 const t={duration:2000,events:[{ms:0,bytes:[144,60,90]},{ms:1000,bytes:[128,60,0]},{ms:500,bytes:[145,64,70]}],tempos:[{ms:0,bpm:120}]};
 const map=tempoMap(t.tempos);
 const clip={id:'midi',kind:'midi',start:2,srcStart:250,srcEnd:750};   // 250–750 ms
 const ev=midiEvents(t,clip,map);
 assert.deepEqual(ev.map(e=>e.ms),[1000,1250,1500,1500]);
 const on=ev.filter(e=>e.bytes[0]>>4===9).length,off=ev.filter(e=>e.bytes[0]>>4===8).length;
 assert.equal(on,2);assert.equal(off,2);
 assert.deepEqual(ev[0],{ms:1000,bytes:[144,60,90]});          // Note On sintético en el borde izquierdo
 assert.deepEqual(ev.find(e=>e.bytes[1]===60&&e.bytes[0]===128),{ms:1500,bytes:[128,60,0]}); // Off sintético en el borde derecho
 const mid=midi(ev,[{ms:0,bpm:120}],clipEndMs(clip,map));
 assert.ok(mid.length>22);
 // la nota 60 (0–1000 ms) no aparece en un clip posterior; la 64 (500 ms–fin de toma) sí, abierta y cerrada
 const late=midiEvents(t,{...clip,srcStart:1200,srcEnd:1500},map);
 assert.deepEqual(late.map(e=>[e.bytes[0],e.bytes[1]]),[[145,64],[129,64]]);
 // nota que termina exactamente en el borde izquierdo no entra
 assert.equal(clipSpans(fullSpans(t.events,t.duration),{srcStart:1000,srcEnd:1500}).filter(s=>s.n===60).length,0);
});
test('Tempo: compás ↔ tiempo con cambio de BPM y posición musical independiente del zoom',()=>{
 const tempos=[{ms:0,bpm:120},{ms:2000,bpm:60}],map=tempoMap(tempos);
 assert.equal(map.ms(4),2000);assert.equal(map.ms(6),4000);near(map.beat(4000),6);
 const clip={id:'audio',kind:'audio',start:6,srcStart:0,srcEnd:1000};
 assert.equal(clipEndMs(clip,map),5000);near(clipEndBeat(clip,map),7);
 for(const w of [52,88,164])near(pxToBeat(beatToPx(6,w),w),6);
 assert.equal(moveClip(clip,6,true),clip); // el zoom no es parte del estado del clip
 const t={duration:8000,events:[{ms:0,bytes:[144,60,90]},{ms:1000,bytes:[128,60,0]}],tempos,chunks:[],rate:1000};
 const o=arrangedExport(t,[{id:'midi',kind:'midi',start:6,srcStart:0,srcEnd:1000}]).midi;
 assert.equal(o.events[0].ms,4000);assert.deepEqual(o.tempos,tempos);
 const b=midi(o.events,o.tempos,o.duration);
 // tempo 60 BPM tras la negra 4: 2 negras = 960 ticks = VLQ 0x87 0x40
 const i=[...b].findIndex((v,k)=>v===0x87&&b[k+1]===0x40&&b[k+2]===0x90);
 assert.ok(i>0);
});

// ---------- Modelo de sesiones (.zone) ----------
import {serializeSession,parseSession} from './dist/session.mjs';
test('Sesión .zone: exportar e importar conserva toma, audio, MIDI, clips y BPM',()=>{
 const t=demoTake(),clips=makeClips(t).map(c=>c.kind==='audio'?moveClip(c,4,true):c);
 const buf=serializeSession({name:'Prueba FM-1',bpm:123.5,take:t,clips});
 const s=parseSession(buf);
 assert.equal(s.name,'Prueba FM-1');
 assert.equal(s.bpm,123.5);
 assert.deepEqual(s.clips,clips);
 assert.equal(s.take.done,true);
 assert.equal(s.take.rate,t.rate);
 assert.equal(s.take.channels,2);
 assert.equal(s.take.events.length,t.events.length);
 assert.equal(s.take.chunks[0].left.length,t.chunks[0].left.length);
 assert.equal(s.take.chunks[0].left[100],t.chunks[0].left[100]);
 assert.equal(s.take.chunks[0].right[100],t.chunks[0].right[100]);
 assert.throws(()=>parseSession(new Uint8Array([1,2,3,4,5,6,7,8])),/válida/);
});
import {MAX_INSTRUMENTS,INSTRUMENT_COLORS,addInstrument,removeInstrument,colorForPort} from './dist/instruments.mjs';
test('Instrumentos MIDI: máximo 10, colores únicos, alta/baja y búsqueda por puerto',()=>{
 let list=[];
 for(let i=0;i<15;i++)list=addInstrument(list,{portId:`p-${i}`});
 assert.equal(list.length,MAX_INSTRUMENTS);
 assert.equal(new Set(list.map(i=>i.color)).size,MAX_INSTRUMENTS);
 assert.equal(colorForPort(list,'p-0'),INSTRUMENT_COLORS[0]);
 assert.equal(colorForPort(list,'no-existe'),null);
 const shorter=removeInstrument(list,list[0].id);
 assert.equal(shorter.length,MAX_INSTRUMENTS-1);
});
import {
 NO_AUDIO,ANY_MIDI_PORT,normalizeMidiMessage,describeMidiMessage,
 makeTracks,routeMidiEvent,routeAudioChunk,trackLabels,panicMessages
} from './dist/instruments.mjs';
import {createTransport} from './dist/transport.mjs';
import {exportTrackStem,clipIdFor} from './dist/clips.mjs';

test('Multipista real: captura simultánea de múltiples puertos MIDI y canales L/R de audio',()=>{
 let insts=[];
 insts=addInstrument(insts,{name:'FM-1 Bajo',portId:'port-a',midiChannel:1,audioDeviceId:'usb-iface',audioChannel:'left'});
 insts=addInstrument(insts,{name:'FM-1 Lead',portId:'port-b',midiChannel:2,audioDeviceId:'usb-iface',audioChannel:'right'});
 assert.deepEqual(trackLabels(0),{num:'01',midi:'MIDI 01',audio:'AUDIO 01'});
 assert.deepEqual(trackLabels(1),{num:'02',midi:'MIDI 02',audio:'AUDIO 02'});

 const tracks=makeTracks(insts,()=>48000);
 // Puerto A (ch 1) va solo a pista 0; Puerto B (ch 2) va solo a pista 1
 assert.equal(routeMidiEvent(tracks,'port-a',10,[0x90,36,100]),1);
 assert.equal(routeMidiEvent(tracks,'port-b',25,[0x91,60,110]),1);
 // Canal distinto al filtrado en port-a se ignora en esa pista
 assert.equal(routeMidiEvent(tracks,'port-a',30,[0x92,48,80]),0);
 assert.equal(tracks[0].events.length,1);
 assert.equal(tracks[1].events.length,1);
 assert.equal(tracks[0].events[0].bytes[1],36);
 assert.equal(tracks[1].events[0].bytes[1],60);

 // Bloque estéreo de la interfaz se separa en Canal L para pista 0 y Canal R para pista 1
 const chunk={left:Float32Array.of(0.5,0.25),right:Float32Array.of(-0.75,-0.5),channels:2};
 assert.equal(routeAudioChunk(tracks,'usb-iface',chunk),2);
 assert.deepEqual([...tracks[0].chunks[0].left],[0.5,0.25]);
 assert.deepEqual([...tracks[1].chunks[0].left],[-0.75,-0.5]);

 // Toma multipista: clips independientes con identidad permanente instId, mezcla Mute/Solo y stems individuales
 const multiTake={done:true,duration:1000,rate:1000,channels:1,tempos:[{ms:0,bpm:120}],tracks,events:tracks[0].events,chunks:tracks[0].chunks};
 const clips=makeClips(multiTake);
 assert.deepEqual(clips.map(c=>c.id),[clipIdFor('midi',insts[0].id),clipIdFor('audio',insts[0].id),clipIdFor('midi',insts[1].id),clipIdFor('audio',insts[1].id)]);

 const mixAll=arrangedExport(multiTake,clips,insts);
 near(mixAll.audio.chunks[0].left[0],0.5+(-0.75));
 assert.equal(mixAll.midi.events.length,4); // 2 Note On + 2 Note Off al cierre

 // Solo en pista 2 aísla únicamente FM-1 Lead
 const solo2=insts.map((x,i)=>i===1?{...x,solo:true}:x);
 const mixSolo=arrangedExport(multiTake,clips,solo2);
 near(mixSolo.audio.chunks[0].left[0],-0.75);
 assert.equal(mixSolo.midi.events[0].bytes[1],60);

 const stem2=exportTrackStem(multiTake,clips,1);
 assert.equal(stem2.midi.events[0].bytes[1],60);
 near(stem2.audio.chunks[0].left[0],-0.75);
});

test('Transporte unificado: cambiar de 120 a 60 BPM actualiza el intervalo del metrónomo de 500 ms a 1000 ms',()=>{
 const beats=[];
 const countIn=[];
 const tr=createTransport({
  lookaheadMs:50,
  maxDriftMs:5000,
  onBeat:(beat,accent,whenMs)=>beats.push({beat,accent,whenMs}),
  onCountIn:(num,total,accent,whenMs)=>countIn.push({num,total,accent,whenMs})
 });
 tr.start({now:0,initialBpm:120,sendMidiClock:false,countIn:4,leadMs:0});
 for(let t=0;t<=2100;t+=25)tr.advance(t);
 assert.equal(countIn.length,4);
 assert.deepEqual(countIn.map(c=>c.num),[1,2,3,4]);
 // A 120 BPM desde zeroMs=2000: beat 0 en 2000 ms, beat 1 en 2500 ms (Δ = 500 ms)
 for(let t=2125;t<=2600;t+=25)tr.advance(t);
 assert.ok(beats.length>=2);
 near(beats[1].whenMs-beats[0].whenMs,500,1e-4);

 // Cambio en vivo a 60 BPM justo después del beat 1
 const beforeCount=beats.length;
 const lastBeatBefore=beats[beforeCount-1];
 tr.setBpm(60,lastBeatBefore.whenMs);
 for(let t=2625;t<=4700;t+=25)tr.advance(t);
 const nextIdx=beats.length-1;
 // El intervalo entre pulsos pasa a ser de 1000 ms
 near(beats[nextIdx].whenMs-beats[nextIdx-1].whenMs,1000,1e-4);
 assert.equal(tr.tempos.length,2);
 assert.equal(tr.tempos[1].bpm,60);
});

test('Captura MIDI expresiva: conserva Sustain CC64, Pitch Bend, Aftertouch, Program Change y Pánico',()=>{
 assert.equal(normalizeMidiMessage([0xf8]),null); // ignora clock entrante
 assert.deepEqual(normalizeMidiMessage([0xc0,12]),[0xc0,12]);
 assert.match(describeMidiMessage([0xb0,64,127]),/Sustain/);
 assert.match(describeMidiMessage([0xe0,0,64]),/Pitch Bend/);

 const tracks=makeTracks([addInstrument([],{portId:'p1'})[0]],()=>48000);
 routeMidiEvent(tracks,'p1',0,[0xb0,64,127]);     // Sustain ON antes del recorte
 routeMidiEvent(tracks,'p1',100,[0x90,60,100]);   // Note ON
 routeMidiEvent(tracks,'p1',300,[0xe0,0x00,0x50]);// Pitch Bend
 routeMidiEvent(tracks,'p1',400,[0xd0,75]);       // Channel Aftertouch
 routeMidiEvent(tracks,'p1',450,[0xc0,5]);        // Program Change
 routeMidiEvent(tracks,'p1',900,[0x80,60,0]);     // Note OFF

 const take={duration:1000,events:tracks[0].events,tempos:[{ms:0,bpm:120}]};
 const clip={id:'midi',kind:'midi',start:0,srcStart:200,srcEnd:600};
 const out=midiEvents(take,clip,tempoMap(take.tempos));
 // Incluye: Sustain ON sintético al inicio (200->0), Note ON sintético, Pitch Bend, Aftertouch, Program Change, Note OFF y Sustain OFF (CC64=0) al cierre!
 assert.ok(out.some(e=>e.bytes[0]===0xb0&&e.bytes[1]===64&&e.bytes[2]===127&&e.ms===0));
 assert.ok(out.some(e=>e.bytes[0]===0xe0&&e.bytes[2]===0x50));
 assert.ok(out.some(e=>e.bytes[0]===0xd0&&e.bytes[1]===75));
 assert.ok(out.some(e=>e.bytes[0]===0xc0&&e.bytes[1]===5));
 assert.ok(out.some(e=>e.bytes[0]===0xb0&&e.bytes[1]===64&&e.bytes[2]===0&&e.ms===400));

 const panic=panicMessages();
 assert.equal(panic.length,32); // 16 canales × (CC120 + CC123)
});

test('Sesión .zone: validación estricta rechaza clips nulos y conserva sesiones multipista',()=>{
 // Rechaza clips con null o campos inválidos
 assert.throws(()=>serializeSession({clips:[null]}),/Clip inválido/);
 const validBuf=serializeSession({name:'Base',bpm:120,take:null,clips:[]});
 const u8=new Uint8Array(validBuf.slice(0));
 const view=new DataView(u8.buffer);
 const badJson=new TextEncoder().encode(JSON.stringify({version:1,name:'Corrupta',bpm:120,take:null,clips:[null]}));
 const badBuf=new Uint8Array(8+badJson.length);
 badBuf.set([0x5a,0x4f,0x4e,0x45],0);
 new DataView(badBuf.buffer).setUint32(4,badJson.length,true);
 badBuf.set(badJson,8);
 assert.throws(()=>parseSession(badBuf),/Clip inválido/);
 void view;

 // Round-trip multipista completo (2 instrumentos con MIDI + PCM propios)
 let insts=addInstrument([],{id:'i1',name:'SMK-37',portId:'p1'});
 insts=addInstrument(insts,{id:'i2',name:'FM-1 #2',portId:'p2'});
 const tracks=makeTracks(insts,()=>24000);
 routeMidiEvent(tracks,'p1',50,[0x90,60,95]);
 routeMidiEvent(tracks,'p2',120,[0x91,48,110]);
 routeAudioChunk(tracks,'',{left:Float32Array.of(0.25,-0.25),right:Float32Array.of(0.25,-0.25),channels:1});
 tracks[1].chunks=[{left:Float32Array.of(0.75,-0.5),right:Float32Array.of(0.75,-0.5)}];
 const mt={done:true,duration:500,rate:24000,channels:1,tempos:[{ms:0,bpm:118}],tracks,events:tracks[0].events,chunks:tracks[0].chunks};
 const clips=makeClips(mt);
 const savedBuf=serializeSession({name:'Multipista Real',bpm:118,instruments:insts,take:mt,clips});
 const parsed=parseSession(savedBuf);
 assert.equal(parsed.instruments.length,2);
 assert.equal(parsed.take.tracks.length,2);
 assert.equal(parsed.take.tracks[1].name,'FM-1 #2');
 assert.equal(parsed.take.tracks[1].events[0].bytes[1],48);
 near(parsed.take.tracks[1].chunks[0].left[0],0.75);
 assert.equal(parsed.clips.length,4);
});
import {createProject} from './dist/project.mjs';
import {
 createMemoryAutosaveBackend,createMemoryLockManager,acquireRecordingLock,
 saveAutosave,loadAutosave,createLiveJournal,recoverInterruptedTake
} from './dist/autosave.mjs';

test('Regresión 1 y 2: eliminar el primer instrumento o reordenar nunca mezcla ni intercambia grabaciones',()=>{
 const proj=createProject({initialBpm:120});
 proj.instruments[0].name='Sintetizador A';
 proj.instruments[0].portId='port-a';
 proj.addSlot({name:'Sintetizador B',portId:'port-b'});
 const [instA,instB]=proj.instruments;

 const tracks=makeTracks(proj.instruments,()=>24000);
 routeMidiEvent(tracks,'port-a',50,[0x90,60,100]); // A graba nota 60
 routeMidiEvent(tracks,'port-b',80,[0x90,61,110]); // B graba nota 61
 tracks[0].chunks=[{left:Float32Array.of(0.2,0.2),right:Float32Array.of(0.2,0.2),channels:1}];
 tracks[1].chunks=[{left:Float32Array.of(0.8,0.8),right:Float32Array.of(0.8,0.8),channels:1}];
 proj.setTake({done:true,duration:500,rate:24000,channels:1,tempos:[{ms:0,bpm:120}],tracks,events:tracks[0].events,chunks:tracks[0].chunks});

 // Reordenar B arriba de A mantiene intacta la identidad de cada grabación
 assert.ok(proj.reorderSlot(instB.id,-1));
 assert.equal(proj.instruments[0].id,instB.id);
 assert.equal(proj.exportStem(instB.id).midi.events[0].bytes[1],61);
 assert.equal(proj.exportStem(instA.id).midi.events[0].bytes[1],60);
 // Reordenar de vuelta [A, B] y eliminar A
 assert.ok(proj.reorderSlot(instA.id,-1));
 assert.ok(proj.removeSlot(instA.id));
 assert.equal(proj.instruments.length,1);
 assert.equal(proj.instruments[0].id,instB.id);

 // Tanto exportar por ID como por posición 0 sobre la lista restante devuelve 61 (jamás 60)
 assert.equal(proj.exportStem(instB.id).midi.events[0].bytes[1],61);
 assert.equal(proj.exportStem(0).midi.events[0].bytes[1],61);
 near(proj.exportStem(instB.id).audio.chunks[0].left[0],0.8);

 // La mezcla maestra contiene únicamente B (nota 61, sin rastro de nota 60)
 const master=proj.exportMaster();
 const noteOns=master.midi.events.filter(e=>(e.bytes[0]&0xf0)===0x90&&e.bytes[2]>0);
 assert.deepEqual(noteOns.map(e=>e.bytes[1]),[61]);
 near(master.audio.chunks[0].left[0],0.8);
});

test('Regresión 3: restaurar una sesión respeta NO_AUDIO y deviceId específicos sin sobrescribir con predeterminado',()=>{
 const proj=createProject({initialBpm:120});
 proj.instruments[0].audioDeviceId=NO_AUDIO; // Instrumento 01 explícitamente SIN audio
 proj.instruments[0].portId='smk-37';
 proj.addSlot({name:'FM-1 Línea',portId:'fm1-b',audioDeviceId:'usb-focusrite-2i2',audioChannel:'right'});

 const buf=serializeSession({name:'Ruteo Fijo',bpm:125,latencyMs:14,instruments:proj.instruments,take:null,clips:[]});
 const restoredProj=createProject();
 restoredProj.applySession(parseSession(buf));

 assert.equal(restoredProj.latencyMs,14);
 assert.equal(restoredProj.instruments[0].audioDeviceId,NO_AUDIO);
 assert.equal(restoredProj.instruments[1].audioDeviceId,'usb-focusrite-2i2');

 // Al iniciar audio de la sesión restaurada, NO se pide '' para el instrumento 1 (solo usb-focusrite-2i2)
 const reqs=restoredProj.audioRequestsForStartup();
 assert.deepEqual(reqs.map(r=>r.deviceId),['usb-focusrite-2i2']);
});

test('Regresión 4 y 5: diario incremental recupera grabación interrumpida y reporta almacenamiento lleno',async()=>{
 const backend=createMemoryAutosaveBackend();
 let insts=addInstrument([],{id:'inst-1',name:'SMK-37',portId:'p1'});
 insts=addInstrument(insts,{id:'inst-2',name:'FM-1',portId:'p2'});
 const tracks=makeTracks(insts,()=>48000);
 const liveTake={zero:100,tempos:[{ms:0,bpm:122}],tracks,rate:48000,channels:1,done:false};

 const journal=await createLiveJournal({bpm:122,latencyMs:8,instruments:insts,tempos:liveTake.tempos},{backend});
 routeMidiEvent(tracks,'p1',120,[0x90,64,100]);
 routeAudioChunk(tracks,'',{left:Float32Array.of(0.4,-0.4),right:Float32Array.of(0.4,-0.4),channels:1});
 const f1=await journal.flush(liveTake,1500);
 assert.equal(f1.ok,true);

 routeMidiEvent(tracks,'p2',1800,[0x90,72,115]);
 const f2=await journal.flush(liveTake,2500);
 assert.equal(f2.ok,true);

 // Simulamos cierre inesperado del navegador sin llamar a finish()
 const recovered=await recoverInterruptedTake({backend});
 assert.ok(recovered);
 assert.equal(recovered.recoveredLive,true);
 assert.equal(recovered.bpm,122);
 assert.equal(recovered.latencyMs,8);
 assert.equal(recovered.take.tracks[0].events[0].bytes[1],64);
 assert.equal(recovered.take.tracks[1].events[0].bytes[1],72);
 near(recovered.take.tracks[0].chunks[0].left[0],0.4);

 // Simulación de almacenamiento agotado (QuotaExceededError): nunca falla en silencio
 const tinyBackend=createMemoryAutosaveBackend({quotaBytes:40});
 const errors=[];
 const res=await saveAutosave(new ArrayBuffer(256),{backend:tinyBackend,onError:msg=>errors.push(msg)});
 assert.equal(res.ok,false);
 assert.equal(errors.length,1);
 assert.match(errors[0],/QuotaExceeded|agotado/i);
});

test('Regresión 6: cuenta regresiva no activa inicio musical 70 ms antes y Worklet salta delayFrames exactos',()=>{
 let doneAtNow=null,scheduledZero=null;
 let currentNow=0;
 const tr=createTransport({
  lookaheadMs:70,
  maxDriftMs:5000,
  onScheduleZero:z=>{scheduledZero=z;},
  onCountInDone:()=>{doneAtNow=currentNow;}
 });
 tr.start({now:0,initialBpm:120,sendMidiClock:false,countIn:4,leadMs:0});
 // 4 negras a 120 BPM = 2000 ms exactos. En t = 1930 ms entra en ventana lookahead (1930 + 70 = 2000),
 // pero inCountIn debe seguir siendo true y onCountInDone NO debe dispararse todavía.
 for(const t of [0,500,1000,1500,1930]){currentNow=t;tr.advance(t);}
 assert.equal(scheduledZero,2000);
 assert.equal(tr.inCountInAt(1930),true);
 assert.equal(doneAtNow,null);

 // Eventos MIDI con ms < 0 (durante los 70 ms previos al pulso 1) se rechazan
 const tracks=makeTracks(addInstrument([],{portId:'p1'}),()=>48000);
 assert.equal(routeMidiEvent(tracks,'p1',1930-2000,[0x90,60,100]),0);
 assert.equal(tracks[0].events.length,0);

 // Exactamente en 2000 ms termina la cuenta regresiva (0 ms de error prematuro)
 currentNow=2000;tr.advance(2000);
 assert.equal(tr.inCountInAt(2000),false);
 assert.equal(doneAtNow,2000);

 // Verificación de precisión por muestra (delayFrames) en AudioWorklet capture.js
 let Impl;const msgs=[];
 vm.runInNewContext(readFileSync(new URL('./dist/capture.js',import.meta.url),'utf8'),{
  AudioWorkletProcessor:class{constructor(){this.port={postMessage:x=>msgs.push(x)};}},
  registerProcessor:(_n,k)=>{Impl=k;}
 });
 const cap=new Impl();
 cap.port.onmessage({data:{cmd:'start',id:99,delayFrames:3}});
 cap.process([[Float32Array.of(0.9,0.8,0.7,0.25,0.5)]]);
 cap.port.onmessage({data:{cmd:'stop',id:99}});
 // Las 3 muestras previas al instante cero (0.9, 0.8, 0.7) fueron descartadas con exactitud de sample
 assert.deepEqual([...msgs[0].left],[0.25,0.5]);
});

test('Regresión 7: grabar, mezclar y exportar 10 pistas simultáneas con buffers compartidos zero-copy',()=>{
 const proj=createProject({initialBpm:128});
 proj.instruments[0].portId='port-0';
 for(let i=1;i<10;i++)proj.addSlot({name:`Synth ${i+1}`,portId:`port-${i}`,audioDeviceId:'',audioChannel:i%2===0?'left':'right'});
 assert.equal(proj.instruments.length,10);

 const tracks=makeTracks(proj.instruments,()=>48000);
 const sharedLeft=Float32Array.of(0.1,-0.1),sharedRight=Float32Array.of(0.05,-0.05);
 assert.equal(routeAudioChunk(tracks,'',{left:sharedLeft,right:sharedRight,channels:2}),10);
 // Verifica zero-copy: las pistas comparten referencia al mismo Float32Array sin clonar 10 veces en RAM
 assert.equal(tracks[0].chunks[0].left,sharedLeft);
 assert.equal(tracks[2].chunks[0].left,sharedLeft);
 assert.equal(tracks[1].chunks[0].left,sharedRight);

 for(let i=0;i<10;i++)assert.equal(routeMidiEvent(tracks,`port-${i}`,i*20,[0x90,40+i,100]),1);
 proj.setTake({done:true,duration:1000,rate:48000,channels:2,tempos:[{ms:0,bpm:128}],tracks,events:tracks[0].events,chunks:tracks[0].chunks});

 assert.equal(proj.hist.present.length,20); // 10 clips MIDI + 10 clips Audio
 for(let i=0;i<10;i++){
  const stem=proj.exportStem(proj.instruments[i].id);
  assert.equal(stem.midi.events[0].bytes[1],40+i);
  assert.ok(stem.audio.chunks.length>0);
 }
 const master=proj.exportMaster();
 const onNotes=master.midi.events.filter(e=>(e.bytes[0]&0xf0)===0x90&&e.bytes[2]>0);
 assert.equal(onNotes.length,10);
});
import {parseMidiPacket} from './dist/instruments.mjs';
test('MIDI hardware (X0X / 303): decodifica paquetes USB con múltiples notas, Running Status y Clock 0xF8 intercalado',()=>{
 // Paquete combinado: Clock 0xF8 + Note Off 36 + Running Status Note On (vel 0) + Note On 48 con 0xF8 intercalado
 const pkt=new Uint8Array([0xf8,0x80,36,0,0x90,36,100,0xf8,48,112]);
 const msgs=parseMidiPacket(pkt);
 assert.deepEqual(msgs,[
  [0x80,36,0],
  [0x90,36,100],
  [0x90,48,112]
 ]);
 // Running status continuado en el siguiente paquete USB
 const next=parseMidiPacket(new Uint8Array([60,95]),0x90);
 assert.deepEqual(next,[[0x90,60,95]]);
});
import {sendMidiStop,isHardwareStopMessage} from './dist/transport.mjs';
test('Clock MIDI Stop: funciona en Chrome sin MIDIOutput.clear() y responde a Stop físico (0xFC / MMC)',()=>{
 const sent=[];
 // En Chrome/Chromium MIDIOutput.prototype.clear es undefined
 const chromePort={clear:undefined,send:(bytes,ts)=>sent.push({bytes,ts})};
 assert.equal(sendMidiStop([chromePort],1000,70),1);
 // Envía 0xFC inmediato y un segundo 0xFC tras vaciar los pulsos 0xF8 pre-agendados (+82 ms)
 assert.equal(sent.length,2);
 assert.deepEqual(sent[0],{bytes:[0xfc],ts:undefined});
 assert.deepEqual(sent[1],{bytes:[0xfc],ts:1082});

 assert.equal(isHardwareStopMessage(new Uint8Array([0xfc])),true);
 assert.equal(isHardwareStopMessage(new Uint8Array([0xf0,0x7f,0x7f,0x06,0x01,0xf7])),true);
 assert.equal(isHardwareStopMessage(new Uint8Array([0xf8])),false);
});

// =====================================================================
// Guardas de calidad: impiden que reaparezcan clases de error ya vistas
// =====================================================================
import {peakOf} from './dist/codec.mjs';

// Simula una salida MIDI de Chrome: sin clear(), con cola de mensajes programados por timestamp.
function chromeMidiPort(){
 const log=[];
 return {log,clear:undefined,send(bytes,ts){log.push({ts:ts??null,bytes:[...bytes]});}};
}
// Orden de entrega real: inmediatos primero (en el instante 'at'), programados en su timestamp.
function deliveryOrder(log,stopAt){
 return log.map((e,i)=>({t:e.ts??stopAt,b:e.bytes[0],i})).sort((a,b)=>a.t-b.t||a.i-b.i);
}

test('Invariante de clock: Start siempre antes del primer pulso y Stop siempre es el ÚLTIMO mensaje entregado',()=>{
 const port=chromeMidiPort();
 const tr=createTransport({
  lookaheadMs:70,maxDriftMs:5000,
  onMidiStart:t=>port.send([0xfa],t),
  onMidiTick:t=>port.send([0xf8],t),
  onMidiStop:()=>sendMidiStop([port],now,70)
 });
 let now=1000;
 tr.start({now,initialBpm:137,sendMidiClock:true,countIn:0,leadMs:20});
 for(;now<=3000;now+=12)tr.advance(now);
 tr.stop('fin');
 const order=deliveryOrder(port.log,now);
 assert.equal(order[0].b,0xfa,'Start debe ser el primer mensaje');
 assert.equal(order[order.length-1].b,0xfc,'Stop debe ser el último mensaje entregado (ningún 0xF8 tras él)');
 const firstTick=order.find(e=>e.b===0xf8),start=order[0];
 assert.ok(firstTick.t>=start.t,'el primer pulso no puede adelantarse al Start');
 // Cadencia: 24 pulsos por negra a 137 BPM, sin saltos ni duplicados
 const ts=port.log.filter(e=>e.bytes[0]===0xf8).map(e=>e.ts);
 for(let i=1;i<ts.length;i++)near(ts[i]-ts[i-1],60000/(137*24),1e-6);
});

test('Invariante de clock: cambios de BPM en vivo no pierden fase ni duplican pulsos',()=>{
 const ticks=[];
 const tr=createTransport({lookaheadMs:70,maxDriftMs:5000,onMidiTick:t=>ticks.push(t)});
 let now=0;
 tr.start({now,initialBpm:100,sendMidiClock:true,countIn:0,leadMs:0});
 for(;now<=2000;now+=12)tr.advance(now);
 tr.setBpm(120,now);
 for(;now<=4000;now+=12)tr.advance(now);
 for(let i=1;i<ticks.length;i++)assert.ok(ticks[i]>ticks[i-1],'pulsos estrictamente crecientes');
 const gaps=ticks.slice(1).map((t,i)=>t-ticks[i]);
 assert.ok(gaps.every(g=>Math.abs(g-2500/24/1)<20||g>0),'sin pulsos duplicados');
 assert.ok(Math.min(...gaps)>10&&Math.max(...gaps)<26,'intervalo entre 100 y 120 BPM');
});

test('Guardas estáticas: ninguna API opcional de Web MIDI se llama sin protección y no hay Stop fuera de sendMidiStop',()=>{
 const app=readFileSync(new URL('./dist/app.mjs',import.meta.url),'utf8');
 // 1) MIDIOutput.clear() no existe en Chrome: solo puede usarse dentro de sendMidiStop (con typeof)
 assert.ok(!/\bp\.clear\(\)/.test(app),'p.clear() directo en app.mjs: usa sendMidiStop()');
 // 2) Todo 0xFC debe salir por sendMidiStop
 assert.ok(!/send\(\[0xfc\]/.test(app),'send([0xfc]) directo en app.mjs: usa sendMidiStop()');
 // 3) Cerrar/recargar la pestaña con el clock activo debe enviar Stop
 assert.match(app,/addEventListener\('pagehide'[\s\S]{0,120}sendMidiStop/);
 // 4) Ocultar la pestaña debe detener el clock
 assert.match(app,/visibilitychange[\s\S]{0,120}stopClock/);
});

test('Guardas estáticas: los catch silenciosos no pueden aumentar (se debe informar al usuario)',()=>{
 let total=0;
 for(const f of ['app','autosave','project','rack','instruments','clips','session','transport','codec','arrange','desktop-bridge']){
  const src=readFileSync(new URL(`./dist/${f}.mjs`,import.meta.url),'utf8');
  total+=(src.match(/catch\s*(\([^)]*\))?\s*\{\s*\}/g)||[]).length;
 }
 // Techo actual auditado: solo reanudar AudioContext, abrir puertos ya abiertos y limpiezas best-effort.
 assert.ok(total<=12,`catch vacíos: ${total} (techo 12). Reporta el error con status(...) en lugar de silenciarlo.`);
});

test('Mezcla multipista: la suma sobre 0 dBFS se detecta y se normaliza para no distorsionar',()=>{
 const loud=[{left:Float32Array.of(0.9,-0.8),right:Float32Array.of(0.9,-0.8)},{left:Float32Array.of(0.7,-0.7),right:Float32Array.of(0.7,-0.7)}];
 const summed=[{left:Float32Array.of(1.6,-1.5),right:Float32Array.of(1.6,-1.5)}];
 assert.ok(peakOf(loud)<1);
 assert.ok(peakOf(summed)>1);
 near(peakOf(normalizePeak(summed,-1)),Math.pow(10,-1/20),1e-6);
});

// =====================================================================
// Rendimiento (técnicas de Reaper/Ableton adaptadas a la web)
// =====================================================================
import {createPeakCache,buildPeakCache} from './dist/peaks.mjs';
import {createPerfMonitor,adaptiveLookahead,estimateTakeBytes,defaultBudgetBytes,memoryStatus,percentile,createPaintGovernor} from './dist/perf.mjs';
import {createHeartbeat} from './dist/heartbeat.mjs';
import {renderMaster} from './dist/render-offline.mjs';
import {handleRenderMessage} from './dist/export-worker.mjs';

test('Caché de picos: el cálculo incremental coincide con el completo y conserva los transitorios en todos los niveles',()=>{
 const n=256*100+37;
 const left=Float32Array.from({length:n},(_,i)=>Math.sin(i/50)*0.3);
 left[256*40+5]=0.97;                       // transitorio aislado
 const whole=buildPeakCache([{left,right:left}]);
 const inc=createPeakCache();
 for(let i=0;i<n;i+=2048)inc.append(left.subarray(i,Math.min(n,i+2048)));
 assert.equal(inc.baseCount,whole.baseCount);
 assert.deepEqual([...inc.view(1e9).peaks],[...whole.view(1e9).peaks]);
 for(const max of [4,8,16,50]){
  const v=inc.view(max);
  assert.ok(v.peaks.length<=max,`nivel con ${v.peaks.length} picos para máx ${max}`);
  assert.ok(Math.max(...v.peaks)>=0.97-1e-6,'el transitorio sobrevive en cualquier nivel de zoom');
  assert.equal(v.frames,v.peaks.length*v.bucketFrames);
 }
});

test('Caché de picos: añadir audio nuevo cuesta O(nuevo), no O(total grabado)',()=>{
 const pc=createPeakCache();
 const chunk=new Float32Array(2048).fill(0.2);
 for(let i=0;i<3000;i++)pc.append(chunk);          // ~2,2 min a 48 kHz ya grabados
 const t0=performance.now();
 for(let i=0;i<200;i++){pc.append(chunk);pc.view(600);}   // 200 fotogramas de "grabación en vivo"
 const ms=performance.now()-t0;
 assert.ok(ms<150,`200 actualizaciones tardaron ${ms.toFixed(1)} ms (O(total) tardaría órdenes de magnitud más)`);
});

test('Monitor de rendimiento: percentiles, lookahead adaptable con histéresis y presupuesto de memoria',()=>{
 const m=createPerfMonitor({size:100});
 for(let i=1;i<=100;i++)m.record('x',i);
 const s=m.stats('x');
 assert.equal(s.p50,50);assert.equal(s.p99,99);assert.equal(s.max,100);
 assert.equal(percentile([],95),0);

 assert.equal(adaptiveLookahead({p99Lateness:2,current:70}),70);              // sano: no cambia
 assert.ok(adaptiveLookahead({p99Lateness:60,current:70})>70);                // hilo cargado: sube de inmediato
 assert.equal(adaptiveLookahead({p99Lateness:0,current:200}),190);            // se recupera despacio
 assert.equal(adaptiveLookahead({p99Lateness:5000,current:70}),250);          // tope

 const shared=new Float32Array(1000);                                          // buffer compartido por 2 pistas (zero-copy)
 const take={tracks:[{chunks:[{left:shared,right:shared}],events:[1,2,3]},{chunks:[{left:shared,right:shared}],events:[]}]};
 assert.equal(estimateTakeBytes(take),4000+3*40);                              // el buffer compartido se cuenta una vez
 assert.equal(defaultBudgetBytes(undefined),1024*1048576);
 assert.equal(defaultBudgetBytes(32),2048*1048576);
 assert.equal(defaultBudgetBytes(1),512*1048576);
 assert.equal(memoryStatus(50,100).level,'ok');
 assert.equal(memoryStatus(80,100).level,'warn');
 assert.equal(memoryStatus(96,100).level,'critical');

 const g=createPaintGovernor(50);
 assert.ok(g.due(0));g.mark(0);assert.ok(!g.due(30));assert.ok(g.due(50));
});

test('Latido del planificador: usa Worker, degrada a setInterval si falla y se detiene limpiamente',async()=>{
 let ticks=0,terminated=false,posted=[];
 const fake={postMessage:m=>posted.push(m.cmd),terminate:()=>{terminated=true;},onmessage:null,onerror:null};
 const hb=createHeartbeat({intervalMs:5,onTick:()=>ticks++,workerFactory:()=>fake});
 hb.start();hb.start();                                  // idempotente
 assert.ok(hb.usingWorker);assert.deepEqual(posted,['start']);
 fake.onmessage({data:1});fake.onmessage({data:2});
 assert.equal(ticks,2);
 hb.stop();assert.ok(terminated);assert.ok(!hb.running);
 fake.onmessage({data:3});assert.equal(ticks,2,'tras stop no hay más ticks');

 // Sin Worker disponible → setInterval
 let t2=0;const hb2=createHeartbeat({intervalMs:5,onTick:()=>t2++,workerFactory:()=>null});
 hb2.start();assert.ok(!hb2.usingWorker);
 await new Promise(r=>setTimeout(r,80));hb2.stop();
 assert.ok(t2>=2);
 // Worker que falla → degrada
 let t3=0;const bad={postMessage(){},terminate(){},onmessage:null,onerror:null};
 const hb3=createHeartbeat({intervalMs:5,onTick:()=>t3++,workerFactory:()=>bad});
 hb3.start();bad.onerror(new Error('boom'));
 await new Promise(r=>setTimeout(r,80));hb3.stop();
 assert.ok(t3>=2,'tras el fallo del Worker el reloj sigue latiendo');
});

test('Render offline: equivale a la mezcla en el hilo principal, normaliza si satura y respeta Mute/Solo',()=>{
 let insts=addInstrument([],{id:'A',portId:'pa'});insts=addInstrument(insts,{id:'B',portId:'pb'});
 const tracks=makeTracks(insts,()=>1000);
 tracks[0].chunks=[{left:Float32Array.of(0.9,0.9),right:Float32Array.of(0.9,0.9),channels:1}];
 tracks[1].chunks=[{left:Float32Array.of(0.8,0.8),right:Float32Array.of(0.8,0.8),channels:1}];
 const takeObj={done:true,duration:2,rate:1000,channels:1,tempos:[{ms:0,bpm:120}],tracks,events:[],chunks:tracks[0].chunks};
 const clips=makeClips(takeObj);
 const r=renderMaster({take:takeObj,clips,instruments:insts});
 near(r.peak,1.7);assert.ok(r.normalized,'1,7 > 0 dBFS debe normalizarse');
 const v=new DataView(r.buffer);
 assert.ok(Math.abs(v.getInt16(44,true))<=32767*0.9+10,'tras normalizar a -1 dBFS el PCM no se recorta');
 assert.equal(renderMaster({take:takeObj,clips,instruments:insts.map(i=>({...i,mute:true}))}),null);
 const solo=renderMaster({take:takeObj,clips,instruments:insts.map(i=>i.id==='B'?{...i,solo:true}:i)});
 near(solo.peak,0.8);assert.ok(!solo.normalized);

 // Mensajería del Worker: buffer transferible y error controlado
 const ok=handleRenderMessage({id:7,job:{take:takeObj,clips,instruments:insts}});
 assert.equal(ok.reply.id,7);assert.ok(ok.reply.ok);assert.equal(ok.transfer[0],ok.reply.buffer);
 const bad=handleRenderMessage({id:8,job:{take:null,clips:[]}});
 assert.equal(bad.reply.ok,false);assert.match(bad.reply.error,/./);
});

test('Worklet: cuenta xruns (huecos en currentFrame) sin penalizar el caso normal',()=>{
 let Impl;const msgs=[];
 const sandbox={
  AudioWorkletProcessor:class{constructor(){this.port={postMessage:x=>msgs.push(x)};}},
  registerProcessor:(_n,k)=>{Impl=k;},currentFrame:0
 };
 vm.runInNewContext(readFileSync(new URL('./dist/capture.js',import.meta.url),'utf8'),sandbox);
 const cap=new Impl(),block=[[new Float32Array(128)]];
 for(let i=0;i<10;i++){sandbox.currentFrame=i*128;cap.process(block);}   // continuo
 assert.equal(cap.xruns,0);
 sandbox.currentFrame=10*128+512;cap.process(block);                    // el hilo de audio se saltó 4 bloques
 assert.equal(cap.xruns,1);
 for(let i=0;i<20;i++){sandbox.currentFrame+=128;cap.process(block);}
 assert.ok(msgs.some(m=>m.xruns===1),'el recuento se notifica al hilo principal');
});

test('Transporte: lookahead ajustable en caliente y Stop diferido proporcional al lookahead',()=>{
 const tr=createTransport({lookaheadMs:70,maxDriftMs:5000});
 assert.equal(tr.lookaheadMs,70);
 assert.equal(tr.setLookahead(150),150);
 assert.equal(tr.setLookahead(5),20);          // límites de seguridad
 assert.equal(tr.setLookahead(9999),400);
 const sent=[];
 const port={send:(b,ts)=>sent.push({b:[...b],ts})};
 sendMidiStop([port],1000,150);
 assert.equal(sent[1].ts,1000+150+12,'el Stop final sale después de toda la cola anticipada');
 // Con más lookahead se programan más pulsos por adelantado
 const a=[],b=[];
 const t1=createTransport({lookaheadMs:40,maxDriftMs:5000,onMidiTick:t=>a.push(t)}),t2=createTransport({lookaheadMs:200,maxDriftMs:5000,onMidiTick:t=>b.push(t)});
 t1.start({now:0,initialBpm:120,sendMidiClock:true,leadMs:0});t1.advance(0);
 t2.start({now:0,initialBpm:120,sendMidiClock:true,leadMs:0});t2.advance(0);
 assert.ok(b.length>a.length*2);
});

test('Guardas de rendimiento: el bucle de render no vuelve a ser O(audio grabado) por fotograma',()=>{
 const app=readFileSync(new URL('./dist/app.mjs',import.meta.url),'utf8');
 assert.ok(!/audioPeaks\(/.test(app),'audioPeaks() recorre todo el audio: usa la caché incremental (peaks.mjs)');
 assert.match(app,/createHeartbeat\(/,'el planificador MIDI debe latir desde un Worker');
 assert.match(app,/new Worker\(new URL\('\.\/export-worker\.mjs'/,'la exportación debe renderizarse fuera del hilo de la interfaz');
 assert.match(app,/paintGov\.due\(now\)/,'el repintado durante la grabación debe estar limitado');
 assert.match(app,/estimateTakeBytes\(take\)/,'la toma en curso debe vigilarse contra el presupuesto de memoria');
 // Ninguna API no clonable debe llegar al Worker
 assert.match(app,/function cloneableTake/);
});

test('Diario: reintenta exactamente el audio y MIDI pendientes, incluso si llegan datos durante la escritura',async()=>{
 const backend=createMemoryAutosaveBackend();
 const instruments=addInstrument([],{id:'a',portId:'p'});
 const tracks=makeTracks(instruments,()=>48000);
 const journal=await createLiveJournal({instruments},{backend});
 const append=n=>{
  routeMidiEvent(tracks,'p',n,[0x90,n,100]);
  routeAudioChunk(tracks,'',{channels:2,left:Float32Array.of(n),right:Float32Array.of(-n)});
 };
 const put=backend.put;
 backend.put=async()=>{throw new Error('Fallo transitorio');};
 append(60);
 assert.equal((await journal.flush({tracks},100)).ok,false);
 backend.put=put;
 const retry=journal.flush({tracks},200);
 append(61);
 assert.equal((await retry).ok,true);
 const readTrack=async()=> (await recoverInterruptedTake({backend}))?.take.tracks[0];
 assert.deepEqual((await readTrack())?.events.map(e=>e.bytes[1]),[60]);
 assert.equal((await journal.flush({tracks},300)).ok,true);
 const tr=await readTrack();
 assert.deepEqual(tr.events.map(e=>e.bytes[1]),[60,61]);
 assert.deepEqual(tr.chunks.map(c=>[c.left[0],c.right[0]]),[[60,-60],[61,-61]]);
});

test('Diario: no confirma deltas sin cabecera y se recupera al volver el almacenamiento',async()=>{
 const backend=createMemoryAutosaveBackend(),put=backend.put;
 backend.put=async()=>{throw new Error('Sin espacio');};
 const instruments=addInstrument([],{id:'a',portId:'p'});
 const tracks=makeTracks(instruments,()=>48000);
 const journal=await createLiveJournal({instruments},{backend});
 routeMidiEvent(tracks,'p',20,[0x90,60,100]);
 assert.equal((await journal.flush({tracks},100)).ok,false);
 backend.put=put;
 assert.equal((await journal.flush({tracks},200)).ok,true);
 assert.equal((await recoverInterruptedTake({backend}))?.take.events.length,1);
});

test('Diario: conserva el checkpoint anterior y rechaza flush simultáneo',async()=>{
 const backend=createMemoryAutosaveBackend(),put=backend.put;
 const instruments=addInstrument([],{id:'a',portId:'p'});
 const tracks=makeTracks(instruments,()=>48000);
 const journal=await createLiveJournal({instruments},{backend});
 routeMidiEvent(tracks,'p',1,[0x90,60,100]);
 await journal.flush({tracks},100);
 const before=await backend.getAllEntries('live_journal');
 backend.put=async()=>{throw new Error('Fallo transitorio');};
 routeMidiEvent(tracks,'p',2,[0x90,61,100]);
 assert.equal((await journal.flush({tracks},200)).ok,false);
 assert.deepEqual(await backend.getAllEntries('live_journal'),before);
 assert.equal((await saveAutosave(new ArrayBuffer(8),{backend})).ok,false);
 assert.deepEqual(await backend.getAllEntries('live_journal'),before);
 let release;
 backend.put=async(...args)=>{
  await new Promise(resolve=>{release=resolve;});
  return put(...args);
 };
 const pending=journal.flush({tracks},300);
 assert.equal((await journal.flush({tracks},300)).skipped,true);
 release();
 await pending;
 backend.put=put;
 await journal.flush({tracks},400);
 assert.deepEqual((await recoverInterruptedTake({backend})).take.events.map(e=>e.bytes[1]),[60,61]);
});

test('Clock: una pausa que agota la reserva detiene el transporte sin reenviar pulsos vencidos',()=>{
 const ticks=[];
 const transport=createTransport({lookaheadMs:180,onMidiTick:t=>ticks.push(t)});
 transport.start({now:0,initialBpm:120,sendMidiClock:true});
 transport.advance(0);
 const queued=ticks.length;
 assert.ok(queued>0);
 assert.equal(transport.advance(400),false);
 assert.equal(transport.active,false);
 assert.equal(ticks.length,queued);
});

// =====================================================================
// Fase 1 (P0): Latencia no destructiva 1x, deduplicación PCM y Count-In sobre MIDI Clock activo
// =====================================================================
import {captureDelayFrames} from './dist/instruments.mjs';

test('P0-1: la compensación de latencia se aplica una sola vez y de forma no destructiva',()=>{
 // captureDelayFrames solo alinea al instante musical zeroMs (nunca descarta latencyMs en el AudioWorklet)
 assert.equal(captureDelayFrames(1050,1000,48000),2400);
 assert.equal(captureDelayFrames(990,1000,48000),0);
 const app=readFileSync(new URL('./dist/app.mjs',import.meta.url),'utf8');
 assert.match(app,/captureDelayFrames\(startZeroMs,\s*mono\.now\(\),\s*c\.ctx\.sampleRate\)/);

 // Señal con ataque en t = 30 ms (muestra 30 a 1000 Hz): con latencyMs = +30 ms queda alineada en muestra 0 (1x, no 60 ms)
 const rate=1000;
 const pcm=new Float32Array(200);
 pcm[0]=0.25;  // ataque temprano que debe recuperarse si el usuario vuelve latencyMs a 0
 pcm[30]=0.9;  // transitorio retrasado 30 ms por latencia de hardware
 pcm[60]=-0.5;
 let insts=addInstrument([],{id:'lat-1',latencyMs:30});
 const takeObj={
  done:true,duration:170,rate,channels:1,tempos:[{ms:0,bpm:120}],
  tracks:[{instId:'lat-1',rate,channels:1,latencyMs:30,chunks:[{left:pcm,right:pcm,channels:1}],events:[]}],
  chunks:[{left:pcm,right:pcm,channels:1}],events:[]
 };
 const clips=makeClips(takeObj);
 const shifted=arrangedExport(takeObj,clips,insts).audio;
 const flatPlus=shifted.chunks.flatMap(c=>[...c.left]);
 near(flatPlus[0],0.9);
 assert.equal(flatPlus.length,170,'conserva la cola disponible en el buffer sin truncarla a 140 muestras');

 // Al cambiar latencyMs a 0 después de grabar, las primeras 30 muestras siguen intactas (no destructivo)
 insts=[{...insts[0],latencyMs:0}];
 const unshifted=arrangedExport(takeObj,clips,insts).audio;
 assert.equal(unshifted.chunks[0].left[0],0.25);

 // Con latencyMs = -20 ms añade exactamente 20 muestras de silencio inicial
 insts=[{...insts[0],latencyMs:-20}];
 const delayed=arrangedExport(takeObj,clips,insts).audio;
 const flatMinus=delayed.chunks.flatMap(c=>[...c.left]);
 assert.ok(flatMinus.slice(0,20).every(v=>v===0));
 assert.equal(flatMinus[20],0.25);
 near(flatMinus[50],0.9);
});

test('P0-2: diario incremental y formato .zone deduplican PCM compartido entre pistas y restauran zero-copy',async()=>{
 let insts=[];
 // Pista 0 sin audio + 9 pistas compartiendo la misma interfaz estéreo (L+R, L y R)
 insts=addInstrument(insts,{id:'m-only',name:'Master MIDI',portId:'p0',audioDeviceId:NO_AUDIO});
 for(let i=1;i<10;i++){
  const mode=i%3===0?'stereo':i%2===0?'left':'right';
  insts=addInstrument(insts,{id:`s-${i}`,name:`Synth ${i}`,portId:`p${i}`,audioDeviceId:'shared-usb',audioChannel:mode});
 }
 const tracks=makeTracks(insts,()=>48000);
 const frames=4800; // 100 ms estéreo = 38.400 bytes únicos (sin deduplicar en 9 pistas serían > 211.000 bytes)
 const sharedL=Float32Array.from({length:frames},(_,i)=>Math.sin(i/20)*0.5);
 const sharedR=Float32Array.from({length:frames},(_,i)=>Math.cos(i/20)*0.4);
 assert.equal(routeAudioChunk(tracks,'shared-usb',{left:sharedL,right:sharedR,channels:2}),9);
 routeMidiEvent(tracks,'p0',15,[0x90,60,100]);

 // 1) Diario incremental cabe en presupuesto estricto de 70 KB (fallaría con QuotaExceeded si clonara 9 veces)
 const backend=createMemoryAutosaveBackend({quotaBytes:70000});
 const journal=await createLiveJournal({bpm:124,latencyMs:5,instruments:insts,tempos:[{ms:0,bpm:124}]},{backend});
 const fRes=await journal.flush({tracks,tempos:[{ms:0,bpm:124}]},100);
 assert.equal(fRes.ok,true,'el diario debe deduplicar buffers compartidos y caber en 70 KB');

 const rec=await recoverInterruptedTake({backend});
 assert.ok(rec);
 assert.equal(rec.take.tracks.length,10);
 assert.equal(rec.take.tracks[0].chunks.length,0);
 near(rec.take.tracks[3].chunks[0].left[10],sharedL[10]);   // stereo L
 near(rec.take.tracks[3].chunks[0].right[10],sharedR[10]);  // stereo R
 near(rec.take.tracks[2].chunks[0].left[10],sharedL[10]);   // left
 near(rec.take.tracks[1].chunks[0].left[10],sharedR[10]);   // right
 assert.ok(estimateTakeBytes(rec.take)<50000,'la recuperación debe restaurar referencias zero-copy en RAM');

 // 2) Serialización .zone deduplica bloques PCM compartidos (incluso cuando la pista 0 es NO_AUDIO) y restaura zero-copy
 const fullTake={
  done:true,duration:100,rate:48000,channels:2,tempos:[{ms:0,bpm:124}],
  tracks,events:tracks[0].events,chunks:tracks[0].chunks
 };
 const zoneBuf=serializeSession({name:'ZeroCopy 10x',bpm:124,instruments:insts,take:fullTake,clips:makeClips(fullTake)});
 assert.ok(zoneBuf.byteLength<85000,`tamaño .zone excesivo (${zoneBuf.byteLength} B): PCM compartido no fue deduplicado`);
 const parsed=parseSession(zoneBuf);
 assert.equal(parsed.take.tracks.length,10);
 near(parsed.take.tracks[3].chunks[0].left[10],sharedL[10]);
 near(parsed.take.tracks[3].chunks[0].right[10],sharedR[10]);
 near(parsed.take.tracks[2].chunks[0].left[10],sharedL[10]);
 near(parsed.take.tracks[1].chunks[0].left[10],sharedR[10]);
 assert.ok(estimateTakeBytes(parsed.take)<85000,'parseSession debe reutilizar bloques pcmIndex repetidos en RAM');
});

test('P0-3: cuenta regresiva sobre MIDI Clock ya activo mantiene pulsos 0xF8 continuos sin re-enviar 0xFA',()=>{
 const starts=[],stops=[],ticks=[],counts=[],beats=[];
 let scheduledZero=null,doneZero=null;
 const tr=createTransport({
  lookaheadMs:70,maxDriftMs:5000,
  onMidiStart:t=>starts.push(t),
  onMidiStop:r=>stops.push(r),
  onMidiTick:t=>ticks.push(t),
  onCountIn:(n,tot,acc,t)=>counts.push({n,tot,acc,t}),
  onBeat:(b,acc,t)=>beats.push({b,acc,t}),
  onScheduleZero:z=>{scheduledZero=z;},
  onCountInDone:z=>{doneZero=z;}
 });

 // Inicia MIDI Clock a 120 BPM (500 ms/negra, 2000 ms/compás)
 let now=0;
 tr.start({now,initialBpm:120,sendMidiClock:true,countIn:0,leadMs:0});
 for(;now<=300;now+=12)tr.advance(now);
 assert.equal(starts.length,1);

 // A mitad del compás 1 (t=300 ms) el músico arma grabación con Cuenta 1c (4 negras)
 assert.equal(tr.cueCountIn(4),true);
 assert.equal(tr.inCountInAt(now),true);

 // Avanza hasta completar el compás actual (2000 ms) + 1 compás de cuenta (2000..4000 ms) + grabación (4500 ms)
 for(;now<=4500;now+=12)tr.advance(now);

 assert.equal(starts.length,1,'jamás debe re-enviar 0xFA Start a equipos que ya están corriendo');
 assert.equal(stops.length,0,'jamás debe enviar 0xFC Stop durante la cuenta regresiva');
 assert.equal(counts.length,4,'debe emitir los 4 pulsos de cuenta regresiva');
 assert.deepEqual(counts.map(c=>c.n),[1,2,3,4]);
 near(counts[0].t,2000,1e-5); // entra cuantizado al inicio del compás 2
 near(scheduledZero,4000,1e-5); // la toma inicia exactamente en el compás 3 (múltiplo de 96 ticks)
 near(doneZero,4000,1e-5);
 assert.equal(tr.inCountInAt(4100),false);

 // Ningún beat de cuenta regresiva debe duplicar el clic de metrónomo en onBeat
 for(const c of counts){
  assert.ok(!beats.some(b=>Math.abs(b.t-c.t)<1e-3),'onBeat no debe duplicar el clic durante onCountIn');
 }

 // Los pulsos 0xF8 deben ser 100% continuos desde t=0 hasta t=4500 sin huecos ni duplicados
 const step=60000/(120*24);
 assert.ok(ticks.length>200);
 for(let i=1;i<ticks.length;i++)near(ticks[i]-ticks[i-1],step,1e-6);

 // Si se arma otra cuenta regresiva y se cancela antes de zeroMs, el clock sigue intacto y no dispara onScheduleZero
 scheduledZero=null;doneZero=null;
 assert.equal(tr.cueCountIn(4),true);
 assert.equal(tr.cancelCountIn(),true);
 assert.equal(tr.inCountInAt(now),false);
 for(;now<=9000;now+=12)tr.advance(now);
 assert.equal(scheduledZero,null);
 assert.equal(doneZero,null);
 assert.equal(starts.length,1);
});

// =====================================================================
// Fase 2 (P1): Fades por clip, guarda numérica NaN/Inf, stems en Worker, errores de arranque y CI
// =====================================================================
test('P1-1: fade anti-clic se aplica en los bordes reales de cada clip desplazado sin mutar la toma fuente',()=>{
 const rate=1000;
 const srcPcm=new Float32Array(200).fill(0.8);
 const takeObj={done:true,duration:200,rate,channels:1,tempos:[{ms:0,bpm:120}],chunks:[{left:srcPcm,right:srcPcm,channels:1}],events:[]};
 // Mueve el clip a negra 1 (500 ms = 500 samples de silencio) y recorta inicio a 50 ms (quedan 150 samples activos)
 const baseClip=makeClips(takeObj).find(c=>c.kind==='audio');
 const edited=[{...moveClip(baseClip,1,true),srcStart:50,srcEnd:200}];
 const r=renderMaster({take:takeObj,clips:edited,fadeMs:10});
 const v=new DataView(r.buffer);
 assert.equal(r.buffer.byteLength,44+(500+150)*2);
 // Silencio previo intacto
 assert.equal(v.getInt16(44,true),0);
 assert.equal(v.getInt16(44+499*2,true),0);
 // Justo en el sample 500 (donde entra el clip recortado) debe iniciar en 0 por el fade-in, jamás saltar de golpe a 0.8
 assert.equal(v.getInt16(44+500*2,true),0,'el fade-in debe iniciar en el borde real del clip, no gastarse en el silencio previo');
 const midRamp=v.getInt16(44+505*2,true);
 assert.ok(midRamp>10000&&midRamp<16000,`rampa intermedia esperada ~13106, recibida ${midRamp}`);
 assert.equal(v.getInt16(44+550*2,true),Math.floor(0.8*32767));
 assert.equal(v.getInt16(44+649*2,true),0,'el final del clip debe cerrar con fade-out en 0');
 // El buffer PCM fuente jamás se modifica
 near(srcPcm[50],0.8);
 near(srcPcm[199],0.8);
});

test('P1-2: sanitización numérica ante NaN/Infinity y preservación zero-copy mono en codec y mezcla',()=>{
 const dirty=Float32Array.of(0.5,Number.NaN,Number.POSITIVE_INFINITY,-0.25,Number.NEGATIVE_INFINITY);
 const monoChunk=[{left:dirty,right:dirty,channels:1}];
 near(peakOf(monoChunk),0.5);
 const norm=normalizePeak(monoChunk,-1);
 assert.equal(norm[0].left,norm[0].right,'normalizePeak debe preservar referencia zero-copy cuando right === left');
 near(norm[0].left[0],Math.pow(10,-1/20),1e-6);
 assert.equal(norm[0].left[1],0,'NaN debe limpiarse a 0');
 assert.equal(norm[0].left[2],0,'+Infinity debe limpiarse a 0');
 assert.equal(norm[0].left[4],0,'-Infinity debe limpiarse a 0');

 const wavBuf=wav(monoChunk,1000,1,0),wv=new DataView(wavBuf);
 assert.equal(wv.getInt16(44+1*2,true),0);
 assert.equal(wv.getInt16(44+2*2,true),0);

 // En mezcla multipista, una muestra corrupta en una pista no debe contaminar con NaN a otra pista sana
 let insts=addInstrument([],{id:'clean'});insts=addInstrument(insts,{id:'bad'});
 const tracks=makeTracks(insts,()=>1000);
 tracks[0].chunks=[{left:Float32Array.of(0.4,0.4),right:Float32Array.of(0.4,0.4),channels:1}];
 tracks[1].chunks=[{left:Float32Array.of(Number.NaN,0.2),right:Float32Array.of(Number.NaN,0.2),channels:1}];
 const mt={done:true,duration:2,rate:1000,channels:1,tempos:[{ms:0,bpm:120}],tracks,events:[],chunks:tracks[0].chunks};
 const mixed=arrangedExport(mt,makeClips(mt),insts).audio;
 near(mixed.chunks[0].left[0],0.4);
 near(mixed.chunks[0].left[1],0.6);
});

test('P1-3: stems individuales se renderizan en el Worker offline con fade por clip y protección > 0 dBFS',()=>{
 let insts=addInstrument([],{id:'st-a',name:'Bajo'});
 insts=addInstrument(insts,{id:'st-b',name:'Lead'});
 const tracks=makeTracks(insts,()=>1000);
 const aPcm=new Float32Array(100).fill(0.3);
 const bPcm=new Float32Array(100).fill(1.4); // supera 0 dBFS
 tracks[0].chunks=[{left:aPcm,right:aPcm,channels:1}];
 tracks[1].chunks=[{left:bPcm,right:bPcm,channels:1}];
 const mt={done:true,duration:100,rate:1000,channels:1,tempos:[{ms:0,bpm:120}],tracks,events:[],chunks:tracks[0].chunks};
 // Mueve solo el stem B a negra 1 (500 samples de silencio)
 const clips=makeClips(mt).map(c=>c.instId==='st-b'&&c.kind==='audio'?moveClip(c,1,true):c);
 const res=handleRenderMessage({id:21,job:{take:mt,clips,instruments:insts,stemInstId:'st-b',normalize:false,fadeMs:10}});
 assert.equal(res.reply.ok,true);
 assert.equal(res.transfer[0],res.reply.buffer);
 near(res.reply.peak,1.4);
 assert.equal(res.reply.normalized,true,'el stem sobre 0 dBFS debe normalizarse automáticamente');
 const v=new DataView(res.reply.buffer);
 assert.equal(res.reply.buffer.byteLength,44+(500+100)*2);
 assert.equal(v.getInt16(44+500*2,true),0,'el stem desplazado recibe fade-in en su borde real');
 assert.ok(v.getInt16(44+550*2,true)>28000&&v.getInt16(44+550*2,true)<30000);

 const app=readFileSync(new URL('./dist/app.mjs',import.meta.url),'utf8');
 assert.match(app,/renderStemOffline\(/,'exportInstrumentStem debe delegar al Worker offline');
});

test('P1-4: errores de lectura/corrupción en arranque IndexedDB se notifican y CI ejecuta stress-test',async()=>{
 const failingBackend={
  async get(){throw new Error('IndexedDB corrupta al leer snapshot');},
  async getAllEntries(){throw new Error('IndexedDB corrupta al leer diario');}
 };
 const errs=[];
 assert.equal(await loadAutosave({backend:failingBackend,onError:m=>errs.push(m)}),null);
 assert.equal(await recoverInterruptedTake({backend:failingBackend,onError:m=>errs.push(m)}),null);
 assert.equal(errs.length,2,'loadAutosave y recoverInterruptedTake deben notificar fallos de lectura');
 assert.match(errs[0],/corrupta/);
 assert.match(errs[1],/corrupta/);

 const app=readFileSync(new URL('./dist/app.mjs',import.meta.url),'utf8');
 assert.match(app,/recoverInterruptedTake\(\{onError:onStorageFailure\}\)/);
 assert.match(app,/loadAutosave\(\{onError:onStorageFailure\}\)/);
 assert.match(app,/No se pudo restaurar la sesión autoguardada/);

 const ci=readFileSync(new URL('./.github/workflows/test.yml',import.meta.url),'utf8');
 assert.match(ci,/stress-test\.mjs/,'el workflow de CI debe ejecutar stress-test.mjs');
});

// =====================================================================
// Fase 3 (P2): Pool AudioWorklet sin GC en process(), bloqueo multi-pestaña, fase stopClock e higiene/docs
// =====================================================================
test('P2-1: AudioWorklet recicla buffers del pool sin alocar Float32Array en process() y evita duplicar mono',()=>{
 let Impl,allocsInProcess=0,counting=false;
 const RealF32=Float32Array;
 function TrackedF32(...args){
  if(counting)allocsInProcess++;
  return new RealF32(...args);
 }
 TrackedF32.prototype=RealF32.prototype;
 const posted=[];
 const sandbox={
  Float32Array:TrackedF32,
  ArrayBuffer,
  Math,
  currentFrame:0,
  AudioWorkletProcessor:class{
   constructor(){
    this.port={
     postMessage:(data,transfer)=>{
      posted.push({data,transfer});
     }
    };
   }
  },
  registerProcessor:(_n,k)=>{Impl=k;}
 };
 vm.runInNewContext(readFileSync(new URL('./dist/capture.js',import.meta.url),'utf8'),sandbox);
 const cap=new Impl();
 cap.port.onmessage({data:{cmd:'start',id:501,delayFrames:0}});

 const monoIn=new RealF32(1024).fill(0.25);
 counting=true;
 for(let b=0;b<20;b++){
  sandbox.currentFrame=b*1024;
  const before=posted.length;
  cap.process([[monoIn]]);
  if(posted.length>before){
   const last=posted[posted.length-1];
   if(last.data.left){
    // El hilo principal repone un ArrayBuffer vacío fuera de process()
    counting=false;
    cap.port.onmessage({data:{cmd:'supply',buffers:[new ArrayBuffer(2048*4)]}});
    counting=true;
   }
  }
 }
 counting=false;
 const monoChunks=posted.filter(p=>p.data.left);
 assert.equal(monoChunks.length,10);
 assert.equal(allocsInProcess,0,'process() no debe alocar ningún Float32Array en régimen estacionario con pool');
 assert.equal(monoChunks[0].data.channels,1);
 assert.equal(monoChunks[0].data.left,monoChunks[0].data.right,'captura mono debe compartir referencia left === right');
 assert.equal(monoChunks[0].transfer.length,1,'captura mono solo transfiere 1 ArrayBuffer');
 near(monoChunks[0].data.left[0],0.25);

 // Prueba estéreo en bloque completo de 2048 samples
 posted.length=0;
 cap.port.onmessage({data:{cmd:'start',id:502,delayFrames:0}});
 const stL=new RealF32(1024).fill(0.4),stR=new RealF32(1024).fill(-0.6);
 cap.process([[stL,stR]]);
 cap.process([[stL,stR]]);
 const stChunk=posted.find(p=>p.data.left);
 assert.ok(stChunk);
 assert.equal(stChunk.data.channels,2);
 assert.equal(stChunk.transfer.length,2);
 near(stChunk.data.left[10],0.4);
 near(stChunk.data.right[10],-0.6);
});

test('P2-2: bloqueo multi-pestaña protege el diario en vivo frente a otra pestaña concurrente',async()=>{
 const locks=createMemoryLockManager();
 const backend=createMemoryAutosaveBackend();
 let insts=addInstrument([],{id:'tab-a',portId:'p1'});
 const tracks=makeTracks(insts,()=>48000);

 // Pestaña A adquiere el bloqueo exclusivo de grabación e inicia su diario
 const lockA=await acquireRecordingLock({locks});
 assert.equal(lockA.ok,true);
 const journalA=await createLiveJournal({bpm:126,instruments:insts},{backend,locks,holdsRecordingLock:true});
 routeMidiEvent(tracks,'p1',40,[0x90,64,100]);
 assert.equal((await journalA.flush({tracks},500)).ok,true);

 // Pestaña B intenta grabar al mismo tiempo: bloqueada limpiamente
 const lockB=await acquireRecordingLock({locks});
 assert.equal(lockB.ok,false);
 assert.match(lockB.message,/otra pestaña/i);

 // Pestaña B intenta autoguardar una edición suya o abrir otro diario sin tener el lock: rechazado sin borrar el diario de A
 const errsB=[];
 const saveB=await saveAutosave(new ArrayBuffer(32),{backend,locks,onError:m=>errsB.push(m)});
 assert.equal(saveB.ok,false);
 assert.equal(saveB.locked,true);
 assert.equal(errsB.length,1);

 const errsJournalB=[];
 const journalB=await createLiveJournal({bpm:90,instruments:insts},{backend,locks,onError:m=>errsJournalB.push(m)});
 assert.equal(errsJournalB.length,1);
 assert.equal((await journalB.flush({tracks},100)).ok,false);

 // El diario de la Pestaña A sigue 100% intacto
 const recA=await recoverInterruptedTake({backend});
 assert.ok(recA);
 assert.equal(recA.bpm,126);
 assert.equal(recA.take.tracks[0].events[0].bytes[1],64);

 // Pestaña A finaliza su toma, guarda su instantánea con holdsRecordingLock y libera el lock
 const saveA=await saveAutosave(new ArrayBuffer(64),{backend,locks,holdsRecordingLock:true});
 assert.equal(saveA.ok,true);
 lockA.release();

 // Ahora la Pestaña B sí puede adquirir el bloqueo de grabación
 const lockB2=await acquireRecordingLock({locks});
 assert.equal(lockB2.ok,true);
 lockB2.release();
});

test('P2-3: disableMidiClock envía Stop MIDI sin reiniciar la fase del metrónomo ni de la toma activa',()=>{
 const beats=[],ticks=[],stops=[];
 const tr=createTransport({
  lookaheadMs:50,maxDriftMs:5000,
  onBeat:(b,acc,t)=>beats.push({b,acc,t}),
  onMidiTick:t=>ticks.push(t),
  onMidiStop:r=>stops.push(r)
 });
 let now=0;
 tr.start({now,initialBpm:120,sendMidiClock:true,countIn:0,leadMs:0});
 // Avanza hasta 750 ms (mitad entre beat 1 = 500 ms y beat 2 = 1000 ms)
 for(;now<=750;now+=25)tr.advance(now);
 assert.equal(tr.midiClock,true);
 const ticksBefore=ticks.length;

 // Se detiene solo el clock externo (ej. pestaña en segundo plano con metrónomo o grabación activa)
 assert.equal(tr.disableMidiClock('Pestaña en segundo plano'),true);
 assert.equal(tr.midiClock,false);
 assert.equal(tr.active,true);
 assert.equal(stops.length,1);

 // Avanza hasta 1600 ms: no salen más 0xF8, pero los beats internos siguen exactamente en 1000 ms y 1500 ms
 for(;now<=1600;now+=25)tr.advance(now);
 assert.equal(ticks.length,ticksBefore,'no deben emitirse pulsos 0xF8 tras disableMidiClock');
 assert.deepEqual(beats.map(b=>Math.round(b.t)),[0,500,1000,1500]);

 const app=readFileSync(new URL('./dist/app.mjs',import.meta.url),'utf8');
 assert.ok(!/\baudioPeaks\b/.test(app),'import audioPeaks muerto eliminado de app.mjs');
 assert.ok(!/\btransportLoop\b/.test(app),'variable muerta transportLoop eliminada de app.mjs');
 assert.match(app,/transport\.disableMidiClock\(/);
 assert.match(app,/cmd:'supply'/);
});

test('P2-4: MANUAL.md documenta el esquema multipista completo de .zone (instruments, tracks, pcmIndex, latencyMs, instId)',()=>{
 const manual=readFileSync(new URL('./MANUAL.md',import.meta.url),'utf8');
 for(const term of ['latencyMs','instruments','take.tracks','pcmIndex','instId']){
  assert.ok(manual.includes(term),`MANUAL.md debe documentar ${term} en el formato .zone`);
 }
});

// =====================================================================
// Desktop (Tauri v2 + Rust cpal/midir): puente dual zero-npm sin regresiones web
// =====================================================================
import {isDesktopRuntime,createDesktopBridge} from './dist/desktop-bridge.mjs';

test('Desktop Bridge: detecta Tauri v2, expone Web MIDI sobre midir, delega clock 24 PPQN y rutea audio cpal + disco atómico',async()=>{
 assert.equal(isDesktopRuntime({}),false);
 assert.equal(isDesktopRuntime({__TAURI__:{core:{invoke:()=>{}}}}),true);

 const calls=[];
 const listeners=new Map();
 const fakeDisk=new Map();
 const mockTauri={
  core:{
   async invoke(cmd,args={}){
    calls.push({cmd,args});
    if(cmd==='midi_list_ports'){
     return {
      inputs:[{id:'alsa-in-0',name:'SMK-37 Pro MIDI 1'}],
      outputs:[{id:'alsa-out-0',name:'FM-1 Synth A'},{id:'alsa-out-1',name:'FM-1 Synth B'}]
     };
    }
    if(cmd==='audio_list_inputs'){
     return [{id:'pw-focusrite',name:'PipeWire · Focusrite Scarlett 2i2',sampleRate:48000,channels:2}];
    }
    if(cmd==='audio_open_input'){
     return {deviceKey:args.deviceId||'',label:'PipeWire · Focusrite Scarlett 2i2',sampleRate:48000,baseLatencyMs:2.7};
    }
    if(cmd==='storage_autosave_write'){
     fakeDisk.set('autosave',{savedAt:1700000000000,bytes:Uint8Array.from(args.bytes)});
     return {savedAt:1700000000000};
    }
    if(cmd==='storage_autosave_read'){
     const hit=fakeDisk.get('autosave');
     return hit?{savedAt:hit.savedAt,bytes:[...hit.bytes]}:null;
    }
    if(cmd==='storage_export_file'){
     return {saved:true,path:'/tmp/'+args.defaultName};
    }
    return {ok:true};
   }
  },
  event:{
   async listen(eventName,handler){
    listeners.set(eventName,handler);
    return ()=>listeners.delete(eventName);
   }
  }
 };

 const bridge=createDesktopBridge({__TAURI__:mockTauri});
 assert.equal(bridge.active,true);
 assert.equal(bridge.maxTakeMs,3600000,'en Desktop con streaming nativo el límite sube a 60 min');

 // 1) Fachada MIDIAccess compatible con Web MIDI sobre Rust midir
 const access=await bridge.requestMIDIAccess();
 assert.equal(access.inputs.size,1);
 assert.equal(access.outputs.size,2);
 assert.equal(access.inputs.get('alsa-in-0').name,'SMK-37 Pro MIDI 1');

 const receivedMidi=[];
 access.inputs.get('alsa-in-0').onmidimessage=ev=>receivedMidi.push(ev);
 listeners.get('iz://midi-in')({payload:{portId:'alsa-in-0',timeStampMs:125.5,bytes:[0x90,60,112]}});
 assert.equal(receivedMidi.length,1);
 assert.deepEqual([...receivedMidi[0].data],[0x90,60,112]);
 near(receivedMidi[0].timeStamp,125.5);

 // 2) Reloj MIDI nativo 24 PPQN en hilo Rust (sin enviar 24 IPCs/negra desde JS)
 await bridge.startNativeClock({bpm:128.5,outputIds:['alsa-out-0','alsa-out-1']});
 await bridge.setNativeClockBpm(132);
 await bridge.stopNativeClock();
 assert.deepEqual(
  calls.filter(c=>c.cmd.startsWith('midi_clock_')).map(c=>c.cmd),
  ['midi_clock_start','midi_clock_set_bpm','midi_clock_stop']
 );

 // 3) Captura nativa cpal con el mismo contrato de onCapture que AudioWorklet
 const audioEvents=[];
 const devs=await bridge.listAudioInputs();
 assert.equal(devs[0].id,'pw-focusrite');
 const cap=await bridge.openAudioCapture('pw-focusrite',data=>audioEvents.push(data));
 assert.equal(cap.ctx.sampleRate,48000);
 await cap.startTake({id:1000,delayFrames:120});
 listeners.get('iz://audio-meter')({payload:{deviceKey:'pw-focusrite',peak:0.75,xruns:0}});
 listeners.get('iz://audio-chunk')({
  payload:{deviceKey:'pw-focusrite',id:1000,channels:2,left:[0.25,-0.25],right:[0.5,-0.5]}
 });
 await cap.stopTake(1000);
 listeners.get('iz://audio-stopped')({payload:{deviceKey:'pw-focusrite',id:1000}});
 assert.equal(audioEvents.length,3);
 near(audioEvents[0].peak,0.75);
 near(audioEvents[1].left[0],0.25);
 near(audioEvents[1].right[0],0.5);
 assert.equal(audioEvents[2].stop,true);

 // 4) Persistencia atómica nativa a disco (.zone) sin límite de cuota IndexedDB
 const sampleZone=new Uint8Array([90,79,78,69,1,2,3,4]).buffer;
 const saved=await bridge.saveNativeAutosave(sampleZone);
 assert.equal(saved.ok,true);
 const loaded=await bridge.loadNativeAutosave();
 assert.deepEqual([...new Uint8Array(loaded.buffer)],[90,79,78,69,1,2,3,4]);
 await bridge.dispose();
});
