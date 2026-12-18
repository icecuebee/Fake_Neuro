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
