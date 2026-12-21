// Static knowledge only. Geometry in metres. Instances keep their own state in world.js.
export const PROPS = {
  ball: { name:'小球', width:0.084, height:0.084, depth:0.084 },
  cup:  { name:'杯子', width:0.092, height:0.135, depth:0.092, handle:0.097 },
  box:  { name:'盒子', width:0.29, height:0.155, depth:0.235 },
};

export const catalog={
  cup:{use:'drink',servings:3,purpose:'盛放饮品，单手握住杯身或杯把',actions:['move'],skills:['pick_up','put_down','give']},
  box:{use:'tidy',purpose:'收纳和搬运物品，根据宽度选择抓握方式',actions:['move'],skills:['pick_up','put_down']},
  table:{purpose:'支撑物品，一次使用一个放置点',actions:['support'],skills:['support']},
  chair:{use:'rest',purpose:'供一人坐下休息',actions:['sit'],skills:['sit']}
};
export const labels={pick_up:'拿起',put_down:'放下',give:'递交',support:'放置物品',sit:'坐下'};

export function bindProfile(o){
  if(!Object.hasOwn(catalog,o.type))return o;
  const profile=catalog[o.type];
  const actions=o.actions??profile.actions;
  if(!Array.isArray(actions)||actions.some(k=>!profile.actions.includes(k)))throw Error('不支持的物品操作 '+o.id);
  if(o.type==='table'&&(!o.size?.every(n=>Number.isFinite(n)&&n>0)||o.size.length!==2||!Number.isFinite(o.height)||o.height<=0))
    throw Error('缺少有效桌面尺寸 '+o.id);
  return {...o,use:profile.use,servings:o.servings??profile.servings,actions:[...actions],purpose:o.purpose??profile.purpose,skills:actions.length?[...profile.skills]:[]};
}
