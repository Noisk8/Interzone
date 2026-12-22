// Prueba de integración local: Chromium aislado, IndexedDB real, dispositivos simulados.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {test} from 'node:test';

const {chromium}=createRequire(import.meta.url)('playwright');

async function workstation(t,loopback=null){
 const browser=await chromium.launch({
  headless:!loopback,
  executablePath:process.env.CHROME_BIN,
  args:loopback?[]:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']
 });
 t.after(()=>browser.close());
 const context=await browser.newContext();
 const errors=[];
 context.on('weberror',e=>errors.push(e.error().message));
 t.after(()=>assert.deepEqual(errors,[]));
 // El AudioWorklet requiere un origen real, no una respuesta interceptada por Playwright.
 const server=createServer(async({url},res)=>{
  if(!/^\/[\w-]+\.(html|css|mjs|js|wasm)$/.test(url))return res.writeHead(404).end();
  const types={mjs:'text/javascript',js:'text/javascript',wasm:'application/wasm',html:'text/html',css:'text/css'};
  try{
   const body=await readFile(new URL('./dist'+url,import.meta.url));
   res.writeHead(200,{'Content-Type':types[url.split('.').pop()]}).end(body);
  }catch{res.writeHead(404).end();}
 });
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.close();});
 await context.addInitScript(loopback=>{
  if(loopback)Object.defineProperty(navigator,'mediaDevices',{value:undefined});
  const input={id:'keys',name:'Teclado',state:'connected',open:async()=>{}};
  window.sent=[];
  const output={id:'drums',name:'Ritmos',state:'connected',open:async()=>{},
   send([byte],at=performance.now()){
    window.sent.push({byte,at,now:performance.now()});
   }
  };
  window.note=n=>input.onmidimessage({data:Uint8Array.of(0x90,n,100),timeStamp:performance.now()});
  const nativeAccess=navigator.requestMIDIAccess?.bind(navigator);
  Object.defineProperty(navigator,'requestMIDIAccess',{value:async()=>{
   if(loopback){
    const midi=await nativeAccess({sysex:false});
    const unique=(ports,name)=>{
     const matches=[...ports.values()].filter(p=>p.name===name&&p.state==='connected');
     if(matches.length!==1)throw Error('Se requiere exactamente un puerto conectado: '+name);
     return matches[0];
    };
    const source=unique(midi.inputs,loopback.input);
    const target=unique(midi.outputs,loopback.output);
    window.received=[];
    source.onmidimessage=e=>{if(e.data[0]===0xf8)window.received.push(e.timeStamp);};
    await source.open();
    output.open=()=>target.open();
    // Solo pulsos por el cable de retorno: nunca Start, Stop, notas ni SysEx.
    output.send=([byte],at)=>{
     if(byte!==0xf8||window.sent.length>=241)return;
     target.send([byte],at);
     window.sent.push({at});
    };
   }
   return {inputs:new Map([[input.id,input]]),outputs:new Map([[output.id,output]])};
  }});
 },loopback);
 return async()=>{
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto('http://127.0.0.1:'+server.address().port+'/index.html');
  await page.waitForFunction(()=>document.querySelector('#input').value==='keys'||document.querySelector('#status').classList.contains('error'),null,{timeout:loopback?60000:8000});
  assert.equal(await page.inputValue('#input'),'keys',await page.textContent('#status'));
  return page;
 };
}

function timing(sent,received){
 assert.equal(received.length,sent.length,'Retorno incompleto o pulsos ajenos');
 const latency=received.map((at,i)=>at-sent[i].at);
 const jitter=latency.slice(1).map((ms,i)=>Math.abs(ms-latency[i]));
 const stats=values=>{
  values.sort((a,b)=>a-b);
  return {p50:values[Math.ceil(values.length*.5)-1],p99:values[Math.ceil(values.length*.99)-1],max:values.at(-1)};
 };
 return {roundTripMs:stats(latency),intervalErrorMs:stats(jitter)};
}

test('Medición: distingue la latencia de ida y vuelta de la variación entre pulsos',()=>{
 const sent=[0,20,40,60].map(at=>({at}));
 assert.deepEqual(timing(sent,[4,24,46,64]),{
  roundTripMs:{p50:4,p99:6,max:6},intervalErrorMs:{p50:2,p99:2,max:2}
 });
 assert.throws(()=>timing(sent,[4,24,46]),/Retorno incompleto/);
});

if(process.argv[2]==='--loopback'){
 test('Retorno MIDI físico a 120 BPM',async t=>{
  const [, , ,output,input]=process.argv;
  assert.ok(output&&input,'Uso: node browser-test.mjs --loopback "Salida" "Entrada"');
  const open=await workstation(t,{output,input});
  const page=await open();
  await page.waitForFunction(()=>document.querySelector('#transport').textContent.includes('WASM listo'));
  await page.click('#start');
  await page.waitForFunction(()=>window.sent.length===241,null,{timeout:12000});
  await page.click('#stop');
  await page.waitForTimeout(1000);
  const {sent,received}=await page.evaluate(()=>({sent:window.sent,received:window.received}));
  t.diagnostic(JSON.stringify(timing(sent,received)));
 });
}

