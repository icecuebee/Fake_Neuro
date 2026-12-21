import {variant} from './world.js';

// Build every kit from fresh records. No UI state, world mutation or private NPC facts.
export function workshopScene(base,patch,kit,trial='first'){
  let scene=variant(base,patch);
  const extra=id=>patch.extras.find(o=>o.id===id);
  if(kit==='garden'||kit==='loan'){
    scene.objects.push(extra('fountain'));
    scene=variant(scene,patch.garden);
    scene.objects.push(...patch.gardenItems.filter(o=>o.relay||kit==='garden'));
    if(kit==='loan'){
      const {parcel,storage}=patch.tasks;
      const {requires,latched,purpose,name}=patch.tools.parcel;
      const tool=patch.equipment.find(o=>o.toolFor||o.type==='tool');
      const stand=patch.equipment.find(o=>o.id===tool.holder);
      scene.objects.push({...extra('parcel'),...parcel,requires,latched,purpose,name},
        {...extra('storage'),...storage,x:2.15,z:.46},...patch.contents,
        {...stand,x:-1.96,z:.32},{...tool,trial:undefined});
      scene=variant(scene,{objects:{right:{x:1.15,z:.74},fountain:{x:-2.58,z:.75}}});
    }
    return scene;
  }
  scene.objects.push(...patch.extras);
  if(kit==='small')return variant(scene,{objects:patch.compact});
  if(kit==='tasks'||kit==='tools'){
    scene=variant(scene,{objects:patch.tasks});
    scene.objects.push(...patch.contents);
    if(kit==='tools'){
      scene=variant(scene,{objects:patch.tools});
      scene.objects.push(...patch.equipment);
      scene.objects=scene.objects.map(o=>o.trial?{...o,fault:trial==='all'||trial===o.trial}:o);
    }
  }
  return scene;
}
