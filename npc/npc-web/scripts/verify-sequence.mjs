import assert from 'node:assert/strict';

// 从蒙皮原始骨骼读取局部转角，排除上一节骨骼移动带来的整体位移。
// 首次偏离静息旋转 0.45 度记为启动，时间为毫秒，位置为毫米。
export function verifySequence(rows) {
  assert.equal(rows.length,10);
  for(const id of ['G','R','A','H','E']) for(const hz of [30,60]){
    const r=rows.find(row=>row.id===id && row.hz===hz);
    const why=JSON.stringify(r) ?? id+' '+hz;
    assert(r && r.phase==='done' && r.free>0 && r.end<0.1 && r.gap<1,why);
    const {neck,rightShoulder:s,rightUpperArm:a,rightLowerArm:b,rightHand:w,rightIndexProximal:f}=r.onset;
    assert(neck>0 && s-neck>=60 && a-s>=40 && b-a>=40 && w-b>=30,why);
    assert(r.eye>0 && r.eye<a && r.lead/hz>=0.15,why);
    assert(f>b && f<r.close && r.maxCurl>r.open+3 && r.held>r.maxCurl+10,why);
    assert(r.arc>20 && r.arc<40,why);
    assert(r.release.rightHand>r.release.rightUpperArm && r.release.rightHand<r.free,why);
  }
  console.log('关节启动顺序、预先看向落点、手指准备、搬运弧线和收势通过，五模型共 10 组');
}
