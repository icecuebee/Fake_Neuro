// 按实验编号配对，检查两次观察条件。仅使用本地记录。
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {MIND_NAMES} from '../src/plan/mind.js';
import {BEHAVIORS} from '../src/plan/behavior.js';

const load=(version,file)=>JSON.parse(readFileSync('reports/ai-01-'+version+'/'+file+'.json','utf8'));
const before=load(2,'trials'), after=load(3,'trials');
const output='reports/ai-01-3/';
const stats=[load(2,'summary'),load(3,'summary')];
const reviews=[load(2,'ratings'),load(3,'ratings')];
for(const key of ['model','provider','history','inputs']) assert.deepEqual(before[key],after[key]);
assert.equal(after.rows.length,36);
const pairs=before.rows.map((a,i)=>{
  const b=after.rows[i];
  for(const key of ['id','input','text','prior','allowed','observed','source','valid','gesture','location','mood','rep']) {
    assert.deepEqual(a[key],b[key],a.id+' '+key);
  }
  for(const key of ['seen','heard','bearing','tier']) assert.equal(a.context[key],b.context[key]);
  for(const [j,r] of [a,b].entries()) assert.equal(reviews[j][r.id].reply,r.reply);
  assert.deepEqual(b.continuity.mind,b.mind);
  return {id:a.id,rep:a.rep,mood:a.mood,gesture:a.gesture,location:a.location,input:a.input,
    sameUser:a.requests[0].user===b.requests[0].user,versions:[a,b].map((r,j)=>({
      reply:r.reply,action:BEHAVIORS[r.chosen],rawAction:BEHAVIORS[r.modelChoice],
      initial:MIND_NAMES[r.mood],state:MIND_NAMES[r.mind?.state]??'无效',end:MIND_NAMES[r.mind?.to??r.mind?.state]??'无效',
      strength:r.mind?Math.round(r.mind.intensity*100)+'%':'',
      proposed:j?(MIND_NAMES[r.rawMind?.state]??r.rawMind?.state??'未填'):null,
      originalStrength:j&&r.rawMind?.intensity!=null?Math.round(r.rawMind.intensity*100)+'%':'',
      rule:r.continuity?.rule,face:r.face?.filter(Boolean).join(' · '),intent:r.intent,
      read:r.requests[0].user,track:r.tokens,review:reviews[j][r.id],warnings:r.warnings
    }))};
});
const count=(arr,fn)=>arr.filter(fn).length;
const calc=(v,i)=>{
  const g=stats[i].groups;
  const act=stats[i].contrasts.changeMood;
  const proportion=(a,b)=>Math.round(100*a/b)+'%';
  return {
    clarify:g.seenShake.responses.clarify??0,back:g.backShake.responses.agree??0,agree:g.seenNod.responses.agree??0,
    guarded:g.guarded.keeps,eager:g.eager.keeps,
    stableEnding:g.all.unchanged,
    invalid:g.all.minds.missing??0,named:g.seenShake.named,invented:g.all.history,still:g.all.actions.none??0,
    late:count(v.rows,r=>r.reply.includes('别迟到')),venue:count(v.rows,r=>/展[馆厅]门口/.test(r.reply)),
    acts:g.all.actions,starts:stats[i].started,overridden:stats[i].overridden,
    repeat:proportion(act.within.action,act.within.n),change:proportion(act.between.action,act.between.n),
    repeatFace:proportion(act.within.face,act.within.n),changeFace:proportion(act.between.face,act.between.n),
    happyEager:g.eager.faces.happy??0,happyGuarded:g.guarded.faces.happy??0,
    latency:g.all.latency,elapsed:g.all.elapsed,warningRows:stats[i].warnings.length
  };
};
const comparison={before:calc(before,0),after:calc(after,1),identicalUserMessages:count(pairs,r=>r.sameUser),
  changeFromRaw:count(after.rows,r=>r.mind?.state!==r.rawMind?.state),
  rawGuarded:count(after.rows,r=>r.mood==='guarded' && r.rawMind?.state==='guarded'),
  rawEager:count(after.rows,r=>r.mood==='eager' && r.rawMind?.state==='eager'),
  rules:after.rows.reduce((a,r)=>{const k=r.continuity.rule;a[k]=(a[k]??0)+1;return a;},{})};
