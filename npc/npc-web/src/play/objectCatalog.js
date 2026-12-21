// Static knowledge only. Geometry in metres. Instances keep their own state in world.js.
export const PROPS = {
  tool: { name:'磁吸棒', width:0.072, height:0.135, depth:0.072 },
  ball: { name:'小球', width:0.084, height:0.084, depth:0.084 },
  cup:  { name:'杯子', width:0.092, height:0.135, depth:0.092, handle:0.097 },
  box:  { name:'盒子', width:0.29, height:0.155, depth:0.235 },
};

export const catalog={
  cup:{use:'drink',capacity:3,servings:3,purpose:'盛放饮品，单手握住杯身或杯把',actions:['move'],skills:['pick_up','put_down','give','sip','pour']},
  box:{use:'tidy',purpose:'收纳和搬运物品，根据宽度选择抓握方式',actions:['move'],skills:['pick_up','put_down']},
  tool:{use:'tool',toolFor:'magnetic',purpose:'握住棒身，用底端贴近磁吸盒感应片',actions:['move'],skills:['pick_up','put_down','release']},
  ball:{use:'display',purpose:'可取出展示，也可放入匹配的盒子',actions:['move'],skills:['pick_up','put_down']},
  planter:{purpose:'土干时用杯中一份水浇灌，湿润后无需再浇',actions:['water'],skills:['water']},
  dispenser:{purpose:'自动出水，空杯对准出水口才能接水',actions:['refill'],skills:['refill']},
  table:{purpose:'支撑物品，一次使用一个放置点',actions:['support'],skills:['support']},
  chair:{use:'rest',purpose:'供一人坐下休息',actions:['sit'],skills:['sit']}
};
export const labels={water:'浇水',pour:'倾倒',release:'吸开搭扣',refill:'接水',open:'打开',close:'合上',sip:'喝水',pick_up:'拿起',put_down:'放下',give:'递交',support:'放置物品',sit:'坐下'};

export function bindProfile(o){
  if(!Object.hasOwn(catalog,o.type))return o;
  const profile=catalog[o.type];
  const actions=o.actions??profile.actions;
  if(!Array.isArray(actions)||actions.some(k=>!profile.actions.includes(k)))throw Error('不支持的物品操作 '+o.id);
  if(o.type==='table'&&(!o.size?.every(n=>Number.isFinite(n)&&n>0)||o.size.length!==2||!Number.isFinite(o.height)||o.height<=0))
    throw Error('缺少有效桌面尺寸 '+o.id);
  const skills=actions.length?[...profile.skills]:[];
  if(o.container&&o.type==='box'){
    skills.push('open','close','support');
    o={...o,lid:0};
  }
  if(o.type==='dispenser'&&(!Number.isInteger(o.stock)||o.stock<0||!o.size?.every(n=>n>0)||o.size.length!==2))
    throw Error('缺少有效供水参数 '+o.id);
  const servings=o.servings??profile.servings;
  if(o.type==='cup'&&(!Number.isInteger(servings)||servings<0||servings>profile.capacity))
    throw Error('杯内水量无效 '+o.id);
  return {...o,use:profile.use,toolFor:profile.toolFor,capacity:profile.capacity,servings,actions:[...actions],purpose:o.purpose??profile.purpose,skills};
}
