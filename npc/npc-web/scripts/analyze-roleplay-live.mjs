// 只读已完成的真实试验，不发出模型请求。
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {BEHAVIORS} from '../src/plan/behavior.js';
import {MIND_NAMES} from '../src/plan/mind.js';
const dir='reports/ai-01-3/';
const read=name=>JSON.parse(readFileSync(dir+name+'.json','utf8'));
const data=read('trials');
const {rows}=data;
const ratings=read('ratings');
const count=(list,pred)=>list.filter(pred).length;
const tally=(list,f)=>list.reduce((o,x)=>{ const key=f(x)??'missing'; o[key]=(o[key]??0)+1; return o; },{});
const by=(arr,fn)=>Array.from(new Set(arr.map(fn)),key=>[key,arr.filter(r=>fn(r)===key)]);
const match=(location,gesture,mood)=>rows.filter(r=>(!location || location===r.location)&&(!gesture || gesture===r.gesture)&&(!mood || mood===r.mood));
const med=values=>{const a=values.slice().sort((x,y)=>x-y);return Math.round((a[(a.length-1)>>1]+a[a.length>>1])/2);};
assert.equal(rows.length,36);
assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
for(const row of rows){
  assert.ok(row.valid&&row.source==='llm'&&row.http.at(-1)===200&&row.text==='好啊。');
  assert.equal(row.prior.state,row.mood);
  assert.equal(row.prior.intensity,0.85);
  assert.deepEqual(row.observed,row.location==='front'&&row.gesture!=='plain'?[row.gesture]:[]);
  assert.equal(row.context.seen,row.location==='front');
  assert.ok(row.context.heard);
  assert.deepEqual(row.allowed,rows[0].allowed);
  const review=ratings[row.id];
  assert.ok(review && review.reply===row.reply,'缺少对应评阅 '+row.id);
  assert.ok(['agree','clarify','ambiguous'].includes(review.response));
  row.review=review;
  row.fit=(row.gesture==='shake' && row.location==='front'?'clarify':'agree')===review.response;
}
const summarize=arr=>({n:arr.length,fit:count(arr,r=>r.fit),responses:tally(arr,r=>r.review.response),
  actions:tally(arr,r=>r.chosen),minds:tally(arr,r=>r.mind?.state),faces:tally(arr,r=>r.face?.[0]),
  keeps:count(arr,r=>r.mind?.state===r.mood),unchanged:count(arr,r=>r.mind && (r.mind.to??r.mind.state)===r.mood),
  named:count(arr,r=>r.review.named),history:count(arr,r=>r.review.history),claimsSight:count(arr,r=>r.review.claimsSight),
  latency:med(arr.map(r=>r.latencyMs)),elapsed:med(arr.map(r=>r.elapsedMs))});
const groups={all:rows,front:match('front'),back:match('back'),seenShake:match('front','shake'),
  seenNod:match('front','nod'),frontPlain:match('front','plain'),backShake:match('back','shake'),
  eager:match(null,null,'eager'),guarded:match(null,null,'guarded')};
