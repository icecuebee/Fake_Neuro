import assert from 'node:assert/strict';
import {neuralVoice} from '../src/play/neuralVoice.js';
const el=()=>({style:{},after(){},addEventListener(){},querySelector:()=>el(),
  querySelectorAll:()=>[el(),el(),el()],closest:()=>el()});
globalThis.document={querySelector:()=>el(),createElement:()=>({...el(),children:[el(),el(),el()]})};
globalThis.localStorage={getItem:()=> '3'};
const original=Float32Array.from({length:2400},(_,i)=>Math.cos(i));
let requests=0,starts=0,ends=0;
const copies=[];
globalThis.fetch=async()=>{requests++;return new Response(new Uint8Array(10))};
globalThis.window=globalThis;
globalThis.AudioContext=class {
  state='running';
  get currentTime(){return performance.now()/1000;}
  async decodeAudioData(){return {duration:.1,sampleRate:24000,length:original.length,numberOfChannels:1,getChannelData:()=>original};}
  createBuffer(ch,length,rate){
    const data=new Float32Array(length);
    copies.push(data);
    return {sampleRate:rate,duration:length/rate,copyToChannel(src,c,pos){data.set(src,pos);}};
  }
  createBufferSource(){
    return {connect(){},disconnect(){},stop(){clearTimeout(this.timer);},
      start(){this.timer=setTimeout(()=>this.onended?.(),this.buffer.duration*1000+14);}};
  }
};
const voice=neuralVoice({enabled:true,cancel(){},speak(){throw Error('unexpected fallback')}},true);
const opts={onStart(){starts++},onEnd(){ends++}};
const line=()=>voice.speak('行吧，杯子给你。',{},opts);
await line();
await line();
const third=line();
setTimeout(()=>voice.cancel(),10);
await third;
await line();
assert.equal(requests,1);
assert.equal(starts,3);
assert.equal(ends,3);
assert.ok(!voice.speaking);
assert.equal(copies.length,4);
for(const samples of copies){
  assert.ok(samples.length>original.length);
  assert.deepEqual(samples.slice(-original.length),original);
}
console.log('One synthesis, four starts including cancellation, every PCM sample preserved.');
