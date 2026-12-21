// Edición no destructiva de clips. Módulo puro: sin DOM, sin buffers copiados.
// Un clip guarda SOLO datos de edición:
//   start   → posición en el arreglo, en negras (beats) del mapa de tempo de la sesión
//   srcStart/srcEnd → tramo de la toma fuente (ms desde el inicio de la toma)
// Los buffers PCM y los eventos MIDI originales no se modifican nunca.
import {tempoMap} from './arrange.mjs';
export {tempoMap};
export const MIN_MS=20;            // duración mínima de un clip
export const FINE_STEP=1/16;       // paso (negras) del teclado con la cuadrícula desactivada
export const beatToPx=(beat,w)=>beat*w/4;   // w = px por compás
export const pxToBeat=(px,w)=>px*4/w;
export const snapBeat=(beat,on)=>on?Math.round(beat):beat;

export function makeClips(take){
 const d=take.duration,list=[];
 if(take.events?.length)list.push({id:'midi',kind:'midi',start:0,srcStart:0,srcEnd:d});
 if(take.chunks?.length)list.push({id:'audio',kind:'audio',start:0,srcStart:0,srcEnd:d});
 return list;
}
export const clipLength=c=>c.srcEnd-c.srcStart;
export const clipStartMs=(c,map)=>map.ms(c.start);
export const clipEndMs=(c,map)=>map.ms(c.start)+clipLength(c);
export const clipEndBeat=(c,map)=>map.beat(clipEndMs(c,map));
export const arrangementEndMs=(clips,map)=>clips.reduce((m,c)=>Math.max(m,clipEndMs(c,map)),0);
export const replaceClip=(clips,next)=>clips.map(c=>c.id===next.id?next:c);

export function moveClip(clip,beat,snap){
 const start=Math.max(0,snapBeat(beat,snap));
 return start===clip.start?clip:{...clip,start};
}
// edge: 'start' | 'end'; beat: posición objetivo del borde en el arreglo (negras).
export function trimClip(clip,edge,beat,map,duration,snap){
 const sMs=map.ms(clip.start),len=clipLength(clip);
 if(edge==='start'){
  const tb=Math.max(0,snapBeat(beat,snap)),delta=map.ms(tb)-sMs;
  const lo=Math.max(-clip.srcStart,-sMs),hi=len-MIN_MS,d=Math.min(hi,Math.max(lo,delta));
  if(d===0)return clip;
  return {...clip,start:d===delta?tb:map.beat(sMs+d),srcStart:clip.srcStart+d};
 }
 const tms=map.ms(Math.max(0,snapBeat(beat,snap))),want=clip.srcStart+(tms-sMs);
 const srcEnd=Math.min(duration,Math.max(clip.srcStart+MIN_MS,want));
 return srcEnd===clip.srcEnd?clip:{...clip,srcEnd};
}
export function resetClip(clip,duration){return {...clip,srcStart:0,srcEnd:duration};}

// Edición por teclado: dir = -1|+1. op = 'move'|'start'|'end'.
export function nudgeClip(clip,op,dir,map,duration,snap){
 const step=snap?1:FINE_STEP;
 if(op==='move')return moveClip(clip,clip.start+dir*step,snap);
 const edge=op==='start'?clip.start:clipEndBeat(clip,map);
 // Con cuadrícula, si el borde está fuera de ella se acerca a la siguiente línea.
 let target=edge+dir*step;
 if(snap){const r=Math.round(edge);target=Math.abs(edge-r)>1e-6?(dir>0?Math.ceil(edge):Math.floor(edge)):edge+dir;}
 return trimClip(clip,op,target,map,duration,snap);
}

// Historial deshacer/rehacer sobre arreglos inmutables.
export function createHistory(initial,limit=200){
 let present=initial,past=[],future=[];
 return {
  get present(){return present;},get canUndo(){return past.length>0;},get canRedo(){return future.length>0;},
  commit(next){if(next===present)return false;past.push(present);if(past.length>limit)past.shift();future=[];present=next;return true;},
  undo(){if(!past.length)return false;future.push(present);present=past.pop();return true;},
  redo(){if(!future.length)return false;past.push(present);present=future.pop();return true;}
 };
}