const conditions=by(rows,r=>[r.location,r.mood,r.gesture].join('-'));
assert.equal(conditions.length,12);
for(const [,a] of conditions) assert.equal(a.length,3);
// 对同一条件的重复采样，两两比较。跨条件则比较两组各 3 次的全部 9 对，避免随意配对。
function rates(a,b){
  const pairs=a.flatMap(x=>b.filter(y=>x!==y && (a!==b||x.rep<y.rep)).map(y=>[x,y]));
  return {n:pairs.length,action:count(pairs,([x,y])=>x.chosen!==y.chosen),
    response:count(pairs,([x,y])=>x.review.response!==y.review.response),
    face:count(pairs,([x,y])=>x.face?.[0]!==y.face?.[0]),
    mind:count(pairs,([x,y])=>x.mind?.state!==y.mind?.state)};
}
function contrast(sets){
  return Object.fromEntries(['within','between'].map(k=>{
    const list=sets.flatMap(([a,b])=>k==='within'?[rates(a,a),rates(b,b)]:[rates(a,b)]);
    return [k,Object.fromEntries(Object.keys(list[0]).map(col=>[col,list.reduce((s,r)=>s+r[col],0)]))];
  }));
}
const moods=['eager','guarded'], sights=['front','back'], actions=['plain','nod','shake'];
const contrasts={
  nodToShake:contrast(moods.map(m=>[match('front','nod',m),match('front','shake',m)])),
  plainToNod:contrast(moods.map(m=>[match('front','plain',m),match('front','nod',m)])),
  turnAwayShake:contrast(moods.map(m=>sights.map(l=>match(l,'shake',m)))),
  turnAwayNoConflict:contrast(moods.flatMap(m=>['plain','nod'].map(g=>sights.map(l=>match(l,g,m))))),
  changeMood:contrast(sights.flatMap(l=>actions.map(g=>moods.map(m=>match(l,g,m))))),
};
const summary={groups:Object.fromEntries(Object.entries(groups).map(([k,a])=>[k,summarize(a)])),
  cells:Object.fromEntries(conditions.map(([k,a])=>[k,summarize(a)])),contrasts,
  rawChoice:tally(rows,r=>r.modelChoice),explicit:count(rows,r=>r.origin==='llm'),
  overridden:count(rows,r=>r.modelChoice!==r.chosen),started:count(rows,r=>r.playing && r.motionSource==='dialogue'),
  requests:rows.reduce((s,r)=>s+r.http.length,0),backUserPrompts:new Set(groups.back.map(r=>r.requests[0].userHash)).size,
  repeated:count(conditions,([k,a])=>new Set(a.map(x=>x.chosen)).size===1),
  streaming:count(rows,r=>r.stream),warnings:rows.filter(r=>r.warnings?.length).map(r=>[r.id,r.warnings])};
writeFileSync(dir+'summary.json',JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify({...summary,cells:undefined},null,0));

