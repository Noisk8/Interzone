class Capture extends AudioWorkletProcessor {
 constructor(){
  super();
  this.active=false;this.n=0;this.skip=0;
  this.pool=[];
  for(let k=0;k<16;k++)this.pool.push(new Float32Array(2048));
  this.left=this.alloc();this.right=this.alloc();
  this.peak=0;this.i=0;this.channels=1;
  this.lastFrame=-1;this.xruns=0;
  this.port.onmessage=({data})=>{
   if(data.cmd==='start'){
    this.id=data.id;this.channels=1;this.n=0;
    this.skip=Math.max(0,Math.floor(data.delayFrames||0));
    this.active=true;
   }else if(data.cmd==='stop'&&data.id===this.id){
    this.active=false;this.skip=0;this.flush();
    this.port.postMessage({stop:true,id:this.id});
   }else if(data.cmd==='supply'&&Array.isArray(data.buffers)){
    for(const buf of data.buffers){
     if(buf instanceof ArrayBuffer&&buf.byteLength>=2048*4&&this.pool.length<48){
      this.pool.push(new Float32Array(buf,0,2048));
     }
    }
   }
  };
 }
 alloc(){return this.pool.pop()||new Float32Array(2048);}
 flush(){
  if(!this.n)return;
  const full=this.n===2048;
  const left=full?this.left:this.left.slice(0,this.n);
  if(full)this.left=this.alloc();
  let right=left,transfer=[left.buffer];
  if(this.channels===2){
   right=full?this.right:this.right.slice(0,this.n);
   if(full)this.right=this.alloc();
   transfer=[left.buffer,right.buffer];
  }
  this.port.postMessage({left,right,channels:this.channels,id:this.id},transfer);
  this.n=0;
 }
 process(inputs){
  const [l,r]=inputs[0]||[];if(!l)return true;
  // Detección de xruns: el hilo de audio debe avanzar exactamente un bloque por llamada.
  if(typeof currentFrame==='number'){
   if(this.lastFrame>=0&&currentFrame!==this.lastFrame+l.length)this.xruns++;
   this.lastFrame=currentFrame;
  }
  if(this.active&&r&&this.channels===1){
   this.channels=2;
   if(this.n>0)this.right.set(this.left.subarray(0,this.n));
  }
  const stereo=this.channels===2;
  for(let i=0;i<l.length;i++){
   const b=r?r[i]:l[i];
   this.peak=Math.max(this.peak,Math.abs(l[i]),Math.abs(b));
   if(this.active){
    if(this.skip>0){this.skip--;continue;}
    this.left[this.n]=l[i];
    if(stereo)this.right[this.n]=b;
    if(++this.n>=2048)this.flush();
   }
  }
  if(++this.i>=20){this.port.postMessage({peak:this.peak,xruns:this.xruns});this.peak=0;this.i=0;}
  return true;
 }
}
registerProcessor('pulso-capture',Capture);
