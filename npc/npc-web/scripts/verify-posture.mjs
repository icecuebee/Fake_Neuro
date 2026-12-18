import assert from 'node:assert/strict';

const cases=['cup-standard','cup-knee','cup-floor','box-floor','ball-waist'];
const key=r=>[r.id,r.hz,r.side,r.prop,r.level].join('-');

// 距离单位为毫米，角度单位为度。阈值用于五套样本的回归预警。
export function verifyPosture(rows) {
  const required=new Set();
  for(const id of 'GRAHE') for(const [hz,side] of [[30,'right'],[60,'left']]){
    for(const test of cases) required.add([id,hz,side,test].join('-'));
  }
  for(const r of rows){
    const name=key(r);
    const check=(ok,msg)=>assert.ok(ok,name+' '+msg);
    const inside=(x,min,max)=>Number.isFinite(x)&&x>=min&&x<=max;
    check(required.delete(name),'重复或未知场景');
    check(r.phase==='done' && r.grab && r.frames>r.hz,'未完整取放');
    check(inside(r.gap,0,2),'持物抓点脱离');
    check(inside(r.wrist,0,78) && inside(r.armSpeed,1,230),'手腕偏折或上臂转速超限');
    check(inside(r.grab.elbow,10,139) && inside(r.grab.kneeFlex,0,144),'肘膝屈伸超限');
    check(inside(r.length,250,1100) && inside(r.torso,120,1100),'前臂过于靠近躯干轴');
    check(inside(r.knee,55,1500),'前臂过于靠近同侧膝盖');
    if(r.prop!=='box'){
      check(inside(r.free,50,1500),'空闲前臂过于靠近同侧膝盖');
      check(inside(r.floor,35,2000) && inside(r.approachFloor,35,2000),'空闲手过低');
    }
    if(r.prop==='box'||r.prop==='ball'){
      check(inside(r.grab.finger,0,10),'指骨穿入物体或离开表面过远');
      check(inside(r.grab.index,3,65),'食指未按物体形状弯曲');
    }
    if(r.level==='floor'){
      check(inside(r.grab.width/r.length,0.28,0.76),'深蹲时两膝间距异常');
      check(inside(r.grab.bend,0,65),'深蹲抓握时腕部过度偏折');
    }
  }
  assert.equal(required.size,0,'姿态记录缺项 '+[...required].join(', '));
  console.log('五模型 50 组取放通过，检查肘膝屈伸、腕角、空闲手离地、前臂间隙及握球与托盒的指骨位置');
}