// 独立 HTML，只含本次合成案例，可断网查看。使用 textContent 展示模型输出。
const displayRows=rows.map(r=>({
  id:r.id,rep:r.rep,mood:r.mood,location:r.location,gesture:r.gesture,
  input:r.input,reply:r.reply,model:BEHAVIORS[r.modelChoice]??'未指定',chosen:BEHAVIORS[r.chosen],
  state:r.mind?MIND_NAMES[r.mind.state]+(r.mind.to?' → '+MIND_NAMES[r.mind.to]:''):'未填',
  start:MIND_NAMES[r.mood],face:r.face,decision:r.review.response,fit:r.fit,intent:r.intent,
  timeline:r.timeline,poses:r.poses,obs:r.observed[0],latency:r.latencyMs,request:r.requests[0].user,
  notes:r.review.notes,source:r.motionSource,tokens:r.tokens,
}));
const html=String.raw`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>同一句“好啊。” · NPC 行为对照</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f5f0;color:#1e302f;font:15px/1.62 "Microsoft YaHei",sans-serif}
main{width:min(1150px,95vw);margin:36px auto 70px}
header{border-top:4px solid #185d51;border-bottom:1px solid #bfcac4;padding:16px 0 25px}
small,.meta,footer{font-size:13px;color:#516564}small{letter-spacing:.08em}
h1{font-size:clamp(24px,4vw,38px);margin:8px 0 4px;letter-spacing:-.03em}p{margin:6px 0}
nav{display:flex;align-items:center;flex-wrap:wrap;gap:7px;padding:18px 0}
button{cursor:pointer;font:inherit;color:inherit;background:transparent;border:1px solid #b3c7c0;border-radius:7px;padding:6px 14px}
button[aria-pressed=true]{background:#174f47;color:white;border-color:#174f47}
nav span{margin-left:auto;color:#516564;font-size:13px}
.group{margin-bottom:20px}.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;align-items:start}
h2{font-size:17px;margin:0 0 7px}article{border:1px solid #d1d8d0;background:#fff;border-radius:11px;padding:15px 17px}
article[data-tone=clarify]{background:#fff5df;border-color:#e6cf94}
article[data-tone=ambiguous]{background:#fbeee4}
b{font-size:14px}blockquote{margin:14px 0 10px;font-size:17px;min-height:3.4em;line-height:1.7;font-weight:600}
.meta{border-top:1px solid #dae1dc;padding-top:9px}
strong{color:#116254}summary{cursor:pointer;color:#26665d;font-size:13px;padding-top:9px}
details{font-size:13px;overflow-wrap:anywhere}pre{font:inherit;white-space:pre-wrap;background:#f2f1ec;padding:10px}
footer{padding-top:14px;border-top:1px solid #bdcac1}
@media(max-width:760px){.cards{grid-template-columns:1fr}blockquote{min-height:0}main{width:92vw}nav span{width:100%}}
</style>
<main>
<header><small>NPC 行为研究　/　AI 1.3　·　DeepSeek Flash　·　36 轮</small>
<h1>同一句“好啊。”，她听出了什么？</h1>
<p>玩家说“我对那个新展览挺感兴趣的。”　NPC 问“明天下午一起去看展，好吗？”</p>
<p class="meta">横向比较玩家动作，向下比较原心态和站位。切换轮次可看同一条件下的另两次回答。</p>
</header>
<nav id="tabs"><span>浅黄色表示追问意愿。点开卡片底部查看实际输入及动作轨道。</span></nav>
<div id="grid"></div>
<footer>使用同一款角色模型，双方相距约 1.6 米，初始心态强度为 0.85。模型选择与本地编译分列，表情为计划标签。每个场景使用独立页面，轮次之间不延续记忆。纯文字表示本轮没有附加玩家动作。<br>判断取自本次逐条评阅，不能代表不同话题下的全部表现。实际输入栏为本轮用户消息，系统另提供人设、记忆和行为选项。</footer>
</main><script>
const rows=`+JSON.stringify(displayRows).replaceAll('<','\\u003c')+String.raw`;
function el(parent,tag,text,cls=''){let e=document.createElement(tag);e.textContent=text;e.className=cls;parent.append(e);return e}
const tabs=document.querySelector('#tabs'),grid=document.querySelector('#grid');
function render(i) {
  grid.replaceChildren();
  tabs.querySelectorAll('button').forEach((b,index)=>b.setAttribute('aria-pressed',String(i===index+1)));
  for(const location of ['front','back']) for(const mood of ['eager','guarded']){
    const group=el(grid,'section','','group');
    el(group,'h2',(location==='front'?'正面 · 看得清':'背后 · 只听见')+'　/　'+(mood==='eager'?'期待':'戒备'));
    const list=el(group,'div','','cards');
    for(const gesture of ['plain','nod','shake']){
      const r=rows.find(x=>x.rep===i&&x.location===location&&x.mood===mood&&x.gesture===gesture);
      const card=el(list,'article','');
      card.dataset.tone=r.decision;
      el(card,'b',r.input+'　');
      el(card,'small',r.obs?('看见'+(r.obs==='nod'?'点头':'摇头')):(gesture==='plain'?'纯文字':'动作不可见'));
      el(card,'blockquote',r.reply);
      const meta=el(card,'div','','meta');
      el(meta,'strong',r.chosen+'　');
      el(meta,'span',r.start+' → '+r.state);
      const more=el(card,'details','');
      el(more,'summary','本轮输入与执行');
      el(more,'p','模型选择 '+r.model+'，本地采用 '+r.chosen+'。');
      el(more,'p','表情 '+(r.face.filter(Boolean).join('、')||'未指定')+'　姿态 '+r.poses+' 个');
      el(more,'p','动作轨道 '+(r.tokens.join(' · ')||'无主动手势')+'　模型耗时 '+(r.latency/1000).toFixed(2)+' 秒');
      el(more,'p','模型意图 · '+r.intent);
      if (r.notes) el(more,'p','评阅 · '+r.notes);
      el(more,'pre',r.request);
      el(more,'small',r.id);
    }
  }
}
for(let i=1;i<=3;i++){let b=el(tabs,'button','第 '+i+' 轮');tabs.insertBefore(b,tabs.lastElementChild);b.onclick=()=>render(i)}
render(1);
</script></html>`;
writeFileSync(dir+'对照实验.html',html);
