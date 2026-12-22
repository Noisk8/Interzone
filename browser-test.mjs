// Prueba de integración local: Chromium aislado, IndexedDB real, dispositivos simulados.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {test} from 'node:test';

const {chromium}=createRequire(import.meta.url)('playwright');

async function workstation(t){
 const browser=await chromium.launch({
  executablePath:process.env.CHROME_BIN,
  args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']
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
 await context.addInitScript(()=>{
  const input={id:'keys',name:'Teclado',state:'connected',open:async()=>{}};
  window.note=n=>input.onmidimessage({data:Uint8Array.of(0x90,n,100),timeStamp:performance.now()});
  Object.defineProperty(navigator,'requestMIDIAccess',{value:async()=>({
   inputs:new Map([[input.id,input]]),outputs:new Map()
  })});
 });
 return async()=>{
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto('http://127.0.0.1:'+server.address().port+'/index.html');
  await page.waitForFunction(()=>document.querySelector('#input').value==='keys');
  return page;
 };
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
