// Fictional posts for this session. The displayed title, reaction and recall
// are all derived from the same item, even after putting the phone away.
const posts=[
  ['猫咪第一次见雪','happy',.58,'一只小橘猫踩了个小爪印，还回头闻了半天，太可爱了。'],
  ['公园花海被踩出一条路','angry',.82,'有人为了拍照翻过围栏，把刚开的花全踩倒了，真让人生气。'],
  ['狗狗把扫地机当专车','happy',.93,'小狗坐上去一脸严肃，转弯还知道歪头，我笑得不行。'],
  ['奶奶给流浪猫织了小窝','relaxed',.73,'一排毛线窝里都冒出了小耳朵，看着就暖和。'],
  ['原创画师的署名被抹掉了','angry',.87,'有人把画师的名字擦掉，还说是自己画的，太过分了。'],
  ['鹦鹉学会了门铃声','happy',.9,'它一叫，家里三只狗就跑去开门，结果门外根本没人。'],
  ['雨后街角出现双彩虹','relaxed',.68,'水洼里也倒映着两道彩虹，真漂亮。'],
  ['外卖小哥帮鸭子过马路','happy',.6,'他推着车慢慢走，一串小鸭子跟在后面，好可爱。']
].map(([title,face,strength,detail])=>({title,face,strength,detail}));

export function phoneQuestion(text){
  const q=text.replace(/[，。？！、,.!?\s]/g,'');
  return /(?:刷|翻看|浏览)(?:了|到|着|过|的|都|些|是|个|在|哪)*[什啥哪]|(?:手机|帖子|视频).{0,8}(?:什么|啥|哪)|(?:刚|手机|在).{0,6}看.{0,5}(?:什么|啥|哪)|(?:什么|啥|哪个).{0,5}(?:帖子|视频)|(?:刚才|刚刚|怎么|为啥|为什么).{0,6}(?:笑|生气|气愤|开心|愤怒)/.test(q);
}

export function createFeed(){
  const history=[];
  let elapsed=0,index=0,strength=0,face=null;
  function tick(dt,scrolling){
    if(scrolling){
      elapsed+=dt;
      if(!history.length||elapsed>=6.4){
        history.unshift(posts[index++%posts.length]);
        history.length=Math.min(history.length,4);
        elapsed=0;
      }
    }
    const post=history[0];
    const ramp=x=>Math.max(0,Math.min(x,1));
    const goal=scrolling?post.strength*ramp((elapsed-.45)/.55)*ramp((4.45-elapsed)/1.1):0;
    if(goal>0)face=post.face;
    strength+=(goal-strength)*(1-Math.exp(-dt*9));
    if(strength<.002)strength=0;
  }
  function expressions(base){
    if(!face)return base;
    const mixed={...base,[face]:Math.max(base?.[face]??0,strength)};
    if(!strength)face=null;
    return mixed;
  }
  function answer(text){
    if(!phoneQuestion(text))return null;
    if(!history.length)return '我还没开始刷呢。';
    const mood=/生气|气愤|愤怒/.test(text)?'angry':/笑|开心/.test(text)?'happy':null;
    const post=mood?history.find(p=>p.face===mood):history[0];
    if(!post)return '我刚才看的几条里没有这样的帖子呀。';
    const more=!mood&&/都刷|哪些|还有|上一个|上一条/.test(text)?history[1]:null;
    return '我刚刷到《'+post.title+'》。'+post.detail+(more?' 再前面那条是《'+more.title+'》。':'');
  }
  return {tick,expressions,answer,get current(){return history[0]}};
}
