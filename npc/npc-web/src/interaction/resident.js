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
export function createResident({id, vrm, scene, occluder, persona, mode='mock', llmConfig, onStatus}) {
  const directorIK = vrm.bodyDirector = makeDirector(THREE,vrm);
  const rig = createRig(vrm,{scene,reach:true});
  const gate = createGate({...PERCEPTION,occluder:(a,b)=>occluder.query(a,b)});
  const attention=createAttention();
  const idle=createIdle(), player=createPlayer(rig);
  const memory=createMemory({clock:()=>performance.now()/1000});
  const brain=createBrain({persona, memory, mode, llmConfig, onStatus, availableExpressions:rig.availableExpressions});
  return {id,vrm,rig,directorIK,gate,attention,idle,player,memory,brain};
}
