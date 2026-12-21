// Coordinates in metres. Seat orientation is local -Z, matching roomMotion.
export function sunset(base){
  const objects=[];
  function add(id,type,name,x,z,size,extra={}){
    objects.push({id,type,name,x,z,size,actions:[],...extra});
  }
  add('kitchen','fixture','厨房操作台',-1.72,-3.31,[5.16,.68]);
  add('fridge','fixture','冰箱',1.31,-3.25,[.84,.8],{opaque:true});
  add('bar','fixture','吧台',-3.08,-1.46,[2.44,.70]);
  add('plant','fixture','绿植',3.65,-2.36,[.55,.55]);
  add('light','lamp','落地灯',3.79,2.36,[.36,.36],{actions:['toggle']});
  add('left','table','边桌',-2.31,.75,[.62,.58],{height:.71,actions:['support']});
  add('right','table','茶几',1.76,.78,[.64,1.12],{height:.4,actions:['support']});
  const seat=(id,name,x,z,size,yaw,style,height,approach)=>
    add(id,'chair',name,x,z,size,{yaw,style,height,approach,actions:['sit']});
  for(let i=0;i<3;i++){
    seat('sofa'+i,'三人沙发'+(i+1)+'号',3.59,-.25+.73*i,[.88,.73],Math.PI/2,'sofa',.44,.61);
    seat('bar'+i,'吧椅'+(i+1)+'号',-3.86+.78*i,-.74,[.44,.43],0,'stool',.63,-.43);
  }
  seat('solo','单人沙发',2.14,2.69,[.9,.86],0,'solo',.44,.61);
  objects.push({...base.objects.find(o=>o.id==='cup')});
  return {decor:'sunset',name:'杏橙客厅',bounds:{x:4.3,z:3.65},objects,
    actors:base.actors.map(p=>p.kind==='player'?p:{...p,x:p.id==='yu'?.94:-.94,z:-.62,seat:p.id==='yu'?'sofa2':'sofa0'})};
}

export function selectSeat(a,text,world){
  if(world.decor!=='sunset')return a.seat;
  const bar=/吧台|吧椅|高脚/.test(text);
  if(/单人|黄色/.test(text))return 'solo';
  if(!bar&&!/沙发/.test(text)&&a.seat&&world.owner(a.seat)===a.id)return a.seat;
  const group=bar?'bar':'sofa';
  const slot=bar?text.match(/(?:第)?([一二三123])(?:号|把|个|张)/)?.[1]:text.replace('三人','').match(/([一二三123])(?:号|个|张)/)?.[1];
  if(slot)return group+('一二三123'.indexOf(slot)%3);
  if(/中间|中央/.test(text))return group+1;
  if(bar&&/左/.test(text))return group+0;
  if(bar&&/右/.test(text))return group+2;
  if(a.seat.startsWith(group)&&world.owner(a.seat)===a.id)return a.seat;
  const order=a.id==='yu'?[2,1,0]:[0,1,2];
  return group+(order.find(i=>!world.owner(group+i))??order[0]);
}
