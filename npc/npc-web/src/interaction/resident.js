import {createArbiter} from '../play/arbiter.js';
import {createDirector,silentResponse} from '../play/director.js';
import {createReaction} from '../play/reaction.js';
import {createProximity} from '../play/proximity.js';
import {createRecallTrigger} from '../play/recallTrigger.js';
import {createObserver} from './observer.js';
import {reactionPlan} from '../brain/reflex.js';
import {recallPlan} from '../brain/recall.js';
import {validatePlan} from '../plan/validate.js';
import * as THREE from 'three';
import {makeDirector} from '../motion/body-director.mjs';
import {createRig} from '../play/rig.js';
import {createPlayer} from '../play/player.js';
import {createIdle} from '../play/idle.js';
import {createAttention} from '../play/attention.js';
import {createMemory} from '../brain/memory.js';
import {createBrain} from '../brain/index.js';
import {createGate} from '../perceive/gate.js';
import {PERCEPTION} from '../perceive/config.js';

// Each instance owns its rig, playback clock, perceptual history and dialogue.
// The scene and static occluders are shared. A VRM must be loaded once per actor.
export function createResident({id, vrm, scene, occluder, persona, mode='mock', llmConfig, onStatus, style, occupied=()=>false}) {
  const directorIK = vrm.bodyDirector = makeDirector(THREE,vrm);
  const rig = createRig(vrm,{scene,reach:true});
  const gate = createGate({...PERCEPTION,occluder:(a,b)=>occluder.query(a,b)});
  const attention=createAttention();
  const idle=createIdle(), player=createPlayer(rig);
  const memory=createMemory({style,clock:()=>performance.now()/1000});
  const brain=createBrain({persona, memory, mode, llmConfig, onStatus, availableExpressions:rig.availableExpressions});
  const arbiter=createArbiter(),reaction=createReaction(),proximity=createProximity();
  const recallTrigger=createRecallTrigger();
  const director=createDirector({player,arbiter,availableExpressions:rig.availableExpressions,
    occupied:()=>occupied()||(player.playing&&player.state.source!=='reflex')});
  const observer=createObserver({memory,proximity,recallTrigger,director});
  function startResponse(built,source){
    const validation=validatePlan(built.plan,{availableExpressions:rig.availableExpressions});
    if(!validation.ok||!validation.plan)return null;
    const compiled=director.prepare(validation.plan);
    return director.start(compiled,source)?{...built,plan:validation.plan,validation,compiled}:null;
  }
  function response(decision,source){
    return source==='recall'?recallPlan(decision,0):silentResponse(reactionPlan(decision,0));
  }
  function interrupt(){
    player.stop();
    arbiter.reset();
    reaction.reset();
    vrm.roomMotion?.cancel();
  }
  // Leaving the room clears transient stimuli and seats, not learned facts.
  function setPresent(present,pipeline){
    if(!present){
      interrupt();
      vrm.roomMotion?.reset();
      rig.reset();
    }
    gate.reset();attention.reset();recallTrigger.reset();proximity.reset();
    memory.clearRecall();pipeline?.reset();
    vrm.scene.visible=present;
    if(present){vrm.scene.updateMatrixWorld(true);vrm.springBoneManager?.reset();}
  }
  return {id,vrm,rig,directorIK,gate,attention,idle,player,memory,brain,
    mind:memory.experience.mind,notebook:memory.experience.notebook,observer,
    arbiter,reaction,proximity,recallTrigger,director,response,startResponse,interrupt,setPresent};
}
