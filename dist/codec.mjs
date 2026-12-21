export function peakOf(chunks){
 let peak=0;
 for(const c of chunks){
  for(let i=0;i<c.left.length;i++){const a=Math.abs(c.left[i]);if(a>peak)peak=a;}
  if(c.right&&c.right!==c.left)for(let i=0;i<c.right.length;i++){const a=Math.abs(c.right[i]);if(a>peak)peak=a;}
 }
 return peak;
}
export function normalizePeak(chunks,targetDb=-1){
 let peak=0;
 for(const c of chunks){
  for(let i=0;i<c.left.length;i++){const a=Math.abs(c.left[i]);if(a>peak)peak=a;}
  if(c.right)for(let i=0;i<c.right.length;i++){const a=Math.abs(c.right[i]);if(a>peak)peak=a;}
 }
 if(peak<=0)return chunks;
 const gain=Math.pow(10,targetDb/20)/peak;
 return chunks.map(c=>({
  ...c,
  left:c.left.map(v=>v*gain),
  right:c.right?c.right.map(v=>v*gain):undefined
 }));
}
export function wav(chunks,rate,channels,fadeMs=0){
 const frames=chunks.reduce((n,c)=>n+c.left.length,0), b=new ArrayBuffer(44+frames*channels*2),d=new DataView(b);
 const label=(at,s)=>[...s].forEach((c,i)=>d.setUint8(at+i,c.charCodeAt(0)));
 label(0,'RIFF');d.setUint32(4,b.byteLength-8,true);label(8,'WAVE');label(12,'fmt ');d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,channels,true);d.setUint32(24,rate,true);d.setUint32(28,rate*channels*2,true);d.setUint16(32,channels*2,true);d.setUint16(34,16,true);label(36,'data');d.setUint32(40,b.byteLength-44,true);
 const fadeFrames=fadeMs>0?Math.min(Math.floor(rate*fadeMs/1000),Math.floor(frames/2)):0;
 let p=44,idx=0;
 const s=v=>{v=Math.min(1,Math.max(-1,v));d.setInt16(p,v<0?v*32768:v*32767,true);p+=2;};
 for(const c of chunks){for(let i=0;i<c.left.length;i++,idx++){
  let g=1;
  if(fadeFrames>0){if(idx<fadeFrames)g=idx/fadeFrames;else if(idx>=frames-fadeFrames)g=(frames-1-idx)/fadeFrames;}
  s(c.left[i]*g);if(channels===2)s(c.right[i]*g);
 }}
 return b;
}
function vlq(n){const a=[n&127];while((n>>>=7))a.unshift((n&127)|128);return a;}
export function midi(events,tempos,duration){
 const ppqn=480, data=[];let last=0,tick=0, at=0,bpm=tempos[0].bpm;
 const all=[...tempos.map(t=>({...t,tempo:true})),...events].sort((a,b)=>a.ms-b.ms||Number(!!b.tempo)-Number(!!a.tempo));
 const write=(ms,bytes)=>{const next=tick+Math.max(0,ms-at)*bpm*ppqn/60000,q=Math.round(next);data.push(...vlq(q-last),...bytes);tick=next;at=Math.max(at,ms);last=q;};
 const active=new Map();
 for(const e of all){if(e.tempo){const us=Math.round(60000000/e.bpm);write(e.ms,[255,81,3,us>>16,(us>>8)&255,us&255]);bpm=e.bpm;}else{write(e.ms,e.bytes);const [s,n,v]=e.bytes,key=(s&15)*128+n;if((s&240)===144&&v)active.set(key,[128|(s&15),n,0]);else if((s&240)===128||(s&240)===144)active.delete(key);}}
 for(const note of active.values())write(duration,note);
 write(duration,[255,47,0]);const len=data.length;return Uint8Array.from([77,84,104,100,0,0,0,6,0,0,0,1,ppqn>>8,ppqn&255,77,84,114,107,(len>>>24)&255,(len>>>16)&255,(len>>>8)&255,len&255].concat(data));
}

