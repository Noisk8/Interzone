class Capture extends AudioWorkletProcessor {
 constructor(){
  super();
  this.active=false;this.n=0;this.skip=0;
  this.left=new Float32Array(2048);this.right=new Float32Array(2048);
  this.peak=0;this.i=0;this.channels=1;
  this.lastFrame=-1;this.xruns=0;
  this.port.onmessage=({data})=>{
   if(data.cmd==='start'){
    this.id=data.id;this.channels=1;this.n=0;
    this.skip=Math.max(0,Math.floor(data.delayFrames||0));
    this.active=true;
   }
   if(data.cmd==='stop'&&data.id===this.id){
    this.active=false;this.skip=0;this.flush();
    this.port.postMessage({stop:true,id:this.id});
   }
  };
 }
 flush(){
  if(!this.n)return;
  const left=this.left.slice(0,this.n),right=this.right.slice(0,this.n);
  this.port.postMessage({left,right,channels:this.channels,id:this.id},[left.buffer,right.buffer]);
  this.n=0;
 }
 process(inputs){
  const [l,r]=inputs[0]||[];if(!l)return true;
  // Detección de xruns: el hilo de audio debe avanzar exactamente un bloque por llamada.
  if(typeof currentFrame==='number'){
   if(this.lastFrame>=0&&currentFrame!==this.lastFrame+l.length)this.xruns++;
   this.lastFrame=currentFrame;
  }
  if(this.active)this.channels=Math.max(this.channels,r?2:1);
  for(let i=0;i<l.length;i++){
   const b=r?r[i]:l[i];
   this.peak=Math.max(this.peak,Math.abs(l[i]),Math.abs(b));
   if(this.active){
    if(this.skip>0){this.skip--;continue;}
    this.left[this.n]=l[i];this.right[this.n++]=b;
    if(this.n>=2048)this.flush();
   }
  }
  if(++this.i>=20){this.port.postMessage({peak:this.peak,xruns:this.xruns});this.peak=0;this.i=0;}
  return true;
 }
}
registerProcessor('pulso-capture',Capture);