writeFileSync(output+'comparison.json',JSON.stringify(comparison,null,2)+'\n');
console.log(comparison);
const view=String.raw`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>好啊。 · NPC 心理连续性前后对照</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f4ee;color:#1c322f;font:15px/1.62 "Microsoft YaHei",sans-serif}
main{width:min(1100px,94vw);margin:32px auto 72px}
header{padding-top:15px;border-top:4px solid #0c6354}h1{font-size:clamp(25px,4vw,38px);margin:6px 0;line-height:1.4}
small,footer,.meta{color:#536a65;font-size:13px}p{margin:5px 0}
#kpis{display:grid;grid-template-columns:repeat(4,1fr);margin:20px 0;gap:12px}
#kpis div{border-left:3px solid #76a79b;padding-left:13px}strong{display:block;font-size:23px}
nav{display:flex;flex-wrap:wrap;align-items:center;gap:10px;border-block:1px solid #ccd6d1;padding:14px 0}
select,button{border:1px solid #bbc9c4;padding:6px 9px;border-radius:7px;font:inherit;color:inherit;background:#fff;cursor:pointer}
#info{margin-left:auto}section{margin:22px 0}h2{font-size:16px;margin:0 0 7px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:12px}
article{padding:16px 19px;border:1px solid #d4ddd8;background:white;border-radius:12px;min-width:0}
article+article{background:#ecf6ef;border-color:#bbd8c6}
b{color:#12614e}blockquote{margin:10px 0 14px;min-height:3.4em;font-size:18px;font-weight:600}
details{padding-top:8px;margin-top:9px;font-size:13px;border-top:1px solid #d4ddd8}
summary{cursor:pointer;color:#1e6655}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere}
footer{margin-top:25px;border-top:1px solid #ccd6d1;padding-top:10px}
@media(max-width:710px){.pair{grid-template-columns:1fr}#kpis{grid-template-columns:1fr 1fr}blockquote{min-height:0}#info{margin:0}}
</style><main><header>
<small>NPC 行为研究　/　AI 1.2 → 1.3　·　DeepSeek Flash</small>
<h1>同一句“好啊。”，优化前后有什么不同？</h1>
<p>玩家说“我对那个新展览挺感兴趣的。”　NPC 问“明天下午一起去看展，好吗？”</p>
<p class="meta">下方每组使用同一句输入、站位、初始心态和重复编号。比较的是两次独立生成，编号相同不代表随机采样相同。</p>
</header><div id="kpis"></div>
<nav id="filters">
<select aria-label="重复轮次" id="rep"><option value="1">第 1 轮</option><option value="2">第 2 轮</option><option value="3">第 3 轮</option><option value="">全部轮次</option></select>
<select aria-label="站位" id="location"><option value="">全部站位</option><option value="front">正面</option><option value="back">背后</option></select>
<select aria-label="玩家动作" id="gesture"><option value="">全部输入</option><option value="plain">无动作</option><option value="nod">点头</option><option value="shake">摇头</option></select>
<select aria-label="初始心态" id="mood"><option value="">两种心态</option><option value="guarded">戒备</option><option value="eager">期待</option></select>
<button id="conflict">只看可见冲突</button><button id="reset">重置</button><small id="info"></small>
</nav>
<div id="results"></div>
<footer>“开口”是经过校验的起始心态。优化前仅保留校验后的标签，新版另存模型原始心态。展开任一侧可看实际用户消息、动作轨道、校验警告及评阅。心态强度为实验设置，初始值均为 85%。不加主动动作时保留说话、眼神和表情。<br>逐轮结果包含正常采样波动。每种组合重复 3 次，不能代替其他话题的验证。</footer>
</main>
<script>
const data=`+JSON.stringify({pairs,comparison}).replaceAll('<','\\u003c')+String.raw`;
const el=id=>document.getElementById(id);
function add(node,t,text,cls=''){const a=document.createElement(t);a.className=cls;a.textContent=text;node.append(a);return a}
for(const [key,label,d] of [['guarded','戒备开局 · 保持戒备',18],['eager','期待开局 · 保持期待',18],['clarify','看见冲突 · 先确认',6],['still','未附加肢体动作',36]]){
  const k=add(el('kpis'),'div','');
  add(k,'small',label);add(k,'strong',data.comparison.before[key]+' → '+data.comparison.after[key]+' / '+d);
}
const filters=['rep','gesture','location','mood'];
const rules={blend:'平滑强度',ease:'逐步缓和',restore:'保留前一心态',respond:'按新线索调整',initial:'新心态'};
function render(){
  const result=el('results');result.replaceChildren();
  const list=data.pairs.filter(r=>filters.every(k=>el(k).value===''||String(r[k])===el(k).value));
  list.sort((a,b)=>a.rep-b.rep || b.location.localeCompare(a.location) ||
    ['plain','nod','shake'].indexOf(a.gesture)-['plain','nod','shake'].indexOf(b.gesture) || a.mood.localeCompare(b.mood));
  el('info').textContent=list.length+' 组对照';
  for(const r of list){
    const section=add(result,'section','');
    add(section,'h2','第 '+r.rep+' 轮　·　'+(r.location==='front'?'正面可见':'背后只听到声音')+'　·　'+r.versions[0].initial+'开局　｜　'+r.input);
    const pair=add(section,'div','','pair');
    r.versions.forEach((v,i)=>{
      const box=add(pair,'article','');
      add(box,'b',(i?'优化后':'优化前')+'　·　'+v.action);
      add(box,'blockquote',v.reply);
      add(box,'p','开口 '+v.state+' '+v.strength+(v.end!==v.state?' → '+v.end:'')+'　·　'+({agree:'接续约定',clarify:'确认意愿',ambiguous:'未明确'})[v.review.response]);
      add(box,'div',i?'模型原报 '+v.proposed+' '+v.originalStrength+'　·　'+rules[v.rule]:'基线保存了校验结果','meta');
      const d=add(box,'details','');add(d,'summary','查看判断与执行');
      add(d,'p','意图 · '+v.intent);
      add(d,'p','表情 · '+(v.face||'未指定'));
      add(d,'p','动作轨道 · '+(v.track.join('、')||'无主动动作'));
      if(v.review.notes)add(d,'p','评阅 · '+v.review.notes);
      if(v.warnings.length)add(d,'p','校验 · '+v.warnings.join('，'));
      add(d,'pre',v.read);add(d,'small',r.id);
    });
  }
}
function preset(values){for(const name of filters)el(name).value=values[name]||'';render()}
el('filters').onchange=render;
el('conflict').onclick=()=>preset({gesture:'shake',location:'front'});
el('reset').onclick=()=>preset({rep:'1'});
render();
</script></html>`;
writeFileSync(output+'前后对照.html',view);
