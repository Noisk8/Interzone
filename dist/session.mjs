// Modelo, validación estricta y serialización binaria de sesiones (.zone) para INTERZONE.
// Soporta identidad permanente de pistas (instId), compensación de latencia y multipista PCM.

export const ZONE_MAGIC='ZONE';
export const ZONE_VERSION=1;

const enc=new TextEncoder();
const dec=new TextDecoder();

function mergeFloat32(chunks,key,total){
 const out=new Float32Array(total);
 let offset=0;
 for(const c of chunks){
  const src=c[key]||c.left;
  out.set(src,offset);
  offset+=src.length;
 }
 return out;
}

function validateClip(c,idx){
 if(!c||typeof c!=='object'||Array.isArray(c))throw Error(`Clip inválido en índice ${idx}.`);
 if(c.kind!=='midi'&&c.kind!=='audio')throw Error(`Tipo de clip inválido en índice ${idx}: ${String(c.kind)}`);
 if(typeof c.id!=='string'||!c.id.trim())throw Error(`ID de clip inválido en índice ${idx}.`);
 for(const key of ['start','srcStart','srcEnd']){
  if(typeof c[key]!=='number'||!Number.isFinite(c[key])||c[key]<0){
   throw Error(`Campo ${key} inválido en clip ${c.id}.`);
  }
 }
 if(c.srcEnd<c.srcStart)throw Error(`Rango srcEnd < srcStart en clip ${c.id}.`);
 if(c.track!==undefined&&(!Number.isInteger(c.track)||c.track<0||c.track>=64)){
  throw Error(`Índice de pista inválido en clip ${c.id}.`);
 }
 if(c.instId!==undefined&&(typeof c.instId!=='string'||!c.instId.trim())){
  throw Error(`Identificador instId inválido en clip ${c.id}.`);
 }
 const clean={id:c.id,kind:c.kind,start:c.start,srcStart:c.srcStart,srcEnd:c.srcEnd};
 if(c.instId!==undefined)clean.instId=c.instId;
 if(c.track!==undefined)clean.track=c.track;
 return clean;
}

function validateEvents(events,label='take'){
 if(!Array.isArray(events))throw Error(`Eventos MIDI inválidos en ${label}.`);
 return events.map((e,i)=>{
  if(!e||typeof e!=='object'||typeof e.ms!=='number'||!Number.isFinite(e.ms)||e.ms<0){
   throw Error(`Marca temporal MIDI inválida en ${label}[${i}].`);
  }
  if(!Array.isArray(e.bytes)||e.bytes.length<2||e.bytes.length>3||e.bytes.some(b=>!Number.isInteger(b)||b<0||b>255)){
   throw Error(`Bytes MIDI inválidos en ${label}[${i}].`);
  }
  return {ms:e.ms,bytes:e.bytes.slice()};
 });
}

function validateTempos(tempos,fallbackBpm){
 if(!Array.isArray(tempos)||!tempos.length)return [{ms:0,bpm:fallbackBpm}];
 return tempos.map((t,i)=>{
  if(!t||typeof t!=='object'||typeof t.ms!=='number'||!Number.isFinite(t.ms)||t.ms<0||typeof t.bpm!=='number'||!Number.isFinite(t.bpm)||t.bpm<30||t.bpm>300){
   throw Error(`Mapa de tempo inválido en índice ${i}.`);
  }
  return {ms:t.ms,bpm:t.bpm};
 });
}

function samePcmChunks(block,chunks,frames,channels){
 if(block.frames!==frames||block.channels!==channels||block.chunks.length!==chunks.length)return false;
 for(let i=0;i<chunks.length;i++){
  const a=block.chunks[i],b=chunks[i];
  if(a.left!==b.left)return false;
  if(channels===2&&(a.right||a.left)!==(b.right||b.left))return false;
 }
 return true;
}

