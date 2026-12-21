// Modelo y serialización binaria de sesiones (.zone) para INTERZONE.
// Módulo puro: sin DOM, compatible con navegador y node:test.
// Formato .zone v1:
//   [0..3]   Magic ASCII "ZONE"
//   [4..7]   uint32 LE: longitud en bytes del JSON de cabecera
//   [8..8+N) UTF-8 JSON: { version, name, savedAt, bpm, take, clips }
//   [8+N..)  PCM float32 LE: canal L (frames*4), luego canal R (frames*4) si channels === 2
export const ZONE_MAGIC='ZONE';
export const ZONE_VERSION=1;

const enc=new TextEncoder();
const dec=new TextDecoder();

function mergeFloat32(chunks,key,total){
 const out=new Float32Array(total);
 let offset=0;
 for(const c of chunks){out.set(c[key],offset);offset+=c[key].length;}
 return out;
}

export function serializeSession({name='Sesión INTERZONE',bpm=120,take=null,clips=[]}={}){
 const hasAudio=!!(take?.chunks?.length);
 const frames=hasAudio?take.chunks.reduce((n,c)=>n+c.left.length,0):0;
 const channels=hasAudio?(take.channels===2?2:1):0;
 const meta={
  version:ZONE_VERSION,
  name:String(name||'Sesión INTERZONE'),
  savedAt:new Date().toISOString(),
  bpm:Number(bpm)||120,
  take:take?{
   demo:!!take.demo,
   duration:take.duration||0,
   rate:take.rate||48000,
   channels:take.channels||1,
   events:take.events||[],
   tempos:take.tempos?.length?take.tempos:[{ms:0,bpm:Number(bpm)||120}],
   frames
  }:null,
  clips:Array.isArray(clips)?clips:[]
 };
 const headerBytes=enc.encode(JSON.stringify(meta));
 const audioBytes=frames>0?frames*4*(channels===2?2:1):0;
 const buf=new ArrayBuffer(8+headerBytes.length+audioBytes);
 const view=new DataView(buf);
 const u8=new Uint8Array(buf);
 for(let i=0;i<4;i++)view.setUint8(i,ZONE_MAGIC.charCodeAt(i));
 view.setUint32(4,headerBytes.length,true);
 u8.set(headerBytes,8);
 if(frames>0){
  let p=8+headerBytes.length;
  const left=mergeFloat32(take.chunks,'left',frames);
  u8.set(new Uint8Array(left.buffer,left.byteOffset,left.byteLength),p);
  p+=left.byteLength;
  if(channels===2){
   const right=mergeFloat32(take.chunks,'right',frames);
   u8.set(new Uint8Array(right.buffer,right.byteOffset,right.byteLength),p);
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
 const meta=JSON.parse(dec.decode(u8.subarray(8,8+headerLen)));
 if(meta.version!==ZONE_VERSION)throw Error('Versión de .zone no compatible: '+meta.version);
 let take=null;
 if(meta.take){
  const frames=meta.take.frames||0;
  const channels=meta.take.channels===2?2:1;
  const chunks=[];
  if(frames>0){
   const need=frames*4*(channels===2?2:1);
   const start=8+headerLen;
   if(start+need>u8.byteLength)throw Error('Datos de audio .zone incompletos.');
   const left=new Float32Array(u8.slice(start,start+frames*4).buffer);
   const right=channels===2?new Float32Array(u8.slice(start+frames*4,start+need).buffer):left.slice();
   chunks.push({left,right});
  }
  take={
   demo:!!meta.take.demo,
   done:true,
   duration:meta.take.duration||0,
   rate:meta.take.rate||48000,
   channels,
   chunks,
   events:Array.isArray(meta.take.events)?meta.take.events:[],
   tempos:Array.isArray(meta.take.tempos)&&meta.take.tempos.length?meta.take.tempos:[{ms:0,bpm:meta.bpm||120}]
  };
 }
 return {
  name:String(meta.name||'Sesión INTERZONE'),
  savedAt:meta.savedAt||null,
  bpm:Number(meta.bpm)||120,
  take,
  clips:Array.isArray(meta.clips)?meta.clips:[]
 };
}
