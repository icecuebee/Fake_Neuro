import {registerHooks} from 'node:module';
import {wireRoom} from './room-motion.mjs';
registerHooks({load(url,context,next){
 const r=next(url,context);
 if(/\/src\/(play\/(reachStance|rig|body)|brain\/handIntent|interaction\/room|perceive\/environment)\.js$/.test(url))
   return {...r,source:wireRoom(Buffer.from(r.source).toString(),url)};
 return r;
}});
