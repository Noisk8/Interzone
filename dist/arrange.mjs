export function tempoMap(tempos){
 let beats=0,ms=0,bpm=tempos[0]?.bpm||120;
 const points=[{beats,ms,bpm}];
 for(const t of tempos){beats+=(t.ms-ms)*bpm/60000;ms=t.ms;bpm=t.bpm;points.push({beats,ms,bpm});}
 const point=(key,value)=>{let l=0,r=points.length-1;while(l<r){const m=(l+r+1)>>1;if(points[m][key]<=value)l=m;else r=m-1;}return points[l];};
 return {beat(t){const p=point('ms',t);return p.beats+(t-p.ms)*p.bpm/60000;},
         ms(b){const p=point('beats',b);return p.ms+(b-p.beats)*60000/p.bpm;}};
}
export function noteSpans(events,end){
 const active=new Map(), result=[];
 for(const e of events){const [s,n,v]=e.bytes,key=(s&15)*128+n;
   if(active.has(key)){const old=active.get(key);result.push([old.ms,e.ms,n]);active.delete(key);}
   if((s&240)===144&&v)active.set(key,e);
 }
 for(const e of active.values())result.push([e.ms,end,e.bytes[1]]);
 return result;
}
export function audioPeaks(chunks, target=1000){
 const frames=chunks.reduce((sum,c)=>sum+c.left.length,0), step=Math.max(1,Math.ceil(frames/target));
 const peaks=new Float32Array(Math.ceil(frames/step));
 let frame=0;
 for(const c of chunks){for(let i=0;i<c.left.length;i+=4){const n=Math.floor((frame+i)/step);
  peaks[n]=Math.max(peaks[n],Math.abs(c.left[i]),Math.abs(c.right[i]));}
  frame+=c.left.length;
 }
 return {peaks,frames};
}
export function demoTake(){
 const rate=24000,duration=8000,total=rate*duration/1000,left=new Float32Array(total),right=new Float32Array(total),events=[];
 const sequence=[36,36,43,48,36,39,43,46,36,36,50,48,36,39,43,34];
 for(const [i,n] of sequence.entries()){const ms=i*500;events.push({ms,bytes:[144,n,100]},{ms:ms+330,bytes:[128,n,0]});}
 for(let i=0;i<total;i++){
   const t=i/rate,j=Math.floor(t*2),u=t-j*.5,f=440*2**((sequence[j]-69)/12),p=2*Math.PI*u*f;
   const gate=Math.min(1,u*240)*Math.max(0,1-u/.41)**1.9;
   const bass=(Math.sin(p)*.28+Math.sin(2*p)*.11+Math.sin(3*p)*.04)*gate;
   left[i]=bass+Math.sin(p*2.01)*gate*.026;right[i]=bass+Math.sin(p*1.99)*gate*.026;
 }
 return {demo:true,done:true,duration,rate,channels:2,chunks:[{left,right}],events,tempos:[{ms:0,bpm:120}]};
}
