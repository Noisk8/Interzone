// Edición no destructiva de clips (monopista y multipista con identidad permanente instId).
// Módulo puro: sin DOM, sin modificar nunca los buffers PCM ni los eventos MIDI fuente.
import {tempoMap} from './arrange.mjs';
export {tempoMap};
export const MIN_MS=20;
export const FINE_STEP=1/16;
export const beatToPx=(beat,w)=>beat*w/4;
export const pxToBeat=(px,w)=>px*4/w;
export const snapBeat=(beat,on)=>on?Math.round(beat):beat;

export function clipIdFor(kind,key=0){
 if(typeof key==='string'&&key)return `${kind}:${key}`;
 return key===0||key===null||key===undefined?kind:`${kind}:${key}`;
}
export const clipTrackIndex=clip=>Number.isInteger(clip?.track)?clip.track:0;
export const clipInstId=clip=>typeof clip?.instId==='string'&&clip.instId?clip.instId:null;

// Resuelve la pista fuente de una toma por instId permanente (preferido) o por índice legacy.
export function trackSource(take,keyOrClip=0){
 if(!take)return null;
 if(Array.isArray(take.tracks)&&take.tracks.length){
  let instId=null,idx=null;
  if(typeof keyOrClip==='string'){
   if(keyOrClip==='midi'||keyOrClip==='audio')idx=0;
   else instId=keyOrClip;
  }else if(keyOrClip&&typeof keyOrClip==='object'){
   instId=clipInstId(keyOrClip);
   if(!instId&&Number.isInteger(keyOrClip.track))idx=keyOrClip.track;
   else if(!instId&&(keyOrClip.id==='midi'||keyOrClip.id==='audio'))idx=0;
  }else if(Number.isInteger(keyOrClip)){
   idx=keyOrClip;
  }
  let tr=null;
  if(instId){
   tr=take.tracks.find(t=>t.instId===instId)||null;
  }else if(idx!==null){
   tr=take.tracks[idx]||null;
  }
  if(!tr)return null;
  return {
   ...tr,
   duration:take.duration,
   tempos:take.tempos,
   rate:tr.rate||take.rate||48000,
   channels:tr.channels||1
  };
 }
 if(typeof keyOrClip==='number')return keyOrClip===0?take:null;
 if(typeof keyOrClip==='string')return (keyOrClip==='midi'||keyOrClip==='audio'||!keyOrClip)?take:null;
 if(keyOrClip&&typeof keyOrClip==='object')return clipTrackIndex(keyOrClip)===0?take:null;
 return take;
}

