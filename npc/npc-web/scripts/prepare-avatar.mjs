import { constants, copyFileSync, existsSync, mkdirSync } from 'node:fs';

const target = new URL('../public/avatar.vrm', import.meta.url);
const sample = new URL('../../../avatar-mocap/src/assets/models/8087383217573817818.vrm', import.meta.url);

if (!existsSync(target)) {
  if (!existsSync(sample)) {
    throw new Error('缺少默认角色。请将可用的 VRM 文件放在 npc/npc-web/public/avatar.vrm。');
  }
  mkdirSync(new URL('.', target), { recursive: true });
  copyFileSync(sample, target, constants.COPYFILE_EXCL);
  console.log('已从本仓库复制默认角色到 public/avatar.vrm，仅在本机使用。');
}

const playerFile = new URL('../public/player-preview.vrm',import.meta.url);
const previewFile = new URL('../../../avatar-mocap/src/assets/models/3859814441197244330.vrm',import.meta.url);
if (!existsSync(playerFile)) copyFileSync(previewFile,playerFile,constants.COPYFILE_EXCL);

// 场景互动以交接使用的两具角色为基准，不替换独立模式的本机角色。
const jointNpc = new URL('../public/npc-preview.vrm',import.meta.url);
if (!existsSync(jointNpc)) copyFileSync(sample,jointNpc,constants.COPYFILE_EXCL);

// Local-only, independent from the two legacy avatar slots.
const lin=new URL('../public/lin-preview.vrm',import.meta.url);
const alternate=new URL('../../../avatar-mocap/src/assets/models/262410318834873893.vrm',import.meta.url);
if(!existsSync(lin)&&existsSync(alternate))copyFileSync(alternate,lin,constants.COPYFILE_EXCL);