export function serializeSession({name='Sesión INTERZONE',bpm=120,latencyMs=0,take=null,clips=[],instruments=null}={}){
 const cleanBpm=Number.isFinite(Number(bpm))?Math.min(300,Math.max(30,Number(bpm))):120;
 const cleanLatency=Number.isFinite(Number(latencyMs))?Math.min(250,Math.max(-250,Number(latencyMs))):0;
 const cleanClips=Array.isArray(clips)?clips.map(validateClip):[];
 const pcmBlocks=[];

 let takeMeta=null;
 if(take){
  const primaryChunks=take.chunks||take.tracks?.[0]?.chunks||[];
  const hasPrimaryAudio=primaryChunks.length>0;
  const primaryFrames=hasPrimaryAudio?primaryChunks.reduce((n,c)=>n+c.left.length,0):0;
  const primaryChannels=hasPrimaryAudio?((take.channels||take.tracks?.[0]?.channels)===2?2:1):0;
  if(primaryFrames>0){
   pcmBlocks.push({chunks:primaryChunks,frames:primaryFrames,channels:primaryChannels});
  }
  let tracksMeta;
  if(Array.isArray(take.tracks)&&take.tracks.length){
   tracksMeta=take.tracks.map((tr,idx)=>{
    const tChunks=tr.chunks||[];
    const tFrames=tChunks.reduce((n,c)=>n+c.left.length,0);
    const tChannels=tFrames>0?(tr.channels===2?2:1):0;
    let pcmIndex=-1;
    if(tFrames>0){
     pcmIndex=pcmBlocks.findIndex(b=>samePcmChunks(b,tChunks,tFrames,tChannels));
     if(pcmIndex<0){
      pcmIndex=pcmBlocks.length;
      pcmBlocks.push({chunks:tChunks,frames:tFrames,channels:tChannels});
     }
    }
    return {
     index:idx,
     instId:tr.instId||'',
     name:String(tr.name||`Instrumento ${String(idx+1).padStart(2,'0')}`),
     color:tr.color||'#38bdf8',
     portId:tr.portId||'',
     midiChannel:tr.midiChannel||0,
     audioChannel:tr.audioChannel||'stereo',
     latencyMs:Number.isFinite(tr.latencyMs)?tr.latencyMs:0,
     mute:!!tr.mute,
     solo:!!tr.solo,
     volume:Number.isFinite(tr.volume)?tr.volume:1,
     rate:tr.rate||take.rate||48000,
     channels:tr.channels||1,
     frames:tFrames,
     pcmIndex,
     events:tr.events||[]
    };
   });
  }
  takeMeta={
   demo:!!take.demo,
   duration:take.duration||0,
   rate:take.rate||take.tracks?.find(t=>t.rate)?.rate||48000,
   channels:take.channels||1,
   events:take.events||take.tracks?.[0]?.events||[],
   tempos:take.tempos?.length?take.tempos:[{ms:0,bpm:cleanBpm}],
   frames:primaryFrames,
   ...(tracksMeta?{tracks:tracksMeta}:{})
  };
 }

 const meta={
  version:ZONE_VERSION,
  name:String(name||'Sesión INTERZONE'),
  savedAt:new Date().toISOString(),
  bpm:cleanBpm,
  latencyMs:cleanLatency,
  ...(Array.isArray(instruments)?{instruments:instruments.map(i=>({
   id:i.id,name:i.name,portId:i.portId||'',midiChannel:i.midiChannel||0,
   audioDeviceId:i.audioDeviceId??'',audioChannel:i.audioChannel||'stereo',
   latencyMs:Number.isFinite(i.latencyMs)?i.latencyMs:0,
   armed:i.armed!==false,mute:!!i.mute,solo:!!i.solo,
   volume:Number.isFinite(i.volume)?i.volume:1,color:i.color
  }))}:{}),
  take:takeMeta,
  clips:cleanClips
 };

 const headerBytes=enc.encode(JSON.stringify(meta));
 const audioBytes=pcmBlocks.reduce((sum,b)=>sum+b.frames*4*(b.channels===2?2:1),0);
 const buf=new ArrayBuffer(8+headerBytes.length+audioBytes);
 const view=new DataView(buf);
 const u8=new Uint8Array(buf);
 for(let i=0;i<4;i++)view.setUint8(i,ZONE_MAGIC.charCodeAt(i));
 view.setUint32(4,headerBytes.length,true);
 u8.set(headerBytes,8);
 let p=8+headerBytes.length;
 for(const block of pcmBlocks){
  const left=mergeFloat32(block.chunks,'left',block.frames);
  u8.set(new Uint8Array(left.buffer,left.byteOffset,left.byteLength),p);
  p+=left.byteLength;
  if(block.channels===2){
   const right=mergeFloat32(block.chunks,'right',block.frames);
   u8.set(new Uint8Array(right.buffer,right.byteOffset,right.byteLength),p);
   p+=right.byteLength;
  }
 }
 return buf;
}