export function makeClips(take){
 const d=take.duration,list=[];
 if(Array.isArray(take.tracks)&&take.tracks.length){
  take.tracks.forEach((tr,idx)=>{
   const key=tr.instId||idx;
   const bind=tr.instId?{instId:tr.instId}:{track:idx};
   if(tr.events?.length)list.push({id:clipIdFor('midi',key),kind:'midi',...bind,start:0,srcStart:0,srcEnd:d});
   if(tr.chunks?.length)list.push({id:clipIdFor('audio',key),kind:'audio',...bind,start:0,srcStart:0,srcEnd:d});
  });
  return list;
 }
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

export function findClipForInstrument(clips,kind,inst,fallbackIdx=0){
 const instId=typeof inst==='string'?inst:inst?.id;
 if(instId){
  const byInst=clips.find(c=>c.kind===kind&&c.instId===instId);
  if(byInst)return byInst;
 }
 // Compatibilidad con sesiones monopista o legacy (ej. demoTake)
 if(fallbackIdx===0){
  const legacy=clips.find(c=>c.kind===kind&&!c.instId&&(c.track===undefined||c.track===0));
  if(legacy)return legacy;
 }
 return clips.find(c=>c.kind===kind&&!c.instId&&c.track===fallbackIdx)||null;
}

export function moveClip(clip,beat,snap){
 const start=Math.max(0,snapBeat(beat,snap));
 return start===clip.start?clip:{...clip,start};
}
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

export function nudgeClip(clip,op,dir,map,duration,snap){
 const step=snap?1:FINE_STEP;
 if(op==='move')return moveClip(clip,clip.start+dir*step,snap);
 const edge=op==='start'?clip.start:clipEndBeat(clip,map);
 let target=edge+dir*step;
 if(snap){const r=Math.round(edge);target=Math.abs(edge-r)>1e-6?(dir>0?Math.ceil(edge):Math.floor(edge)):edge+dir;}
 return trimClip(clip,op,target,map,duration,snap);
}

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
export function fullSpans(events,end){
 const active=new Map(),out=[];
 for(const e of events||[]){
  const [s,n,v]=e.bytes,type=s&240,key=(s&15)*128+n;
  if(type!==128&&type!==144)continue;
  const isOn=type===144&&v>0;
  if(active.has(key)){const o=active.get(key);out.push({a:o.ms,b:e.ms,n,ch:s&15,vel:o.v,off:isOn?null:e.bytes});active.delete(key);}
  if(isOn)active.set(key,{ms:e.ms,v});
 }
 for(const [key,o] of active)out.push({a:o.ms,b:end,n:key%128,ch:key>>7,vel:o.v,off:null});
 return out.sort((x,y)=>x.a-y.a||x.n-y.n);
}
export function clipSpans(spans,clip){
 const out=[];
 for(const s of spans){
  const a=Math.max(s.a,clip.srcStart),b=Math.min(s.b,clip.srcEnd);
  const instant=s.a===s.b&&s.a>=clip.srcStart&&s.a<clip.srcEnd;
  if(b>a||instant)out.push({...s,a,b,cutStart:s.a<a,cutEnd:s.b>b});
 }
 return out;
}
export function midiEvents(take,clip,map,spans=fullSpans(take.events,take.duration)){
 const base=clipStartMs(clip,map)-clip.srcStart,ev=[];
 for(const s of clipSpans(spans,clip)){
  ev.push({ms:base+s.a,bytes:[144|s.ch,s.n,s.vel||1],order:1});
  ev.push({ms:base+s.b,bytes:s.cutEnd||!s.off?[128|s.ch,s.n,0]:s.off,order:0});
 }
 const sustainBefore=new Map(),sustainEnd=new Map();
 for(const e of take.events||[]){
  const [s,d1,d2=0]=e.bytes,type=s&240,ch=s&15;
  if(type===128||type===144||type<128||type>=240)continue;
  const isSustain=type===176&&d1===64;
  if(e.ms<clip.srcStart){
   if(isSustain)sustainBefore.set(ch,d2);
   continue;
  }
  if(e.ms>clip.srcEnd)continue;
  if(isSustain)sustainEnd.set(ch,d2);
  ev.push({ms:base+e.ms,bytes:e.bytes.slice(),order:1});
 }
 for(const [ch,val] of sustainBefore){
  if(val>=64){
   ev.push({ms:base+clip.srcStart,bytes:[176|ch,64,val],order:0});
   if(!sustainEnd.has(ch))sustainEnd.set(ch,val);
  }
 }
 for(const [ch,val] of sustainEnd){
  if(val>=64)ev.push({ms:base+clip.srcEnd,bytes:[176|ch,64,0],order:2});
 }
 return ev.sort((x,y)=>x.ms-y.ms||x.order-y.order).map(({ms,bytes})=>({ms,bytes}));
}
export function exportTempos(tempos,durationMs){
 const t=tempos.filter((x,i)=>i===0||x.ms<=durationMs);return t.length?t:[{ms:0,bpm:120}];
}

// ---------- Audio (con compensación opcional de latencia y fade anti-clic por clip) ----------
function fadeBodyChunks(chunks,bodyFrames,fadeFrames){
 if(fadeFrames<=0||bodyFrames<=1)return chunks;
 const fadeOutStart=bodyFrames-fadeFrames,out=[];
 let offset=0;
 for(const c of chunks){
  const len=c.left.length,mono=!c.right||c.right===c.left;
  const cuts=[0],c1=fadeFrames-offset,c2=fadeOutStart-offset;
  if(c1>0&&c1<len)cuts.push(c1);
  if(c2>0&&c2<len&&c2!==c1)cuts.push(c2);
  cuts.push(len);
  for(let k=0;k<cuts.length-1;k++){
   const a=cuts[k],b=cuts[k+1],gStart=offset+a;
   if(gStart>=fadeFrames&&gStart<fadeOutStart){
    const lSub=a===0&&b===len?c.left:c.left.subarray(a,b);
    const rSub=mono?lSub:(a===0&&b===len?c.right:c.right.subarray(a,b));
    out.push({left:lSub,right:rSub});
   }else{
    const segLen=b-a,lCopy=new Float32Array(segLen),rCopy=mono?lCopy:new Float32Array(segLen);
    for(let i=0;i<segLen;i++){
     const idx=gStart+i,g=idx<fadeFrames?idx/fadeFrames:(bodyFrames-1-idx)/fadeFrames;
     const lv=c.left[a+i];lCopy[i]=(Number.isFinite(lv)?lv:0)*g;
     if(!mono){const rv=c.right[a+i];rCopy[i]=(Number.isFinite(rv)?rv:0)*g;}
    }
    out.push({left:lCopy,right:rCopy});
   }
  }
  offset+=len;
 }
 return out;
}

export function audioChunks(take,clip,map,latencyMs=0,fadeMs=0){
 const rate=take.rate,total=take.chunks.reduce((n,c)=>n+c.left.length,0);
 const lat=Number.isFinite(latencyMs)?latencyMs:(Number.isFinite(take.latencyMs)?take.latencyMs:0);
 // Si lat > 0, el hardware llegó tarde: adelantamos el inicio de lectura en lat ms sin truncar muestras disponibles.
 // Si lat < 0, añadimos silencio inicial extra de -lat ms.
 const maxSrcMs=Math.max(take.duration||0,rate>0?total*1000/rate:0);
 const effSrcStart=Math.max(0,clip.srcStart+Math.max(0,lat));
 const effSrcEnd=Math.min(maxSrcMs,clip.srcEnd+Math.max(0,lat));
 const extraLeadMs=Math.max(0,-lat);
 const lo=effSrcStart<=0?0:Math.min(total,Math.round(effSrcStart*rate/1000));
 const hi=effSrcEnd>=maxSrcMs&&lat===0?total:Math.min(total,Math.round(effSrcEnd*rate/1000));
 const lead=Math.round((clipStartMs(clip,map)+extraLeadMs)*rate/1000),body=[];
 let pos=0,bodyFrames=0;
 for(const c of take.chunks){
  const n=c.left.length,a=Math.max(lo,pos)-pos,b=Math.min(hi,pos+n)-pos;
  if(b>a){
   body.push({left:c.left.subarray(a,b),right:(c.right||c.left).subarray(a,b)});
   bodyFrames+=b-a;
  }
  pos+=n;
 }
 const fadeFrames=fadeMs>0&&rate>0?Math.min(Math.floor(rate*fadeMs/1000),Math.floor((bodyFrames-1)/2)):0;
 const active=fadeFrames>0?fadeBodyChunks(body,bodyFrames,fadeFrames):body;
 if(lead<=0)return active;
 return [{left:new Float32Array(lead),right:new Float32Array(lead)},...active];
}

// Resuelve metadatos de mezclador por instId permanente; si se pasa una lista activa de instrumentos
// y el clip pertenecía a un instrumento eliminado, retorna { deleted: true } para excluirlo.
function resolveClipMeta(clip,take,mixer){
 const instId=clipInstId(clip);
 if(Array.isArray(mixer)){
  const hasIds=mixer.some(m=>m&&typeof m.id==='string');
  if(instId&&hasIds){
   const found=mixer.find(m=>m?.id===instId);
   if(!found)return {deleted:true};
   return found;
  }
  const idx=clipTrackIndex(clip);
  return mixer[idx]??take.tracks?.[idx]??null;
 }
 if(instId&&Array.isArray(take.tracks)){
  return take.tracks.find(t=>t.instId===instId)||null;
 }
 return take.tracks?.[clipTrackIndex(clip)]??null;
}

function isMetaAudible(meta,anySolo){
 if(meta?.deleted)return false;
 if(anySolo)return !!meta?.solo;
 return !meta?.mute;
}

export function mixAudioClips(take,audioClips,map,mixer=null,fadeMs=0){
 const entries=[];
 const metas=audioClips.map(c=>resolveClipMeta(c,take,mixer));
 const anySolo=metas.some(m=>!m?.deleted&&m?.solo);
 for(let i=0;i<audioClips.length;i++){
  const c=audioClips[i],meta=metas[i];
  if(!isMetaAudible(meta,anySolo))continue;
  const src=trackSource(take,c);
  if(!src?.chunks?.length||!src.rate)continue;
  const vol=Number.isFinite(meta?.volume)?meta.volume:1;
  if(vol<=0)continue;
  const lat=Number.isFinite(meta?.latencyMs)?meta.latencyMs:(Number.isFinite(src.latencyMs)?src.latencyMs:0);
  entries.push({chunks:audioChunks(src,c,map,lat,fadeMs),rate:src.rate,channels:src.channels||1,vol});
 }
 if(!entries.length)return null;
 if(entries.length===1&&entries[0].vol===1){
  return {chunks:entries[0].chunks,rate:entries[0].rate,channels:entries[0].channels};
 }
 const rate=entries[0].rate;
 const channels=entries.some(e=>e.channels===2)?2:1;
 let totalFrames=0;
 const rendered=entries.map(e=>{
  const frames=e.chunks.reduce((n,c)=>n+c.left.length,0);
  const ratio=e.rate===rate?1:rate/e.rate;
  const outFrames=Math.round(frames*ratio);
  if(outFrames>totalFrames)totalFrames=outFrames;
  return {...e,frames,ratio,outFrames};
 });
 const left=new Float32Array(totalFrames),right=new Float32Array(totalFrames);
 for(const e of rendered){
  if(e.ratio===1){
   let pos=0;
   for(const c of e.chunks){
    const rSrc=c.right||c.left;
    for(let i=0;i<c.left.length;i++){
     const lv=c.left[i],rv=rSrc[i];
     if(Number.isFinite(lv))left[pos+i]+=lv*e.vol;
     if(Number.isFinite(rv))right[pos+i]+=rv*e.vol;
    }
    pos+=c.left.length;
   }
  }else{
   const flatL=new Float32Array(e.frames),flatR=new Float32Array(e.frames);
   let p=0;
   for(const c of e.chunks){
    const rSrc=c.right||c.left;
    for(let i=0;i<c.left.length;i++){
     const lv=c.left[i],rv=rSrc[i];
     flatL[p+i]=Number.isFinite(lv)?lv:0;
     flatR[p+i]=Number.isFinite(rv)?rv:0;
    }
    p+=c.left.length;
   }
   for(let i=0;i<e.outFrames;i++){
    const srcPos=Math.min(e.frames-1,i/e.ratio),i0=Math.floor(srcPos),i1=Math.min(e.frames-1,i0+1),f=srcPos-i0;
    left[i]+=(flatL[i0]*(1-f)+flatL[i1]*f)*e.vol;
    right[i]+=(flatR[i0]*(1-f)+flatR[i1]*f)*e.vol;
   }
  }
 }
 return {chunks:[{left,right}],rate,channels};
}

// Exporta el stem individual de un instrumento por instId permanente (o por índice visual sobre la lista de instrumentos).
export function exportTrackStem(take,clips,targetKey=0,instruments=null,{fadeMs=0}={}){
 const map=tempoMap(take.tempos),r={};
 let instId=null,fallbackIdx=0;
 if(typeof targetKey==='string'){
  instId=targetKey;
 }else if(targetKey&&typeof targetKey==='object'&&targetKey.id){
  instId=targetKey.id;
 }else if(Number.isInteger(targetKey)){
  fallbackIdx=targetKey;
  if(Array.isArray(instruments)&&instruments[targetKey]?.id)instId=instruments[targetKey].id;
 }
 const src=trackSource(take,instId??fallbackIdx);
 if(!src)return r;
 const effInstId=instId||src.instId||null;
 const instObj=Array.isArray(instruments)?instruments.find(i=>i.id===effInstId):null;
 const lat=Number.isFinite(instObj?.latencyMs)?instObj.latencyMs:(Number.isFinite(src.latencyMs)?src.latencyMs:0);
 const a=findClipForInstrument(clips,'audio',effInstId,fallbackIdx);
 const m=findClipForInstrument(clips,'midi',effInstId,fallbackIdx);
 if(a&&src.chunks?.length&&src.rate)r.audio={chunks:audioChunks(src,a,map,lat,fadeMs),rate:src.rate,channels:src.channels||1};
 if(m&&src.events?.length){
  const end=clipEndMs(m,map);
  r.midi={events:midiEvents(src,m,map),tempos:exportTempos(take.tempos,end),duration:end};
 }
 return r;
}

export function arrangedExport(take,clips,mixer=null,{fadeMs=0}={}){
 const map=tempoMap(take.tempos),r={};
 const audioList=clips.filter(c=>c.kind==='audio');
 const midiList=clips.filter(c=>c.kind==='midi');
 if(audioList.length){
  const mixed=mixAudioClips(take,audioList,map,mixer,fadeMs);
  if(mixed)r.audio=mixed;
 }
 if(midiList.length){
  const metas=midiList.map(c=>resolveClipMeta(c,take,mixer));
  const anySolo=metas.some(m=>!m?.deleted&&m?.solo);
  const allEvents=[];let maxEnd=0;
  for(let i=0;i<midiList.length;i++){
   const m=midiList[i],meta=metas[i];
   if(!isMetaAudible(meta,anySolo))continue;
   const src=trackSource(take,m);if(!src)continue;
   const end=clipEndMs(m,map);if(end>maxEnd)maxEnd=end;
   allEvents.push(...midiEvents(src,m,map));
  }
  if(allEvents.length||(!take.tracks&&midiList.length)){
   allEvents.sort((a,b)=>a.ms-b.ms);
   const end=maxEnd||clipEndMs(midiList[0],map);
   r.midi={events:allEvents,tempos:exportTempos(take.tempos,end),duration:end};
  }
 }
 return r;
}

export function fmtBeat(b){return String(Math.floor(b/4)+1).padStart(2,'0')+'.'+(Math.floor(b%4)+1)+(b%1>1e-6?'+':'');}
