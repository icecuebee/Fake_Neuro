import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {performanceLayer,wirePerformance} from './npc-performance.mjs';
const src=resolve(process.argv[2]||'npc/npc-web','src');
const load=file=>import(pathToFileURL(resolve(src,file)));
const {compilePlayerGesture}=await load('compile/playerGesture.js');
const {sampleCompiled}=await load('compile/compile.js');
assert.match(wirePerformance(readFileSync(resolve(src,'main.js'),'utf8')), /acting.bind\(tts\)/);
for(const [text,emotion] of [['你好！','happy'],['要不要试试？','surprised'],['真的很抱歉','sad'],['行吧','relaxed'],['太棒了！','happy'],['不是这样的','relaxed']]){
  let opts;
  const tts={speak(t,p,o){opts=o},cancel(){}};
  const layer=performanceLayer(compilePlayerGesture,sampleCompiled);
  layer.bind(tts);
  const tick=(locked=false,base={})=>layer.frame(1/60,base,{}, {aa:.25},locked);
  tts.speak(text);
  assert.deepEqual(tick().bones,{});
  opts.onStart();
  let max=0;
  for(let i=0;i<36;i++){
    if(i%10===0)opts.onBoundary({charIndex:Math.floor(i/10)});
    const {bones,drift,exp}=tick();
    assert.equal(exp.aa,.25);
    assert.ok(drift.head && exp[emotion]>0);
    for(const [key,v] of Object.entries(bones))if(/Arm/.test(key))for(const c of v)max=Math.max(max,Math.abs(c.w));
  }
  console.log(text,emotion,max.toFixed(2));
  if(!text.includes('不是'))assert.ok(max>.15);
  const base={rightHand:[{axis:'up',deg:4,w:1}]};
  assert.deepEqual(tick(true,base).bones,base);
  tts.cancel();
  for(let i=0;i<100;i++)tick();
  assert.deepEqual(tick(),{bones:{},drift:{},exp:{aa:.25}});
}
