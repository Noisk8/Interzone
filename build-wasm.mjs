import {writeFileSync} from 'node:fs';
/* (module (func (export "clock_ms") (param f64) (result f64)
 * (f64.div (f64.const 60000) (f64.mul (local.get 0) (f64.const 24))))) */
const f64=x=>{const b=Buffer.alloc(8);b.writeDoubleLE(x);return [0x44,...b];};
const name=Buffer.from('clock_ms');const ins=[0,...f64(60000),0x20,0,...f64(24),0xa2,0xa3,0x0b];
const sec=(id,...bytes)=>[id,bytes.length,...bytes];
const wasm=Uint8Array.from([0,97,115,109,1,0,0,0,...sec(1,1,0x60,1,0x7c,1,0x7c),...sec(3,1,0),...sec(7,1,name.length,...name,0,0),...sec(10,1,ins.length,...ins)]);
writeFileSync(new URL('./dist/clock.wasm',import.meta.url),wasm);

