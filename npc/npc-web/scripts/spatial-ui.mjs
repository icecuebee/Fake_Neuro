import { graphicsArgs } from './graphics-args.mjs';
import {createServer} from 'vite';
import {chromium} from 'playwright';
import {mkdirSync,writeFileSync} from 'node:fs';
const server=await createServer({configFile:false,server:{host:'127.0.0.1',port:5412,hmr:false,open:false},logLevel:'error'});
// 每次验收保留独立记录，避免重跑时把历史截图和本轮失败拼到一起。
const dir='reports/spatial-ui/'+new Date().toISOString().replace(/[:.]/g,'-');
console.log('本次验收目录',dir);
mkdirSync(dir,{recursive:true});
let browser;
try{
 await server.listen();
 const base=server.resolvedUrls.local[0];
 browser=await chromium.launch({args:[...graphicsArgs]});
 for(const who of (process.env.CASES??(process.argv.includes('--extended')?'stand-click,hold,reverse,adjust,back,pause,stop,early,late,range':'player,npc,far,side,cancel,stand')).split(',')){
  const page=await browser.newPage({viewport:{width:900,height:680},deviceScaleFactor:0.65});
  const errors=[];
  page.on('pageerror',e=>{console.log('error',e.message);errors.push(e.message);});
  await page.route('**/*',r=>new URL(r.request().url()).origin===new URL(base).origin?r.continue():r.abort());
  await page.goto(base);
  const el=k=>page.locator('#'+k);
  await page.locator('#boot.hide').waitFor({state:'attached',timeout:80000});
  if(!await page.locator('#debug.open').count())await page.keyboard.press('F2');
  await page.waitForTimeout(850);
  await page.keyboard.press('F3');
  await el('brain-mode').selectOption('mock');
  await page.keyboard.press('F2');
  await el('tts-toggle').uncheck();
  const holder=who==='npc'?'npc':'player';
  const fromStand=who==='stand' || who.startsWith('stand-');
  await el('intent-object').selectOption(fromStand?'stand':holder);
  if(await page.locator('#debug.open').count())await page.keyboard.press('F2');
  await page.waitForTimeout(1600);
  if((await el('debug').boundingBox()).x < 899)throw Error('F2 面板未完全收起');
  if(fromStand){
    await el('held-take').click();
    await el('held-offer').waitFor({state:'visible',timeout:40000});
    // 独立对照，默认六项仍保留取杯后立刻递出的操作。
    if(who==='stand-settled')await page.waitForTimeout(2000);
  }
  if(['far','side','range'].includes(who)){
    const key=who==='side'?'e':'s';
    await page.keyboard.down(key);
    const until=Date.now()+6500;
    const distance=()=>el('cup-space').textContent().then(s=>Number(s.split(' ')[1]));
    const threshold=who==='range'?3.38:who==='far'?2.06:1.42;
    while(Date.now()<until && await distance()<threshold)await page.waitForTimeout(35);
    await page.keyboard.up(key);
    await page.waitForTimeout(1300);
  }
  const before=await el('cup-space').textContent();
  console.log(who,before);
  const capture=key=>page.screenshot({path:dir+'/'+who+'-'+key+'.png'});
  if(who==='far'){
    await page.mouse.move(408,230);
    for(let n=0;n<9;n++)await page.mouse.wheel(0,90);
    await page.waitForTimeout(780);
  }
  if(who!=='stand-click')await capture('start');
  const input=who==='npc'?'（伸手）给我吧。':'（递杯）给你。';
  const send=async text=>{await el('input').fill(text);await el('input').press('Enter');};
  if(who==='side'||who==='stand-click')await el('held-offer').click();
  else if(who==='hold'){
    await el('held-hold').click();
    await page.getByText('递出中，可说“给你”',{exact:true}).waitFor({timeout:10000});
    await send('给你。');
  }
  else{
    await el('input').fill(input);
    await el('input').press('Enter');
  }
  const rows=[],start=Date.now();
  let last='',walk=false,cancel=false,finished=false,contact=false;
  let action='',resumed=false,second=false;
  const expectedStop=['cancel','back','stop','early','range'].includes(who);
  const move=async key=>{
    await page.mouse.click(58,100);
    await page.keyboard.down(key);
    if(key==='e'){
      // 看到界面确认移动后立刻松键，避免用固定按键时长在快慢机器上走出不同距离。
      await el('held-status').filter({hasText:'等待玩家站稳'}).waitFor({timeout:2400}).catch(()=>{});
      const ui=await el('held-status').textContent();
      rows.push({ms:Date.now()-start,ui,status:await el('cup-status').textContent()});
    }else await page.waitForTimeout(300);
    await page.keyboard.up(key);
  };
  while(Date.now()-start<(who==='reverse'?155000:85000)){
    // 换手后的收回按钮只短暂可用，避免截图阻塞而错过点击时机。
    await page.waitForTimeout(who==='late' ? 65 : 300);
    const ui=await el('held-status').textContent(),status=await el('cup-status').textContent();
    if(finished && !ui.includes('正在返回') && !(await el('cup-space').textContent()).includes('正在返回')){
      if(who!=='reverse' || second)break;
      await send('（伸手）给我吧。');
      second=true;action='反向索要';finished=false;contact=false;
      continue;
    }
    if(!walk && Date.now()-start>22000)break;
    if(!contact && /确认握稳|已换手/.test(ui) && who!=='late'){contact=true;await capture('contact');}
    if(last===ui+status)continue;
    const row={ms:Date.now()-start,ui,status};
    rows.push(row);last=ui+status;
    if(!ui.includes('相距') || !walk)console.log(who,row.ms,ui,status);
    if(!walk && ui.includes('正在靠近')){
      walk=true;
      if(who==='back'||who==='adjust'){
        action=who==='back'?'s':'e';await move(action);
      }else if(who==='pause'||who==='stop'){
        action=who==='pause'?'等一下。':'算了，不要了。';await send(action);
      }else await capture('walk');
    }
    if(who==='pause' && !resumed && /已暂停|等待你点击/.test(ui)){
      await page.waitForTimeout(900);
      await capture('paused');
      await send('准备好了。');resumed=true;
    }
    if(!action && (who==='early' && ui==='递出' || who==='late' && ui.includes('已换手'))){
      action=ui+'时点击收回';
      await el('held-cancel').click({timeout:3000});
      if (who==='late') await capture('contact');
    }
    if(who==='range' && /没有取杯|不启动交接/.test(status)){finished=true;continue;}
    if(who==='back' && /退开|离开原位置/.test(status)){finished=true;continue;}
    if(who==='stop' && action && /没有取杯|不启动交接/.test(status)){finished=true;continue;}
    if(second && !status.includes('玩家持杯') && status.includes('已交接'))continue;
    if(who==='cancel' && walk && !cancel && ui.includes('正在靠近') && Number(ui.match(/[0-9.]+/)?.[0])<1.25){
      await el('held-cancel').click({timeout:3000});cancel=true;
    }
    if(/已交接|已撤回/.test(status)){finished=true;continue;}
    if(/不启动交接|发生变化|不适合交接|超时|未达到|握位置|被挡住|没有取杯|不可见|离开|无法|过远/.test(status))break;
    if(!walk && row.ms>24000)break;
  }
  await capture('end');
  if(!await page.locator('#debug.open').count())await page.keyboard.press('F2');
  await page.waitForTimeout(380);
  const after=await el('cup-space').textContent();
  const result={who,input:who==='hold'?'递出并保持 → 给你。':input,before,after,action,resumed,rows,holder:await el('intent-object').inputValue(),
    reading:await el('intent-readout').textContent(),history:await el('cup-history').textContent(),
    detail:await el('pair-status').textContent(),errors,walk};
  console.log(who,after,result.holder,result.reading,result.history,result.detail);
  await page.close();
  const expected=expectedStop || who==='reverse' || holder==='npc'?'player':'npc';
  const count=expectedStop?0:who==='reverse'?2:1;
  const intervention=['early','late','pause','stop','adjust','back','reverse'].includes(who);
  const distance=s=>Number(s.split(' ')[1]);
  const checks={
    walk:walk===(who!=='range'),finished,holder:result.holder===expected,
    count:result.history.includes('成功换手 '+count+' 次'),
    noError:!errors.length,returned:!after.includes('正在返回') && !after.includes('返回路线'),
    action:!intervention || !!action,withdraw:who!=='cancel'||cancel,
    resumed:who!=='pause' || resumed,
    resumedPosition:who!=='adjust'||rows.some(r=>(r.ui+r.status).includes('等待玩家站稳')),
    afterCommit:who!=='late'||rows.some(r=>r.status.includes('提前结束')),
    range:who!=='range'||before.includes('距离过远'),
    distance:['back','adjust'].includes(who)||Math.abs(distance(before)-distance(after))<=0.03,
    start:who==='far'?distance(before)>=1.85:who==='side'?distance(before)>1.38:true
  };
  result.failed=Object.keys(checks).filter(k=>!checks[k]);
  writeFileSync(dir+'/'+who+'.json',JSON.stringify(result,null,2)+'\n');
  if(result.failed.length){console.log('不通过',who,result.failed);process.exitCode=1;}
  else console.log('通过',who);
 }
}finally{await browser?.close();await server.close();}