// ---------- MIDI ----------
// Convierte eventos on/off en notas completas (ms de la toma fuente).
export function fullSpans(events,end){
 const active=new Map(),out=[];
 for(const e of events){
  const [s,n,v]=e.bytes,type=s&240,key=(s&15)*128+n;
  if(type!==128&&type!==144)continue;
  const isOn=type===144&&v>0;
  if(active.has(key)){const o=active.get(key);out.push({a:o.ms,b:e.ms,n,ch:s&15,vel:o.v,off:isOn?null:e.bytes});active.delete(key);}
  if(isOn)active.set(key,{ms:e.ms,v});
 }
 for(const [key,o] of active)out.push({a:o.ms,b:end,n:key%128,ch:key>>7,vel:o.v,off:null});
 return out.sort((x,y)=>x.a-y.a||x.n-y.n);
}
// Recorta notas a la ventana del clip. cutStart/cutEnd indican que cruzaban el borde.
export function clipSpans(spans,clip){
 const out=[];
 for(const s of spans){
  const a=Math.max(s.a,clip.srcStart),b=Math.min(s.b,clip.srcEnd);
  const instant=s.a===s.b&&s.a>=clip.srcStart&&s.a<clip.srcEnd;
  if(b>a||instant)out.push({...s,a,b,cutStart:s.a<a,cutEnd:s.b>b});
 }
 return out;
}
// Eventos MIDI del clip en tiempo del arreglo. Las notas que cruzan el borde se
// abren (Note On sintético en el inicio) o se cierran (Note Off en el final).
export function midiEvents(take,clip,map,spans=fullSpans(take.events,take.duration)){
 const base=clipStartMs(clip,map)-clip.srcStart,ev=[];
 for(const s of clipSpans(spans,clip)){
  ev.push({ms:base+s.a,bytes:[144|s.ch,s.n,s.vel||1],on:true});
  ev.push({ms:base+s.b,bytes:s.cutEnd||!s.off?[128|s.ch,s.n,0]:s.off,on:false});
 }
 return ev.sort((x,y)=>x.ms-y.ms||Number(x.on)-Number(y.on)).map(({ms,bytes})=>({ms,bytes}));
}
export function exportTempos(tempos,durationMs){
 const t=tempos.filter((x,i)=>i===0||x.ms<=durationMs);return t.length?t:[{ms:0,bpm:120}];
}

// ---------- Audio ----------
// Bloques PCM del clip con el silencio inicial que corresponde a su posición.
export function audioChunks(take,clip,map){
 const rate=take.rate,total=take.chunks.reduce((n,c)=>n+c.left.length,0);
 const lo=clip.srcStart<=0?0:Math.min(total,Math.round(clip.srcStart*rate/1000));
 const hi=clip.srcEnd>=take.duration?total:Math.min(total,Math.round(clip.srcEnd*rate/1000));
 const lead=Math.round(clipStartMs(clip,map)*rate/1000),out=[];
 if(lead>0)out.push({left:new Float32Array(lead),right:new Float32Array(lead)});
 let pos=0;
 for(const c of take.chunks){
  const n=c.left.length,a=Math.max(lo,pos)-pos,b=Math.min(hi,pos+n)-pos;
  if(b>a)out.push({left:c.left.subarray(a,b),right:c.right.subarray(a,b)});
  pos+=n;
 }
 return out;
}

// Todo lo necesario para exportar lo que se ve en el arreglo.
export function arrangedExport(take,clips){
 const map=tempoMap(take.tempos),r={};
 const a=clips.find(c=>c.kind==='audio'),m=clips.find(c=>c.kind==='midi');
 if(a&&take.chunks.length)r.audio={chunks:audioChunks(take,a,map),rate:take.rate,channels:take.channels};
 if(m){const end=clipEndMs(m,map);r.midi={events:midiEvents(take,m,map),tempos:exportTempos(take.tempos,end),duration:end};}
 return r;
}

export function fmtBeat(b){return String(Math.floor(b/4)+1).padStart(2,'0')+'.'+(Math.floor(b%4)+1)+(b%1>1e-6?'+':'');}
