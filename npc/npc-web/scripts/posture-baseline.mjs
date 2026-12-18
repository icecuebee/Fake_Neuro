import { readFileSync, existsSync } from 'node:fs';

export const previous={name:'before-posture',enforce:'pre',load(id){
  const file=id.match(/\/src\/play\/(\w+)\.js$/)?.[1];
  if(!file)return;
  const path='reports/before-posture/'+file+'.txt';
  if(existsSync(path))return readFileSync(path,'utf8');
}};
