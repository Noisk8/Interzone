import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {wav,midi} from './dist/codec.mjs';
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