test('Un instrumento de audio sin toma conserva el tempo y la latencia al reabrir',async t=>{
 const open=await workstation(t);
 const page=await open();
 await page.locator('#bpm').fill('139');
 await page.locator('#latency').evaluate(el=>{el.value='-17';el.dispatchEvent(new Event('change'));});
 await page.locator('#session-mode').filter({hasText:'Autoguardado local'}).waitFor();
 await page.close();
 const restored=await open();
 assert.equal(await restored.inputValue('#bpm'),'139');
 assert.equal(await restored.inputValue('#latency'),'-17');
});

test('Clock MIDI: una pausa de UI de 120 ms no origina huecos, ráfagas tardías ni Stop prematuro',async t=>{
 const open=await workstation(t);
 const page=await open();
 await page.waitForFunction(()=>document.querySelector('#transport').textContent.includes('WASM listo'));
 await page.click('#start');
 await page.waitForFunction(()=>window.sent.some(m=>m.byte===0xf8));
 await page.evaluate(()=>{
  const until=performance.now()+120;
  while(performance.now()<until){ /* Bloqueo deliberado del hilo principal. */ }
 });
 await page.waitForFunction(()=>window.sent.length>=20||window.sent.some(m=>m.byte===0xfc));
 const beforeStop=await page.evaluate(()=>window.sent);
 assert.equal(beforeStop[0].byte,0xfa);
 assert.ok(!beforeStop.some(m=>m.byte===0xfc),'El reloj se detuvo durante el bloqueo');
 const ticks=beforeStop.filter(m=>m.byte===0xf8);
 for(const [i,tick] of ticks.entries()){
  assert.ok(tick.at>=tick.now,'Pulso enviado con retraso');
  assert.ok(Math.abs(tick.at-ticks[0].at-i*500/24)<0.001);
 }
 await page.click('#stop');
 const sent=await page.evaluate(()=>window.sent);
 assert.equal(sent.at(-1).byte,0xfc);
 assert.ok(sent.at(-1).at>Math.max(...sent.filter(m=>m.byte===0xf8).map(m=>m.at)));
});

test('Una transacción abortada se reintenta y la toma sobrevive al cierre y a la reapertura',async t=>{
 const open=await workstation(t);
 const page=await open();
 await page.locator('#audioinfo').filter({hasText:'Hz'}).waitFor({state:'attached'});
 await page.waitForFunction(()=>!document.querySelector('#record').disabled);
 await page.evaluate(()=>{
  const put=IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put=function(value,key){
   const req=put.call(this,value,key);
   if(String(key).startsWith('delta-')){
    IDBObjectStore.prototype.put=put;
    this.transaction.abort();
   }
   return req;
  };
  document.querySelector('#countin').checked=false;
 });
 await page.click('#record');
 await page.waitForFunction(()=>!document.querySelector('#end').disabled);
 await page.evaluate(()=>note(60));
 const mode=page.locator('#session-mode');
 await mode.filter({hasText:'fallo de autoguardado'}).waitFor();
 await mode.filter({hasText:'Grabación protegida'}).waitFor();
 await page.close();
 const recovered=await open();
 assert.match(await recovered.textContent('#take'),/recuperada .*1 eventos MIDI .*1 pista/);
 await recovered.locator('#session-mode').filter({hasText:'Autoguardado local'}).waitFor();
 await recovered.close();
 const saved=await open();
 assert.match(await saved.textContent('#take'),/lista .*1 eventos MIDI .*1 pista/);
});

test('Detener antes del primer intervalo conserva el diario si se aborta la instantánea final',async t=>{
 const open=await workstation(t);
 const page=await open();
 await page.locator('#audioinfo').filter({hasText:'Hz'}).waitFor({state:'attached'});
 await page.evaluate(()=>{
  const put=IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put=function(value,key){
   const req=put.call(this,value,key);
   if(key==='current-session')this.transaction.abort();
   return req;
  };
  document.querySelector('#countin').checked=false;
 });
 await page.click('#record');
 await page.waitForFunction(()=>!document.querySelector('#end').disabled);
 await page.evaluate(()=>note(62));
 await page.click('#end');
 await page.locator('#session-mode').filter({hasText:'fallo de autoguardado'}).waitFor();
 await page.close();
 const recovered=await open();
 assert.match(await recovered.textContent('#take'),/recuperada .*1 eventos MIDI/);
});

test('Cancelar justo antes del primer pulso conserva un ajuste pendiente',async t=>{
 const open=await workstation(t);
 const page=await open();
 await page.locator('#audioinfo').filter({hasText:'Hz'}).waitFor({state:'attached'});
 await page.evaluate(()=>{
  document.querySelector('#countin').checked=true;
  // El último pulso de la cuenta se anuncia unos 500 ms antes del inicio.
  const label=document.querySelector('#take');
  const count=new MutationObserver(()=>{
   if(!label.textContent.includes('4/4'))return;
   count.disconnect();
   setTimeout(()=>{
    const latency=document.querySelector('#latency');
    latency.value='19';
    latency.dispatchEvent(new Event('change'));
   },300);
  });
  count.observe(label,{childList:true});
  const mode=document.querySelector('#session-mode');
  const cancel=new MutationObserver(()=>{
   if(!mode.textContent.includes('pendiente de autoguardado'))return;
   cancel.disconnect();
   document.querySelector('#end').click();
  });
  cancel.observe(mode,{childList:true});
 });
 await page.click('#record');
 await page.locator('#take').filter({hasText:'Grabación cancelada'}).waitFor();
 await page.locator('#session-mode').filter({hasText:'Autoguardado local'}).waitFor({timeout:2000});
 await page.close();
 assert.equal(await (await open()).inputValue('#latency'),'19');
});
