import assert from 'node:assert/strict';

// 只处理项目样本的 VRM 1.0 GLB，在独立 Buffer 中生成测试副本。
export function reducedModel(input, variant) {
  const end=20+input.readUInt32LE(12);
  const j=JSON.parse(input.subarray(20,end).toString());
  const bin=Buffer.from(input.subarray(end+8));
  const humanoid=j.extensions.VRMC_vrm.humanoid.humanBones;
  const patterns={
    middle:/Middle/, little:/Little/, digits:/Index|Middle|Little|Ring|Thumb/,
    shoulder:/Shoulder/, chest:/^(upperChest|chest)$/, physical:/Index|Middle|Little|Ring|Thumb/,
  };
  const removed=new Map();
  for (const [name,bone] of Object.entries(humanoid)) {
    if(!patterns[variant].test(name)) continue;
    removed.set(bone.node,humanoid[name.startsWith('left')?'leftHand':'rightHand'].node);
    delete humanoid[name];
  }
  assert(removed.size>0);
  const meta={variant,hidden:removed.size,removedNodes:0,mergedWeights:0};
  if(variant==='physical'){
    assert(!j.animations?.length && j.extensions.VRMC_springBone);
    const keep=i=>!removed.has(i);
    const index=new Map();
    j.nodes.forEach((_,i)=>{if(keep(i))index.set(i,index.size);});
    const map=i=>{assert(index.has(i),'引用了已删除的节点 '+i);return index.get(i);};
    const addr=a=>j.bufferViews[a.bufferView].byteOffset+(a.byteOffset??0);
    const processed=new Set();
    for(const [si,skin] of j.skins.entries()){
      const old=skin.joints;
      const next=old.filter(keep);
      const remap=old.map(i=>next.indexOf(removed.get(i)??i));
      assert(remap.every(k=>k>=0));
      const bind=j.accessors[skin.inverseBindMatrices];
      assert.equal(bind.count,old.length);assert.equal(bind.type,'MAT4');assert.equal(bind.componentType,5126);
      const start=addr(bind);
      for(const [k,i] of next.entries()){
        const offset=start+old.indexOf(i)*64;
        bin.copy(bin,start+k*64,offset,offset+64);
      }
      bind.count=next.length;
      skin.joints=next.map(map);
      if(skin.skeleton!=null)skin.skeleton=map(skin.skeleton);
      for(const node of j.nodes.filter(n=>n.skin===si)){
        for(const p of j.meshes[node.mesh].primitives){
          const id=p.attributes.JOINTS_0;
          if(processed.has(id))continue;
          processed.add(id);
          assert(p.attributes.JOINTS_1==null);
          const a=j.accessors[id], w=j.accessors[p.attributes.WEIGHTS_0];
          const size=a.componentType===5121?1:2;
          assert([5121,5123].includes(a.componentType) && w.componentType===5126);
          const js=j.bufferViews[a.bufferView].byteStride??size*4, ws=j.bufferViews[w.bufferView].byteStride??16;
          for(let k=0;k<a.count;k++){
            const at=addr(a)+js*k, wt=addr(w)+ws*k, weights=new Map();
            for(let d=0;d<4;d++){
              const joint=bin.readUIntLE(at+d*size,size);
              const target=remap[joint], weight=bin.readFloatLE(wt+4*d);
              if(!weight)continue;
              assert(target!=null);
              if(removed.has(old[joint]))meta.mergedWeights++;
              weights.set(target,(weights.get(target)??0)+weight);
            }
            const entries=[...weights];
            for(let d=0;d<4;d++){
              const [joint,weight]=entries[d]??[0,0];
              bin.writeUIntLE(joint,at+d*size,size);
              bin.writeFloatLE(weight,wt+4*d);
            }
          }
          delete a.min;delete a.max;delete w.min;delete w.max;
        }
      }
    }
    for(const s of j.scenes)s.nodes=s.nodes.filter(keep).map(map);
    j.nodes=j.nodes.filter((_,i)=>keep(i));
    for(const node of j.nodes)if(node.children){
      node.children=node.children.filter(keep).map(map);
      if(!node.children.length)delete node.children;
    }
    // 包括人体映射、表情绑定、第一人称、碰撞体和弹簧骨。
    function references(o){
      if(!o || typeof o!=='object')return;
      for(const [k,v] of Object.entries(o)){
        if((k==='node'||k==='center') && Number.isInteger(v))o[k]=map(v);
        else references(v);
      }
    }
    references(j.extensions);
    meta.removedNodes=removed.size;
    assert(meta.mergedWeights>0);
  }
  const json=Buffer.from(JSON.stringify(j));
  const size=Math.ceil(json.length/4)*4;
  const bytes=Buffer.alloc(28+size+bin.length,32);
  input.copy(bytes,0,0,20);
  bytes.writeUInt32LE(bytes.length,8);
  bytes.writeUInt32LE(size,12);
  json.copy(bytes,20);
  input.copy(bytes,20+size,end,end+8);
  bin.copy(bytes,28+size);
  return {bytes,meta};
}
