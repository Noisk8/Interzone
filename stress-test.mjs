// Cinco minutos de datos en tiempo acelerado; no mide latencia física.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createLiveJournal,createMemoryAutosaveBackend,recoverInterruptedTake} from './dist/autosave.mjs';
import {createInstrument,makeTracks,routeAudioChunk,routeMidiEvent} from './dist/instruments.mjs';

test('Recuperación de cinco minutos multipista a 48 kHz con fallos intermitentes',async()=>{
 const rate=48000, seconds=300;
 const instruments=['909','808'].map((id,index)=>createInstrument(index,{
  id,portId:'usb',midiChannel:index+10,audioDeviceId:id
 }));
 const tracks=makeTracks(instruments,()=>rate);
 const backend=createMemoryAutosaveBackend();
 const journal=await createLiveJournal({instruments},{backend});
 const put=backend.put;
 let failures=0;
 for(let s=0;s<seconds;s++){
  for(const [i,tr] of tracks.entries()){
   for(let n=0;n<8;n++)routeMidiEvent(tracks,'usb',s*1000+n*125,[0x99+i,36+n,100]);
   for(let offset=0;offset<rate;offset+=4096){
    const left=new Float32Array(Math.min(4096,rate-offset));
    left.fill((s+1)*(i?1:-1)/seconds);
    routeAudioChunk(tracks,tr.deviceKey,{left,right:left,channels:1});
   }
  }
  if(s%2===0)continue;
  const fail=s%30===15;
  backend.put=fail?async()=>{failures++;throw new Error('Fallo transitorio');}:put;
  assert.equal((await journal.flush({tracks},(s+1)*1000)).ok,!fail);
 }
 assert.equal(failures,10);
 const {take}=await recoverInterruptedTake({backend});
 assert.equal(take.duration,seconds*1000);
 assert.equal(take.tracks.length,2);
 for(const [i,tr] of take.tracks.entries()){
  assert.equal(tr.events.length,seconds*8);
  assert.deepEqual(tr.events,tracks[i].events);
  assert.equal(tr.chunks.length,tracks[i].chunks.length);
  assert.equal(tr.chunks.reduce((n,c)=>n+c.left.length,0),seconds*rate);
  for(const [j,c] of tr.chunks.entries())assert.deepEqual(c.left,tracks[i].chunks[j].left);
 }
});
