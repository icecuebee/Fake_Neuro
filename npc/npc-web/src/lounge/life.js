// Needs belong to one resident. Only completed bites, never a promise or a scoop, feed them.
const clamp=n=>Math.max(0,Math.min(100,n));
const key=id=>'lounge.needs.v1.'+id;
export function needs(id){
  let hunger=id==='yu'?78:54;
  try{
    const saved=JSON.parse(sessionStorage.getItem(key(id)));
    if(Number.isFinite(saved?.hunger))hunger=clamp(saved.hunger);
  }catch{}
  return {hunger,cooldown:0,goal:'',bites:0};
}
export function saveNeeds(a){
  try{sessionStorage.setItem(key(a.id),JSON.stringify({hunger:a.life.hunger}))}catch{}
}
export function digest(a,dt){
  const l=a.life,old=Math.floor(l.hunger);
  l.cooldown=Math.max(0,l.cooldown-dt);
  l.hunger=clamp(l.hunger+dt*(a.style==='活泼'?.12:.1));
  if(Math.floor(l.hunger)!==old)saveNeeds(a);
}
const biteValue=27;
export const portionsNeeded=a=>Math.ceil(a.life.hunger/biteValue);
export function feed(a){
  a.life.bites++;
  a.life.hunger=clamp(a.life.hunger-biteValue);
  a.mind.energy=Math.min(1,a.mind.energy+.09);
  saveNeeds(a);
}
export function appetite(a){
  const h=a.life.hunger;
  return h<16?'刚吃饱，吃不下了':h<35?'还不饿':h<65?'有点饿':h<88?'饿了，想吃饭':'非常饿';
}
function wantsRest(m){
  return m.boundary||m.rest>0||m.energy<.32||['guarded','tired','hesitant'].includes(m.state);
}
export function shareMeal(a){
  return !wantsRest(a.mind)&&a.mind.trust>=.4&&a.mind.state!=='shy';
}
export function willingGuest(a){
  return a.life.hunger>=25&&shareMeal(a);
}
export function priority(a,carrying){
  const {life:l,mind:m}=a;
  if(wantsRest(m))return {score:0,goal:'先休息'};
  if(carrying)return {score:0,goal:'手里有杯子'};
  if(l.cooldown>0)return {score:0,goal:l.goal||'稍后再安排'};
  const threshold=70+(a.style==='慵懒'?9:0)-(m.state==='eager'||m.state==='excited'?5:0);
  if(l.hunger<threshold)return {score:0,goal:'自由活动'};
  return {score:l.hunger-threshold+1+m.energy*4,goal:'准备做饭'};
}
export function chooseCook(actors,carrying){
  let best=0,cook=null;
  for(const a of actors){
    const {score}=priority(a,carrying(a));
    if(score>best){best=score;cook=a}
  }
  return cook;
}