export function parseSession(buffer){
 const u8=buffer instanceof Uint8Array?buffer:new Uint8Array(buffer);
 if(u8.byteLength<8)throw Error('Archivo .zone demasiado pequeño.');
 const view=new DataView(u8.buffer,u8.byteOffset,u8.byteLength);
 const magic=String.fromCharCode(view.getUint8(0),view.getUint8(1),view.getUint8(2),view.getUint8(3));
 if(magic!==ZONE_MAGIC)throw Error('El archivo no es una sesión .zone válida.');
 const headerLen=view.getUint32(4,true);
 if(8+headerLen>u8.byteLength)throw Error('Cabecera .zone corrupta.');
 let meta;
 try{meta=JSON.parse(dec.decode(u8.subarray(8,8+headerLen)));}
 catch{throw Error('JSON de cabecera .zone inválido.');}
 if(!meta||typeof meta!=='object'||Array.isArray(meta))throw Error('Estructura de cabecera .zone inválida.');
 if(meta.version!==ZONE_VERSION)throw Error('Versión de .zone no compatible: '+meta.version);

 const rawBpm=Number(meta.bpm);
 if(meta.bpm!==undefined&&(!Number.isFinite(rawBpm)||rawBpm<30||rawBpm>300)){
  throw Error('BPM fuera de rango en sesión .zone.');
 }
 const bpm=Number.isFinite(rawBpm)?rawBpm:120;
 const latencyMs=Number.isFinite(Number(meta.latencyMs))?Math.max(-250,Math.min(250,Number(meta.latencyMs))):0;
 if(meta.clips!==undefined&&!Array.isArray(meta.clips))throw Error('Lista de clips .zone inválida.');
 const clips=(meta.clips||[]).map(validateClip);

 let take=null;
 if(meta.take!==null&&meta.take!==undefined){
  if(typeof meta.take!=='object'||Array.isArray(meta.take))throw Error('Bloque take .zone inválido.');
  const duration=Number(meta.take.duration??0);
  const rate=Number(meta.take.rate??48000);
  if(!Number.isFinite(duration)||duration<0)throw Error('Duración de toma inválida en .zone.');
  if(!Number.isFinite(rate)||rate<=0)throw Error('Frecuencia de muestreo inválida en .zone.');

  let cursor=8+headerLen;
  const readPcm=(frames,channels)=>{
   if(!frames)return [];
   if(!Number.isInteger(frames)||frames<0)throw Error('Conteo de frames PCM inválido en .zone.');
   const ch=channels===2?2:1;
   const need=frames*4*ch;
   if(cursor+need>u8.byteLength)throw Error('Datos de audio .zone incompletos.');
   const left=new Float32Array(u8.slice(cursor,cursor+frames*4).buffer);
   const right=ch===2?new Float32Array(u8.slice(cursor+frames*4,cursor+need).buffer):left;
   cursor+=need;
   return [{left,right}];
  };

  const frames0=meta.take.frames||0;
  const ch0=meta.take.channels===2?2:1;
  const pcmLoaded=[];
  if(frames0>0)pcmLoaded[0]={chunks:readPcm(frames0,ch0),frames:frames0,channels:ch0};
  const events0=validateEvents(meta.take.events||[],'take.events');
  const tempos=validateTempos(meta.take.tempos,bpm);

  let tracks;
  if(Array.isArray(meta.take.tracks)&&meta.take.tracks.length){
   tracks=meta.take.tracks.map((tr,idx)=>{
    if(!tr||typeof tr!=='object')throw Error(`Pista inválida en take.tracks[${idx}].`);
    const tFrames=tr.frames||0;
    const tCh=tr.channels===2?2:1;
    let tChunks=[];
    if(tFrames>0){
     const hit=Number.isInteger(tr.pcmIndex)&&tr.pcmIndex>=0?pcmLoaded[tr.pcmIndex]:null;
     if(hit){
      if(hit.frames!==tFrames||hit.channels!==tCh)throw Error('Bloque PCM inconsistente en .zone.');
      tChunks=hit.chunks;
     }else{
      const loaded=readPcm(tFrames,tCh);
      if(Number.isInteger(tr.pcmIndex)&&tr.pcmIndex>=0)pcmLoaded[tr.pcmIndex]={chunks:loaded,frames:tFrames,channels:tCh};
      tChunks=loaded;
     }
    }
    return {
     index:idx,
     instId:String(tr.instId||''),
     name:String(tr.name||`Instrumento ${String(idx+1).padStart(2,'0')}`),
     color:typeof tr.color==='string'?tr.color:'#38bdf8',
     portId:String(tr.portId||''),
     midiChannel:Number.isInteger(tr.midiChannel)?tr.midiChannel:0,
     audioChannel:['stereo','left','right'].includes(tr.audioChannel)?tr.audioChannel:'stereo',
     latencyMs:Number.isFinite(tr.latencyMs)?tr.latencyMs:0,
     mute:!!tr.mute,
     solo:!!tr.solo,
     volume:Number.isFinite(tr.volume)?tr.volume:1,
     rate:Number(tr.rate)||rate,
     channels:tCh,
     chunks:tChunks,
     events:validateEvents(tr.events||[],`take.tracks[${idx}].events`),
     duration
    };
   });
  }

  take={
   demo:!!meta.take.demo,
   done:true,
   duration,
   rate,
   channels:ch0,
   chunks:pcmLoaded[0]?.chunks||[],
   events:events0,
   tempos,
   ...(tracks?{tracks}:{})
  };
 }

 const instruments=Array.isArray(meta.instruments)?meta.instruments.filter(i=>i&&typeof i==='object').slice(0,10):null;

 return {
  name:String(meta.name||'Sesión INTERZONE'),
  savedAt:meta.savedAt||null,
  bpm,
  latencyMs,
  ...(instruments?{instruments}:{}),
  take,
  clips
 };
}
