/**
 * ⚠ 生成文件，不要手改 —— `python scripts/gen-viseme-table.py`
 *
 * 星形平面（B–I + G/H）的分片清单。跨度 U+20000–U+323AF（74672 码位，含未分配的洞），
 * 切 19 片、每片 4096 码位；有韵母的共 15147 个（20.3%）。
 *
 * 每片单独一个模块，`import()` 才拉；Vite 会把它切成独立的 chunk 文件，
 * 句子用不到那片就一个字节都不下载 —— 这就是拆片的全部理由。
 */

export const EXT_BASE = 0x20000;
export const EXT_END = 0x323af;
export const EXT_COUNT = 74672;
export const EXT_CHUNK = 4096;
export const EXT_CHUNKS = 19;
export const EXT_KNOWN = 15147;

/* 每片有多少个有韵母的码位（自检用，也是"分片值不值"的账本）
//   ext00  U+20000   1158 个
//   ext01  U+21000   1146 个
//   ext02  U+22000   1256 个
//   ext03  U+23000   1185 个
//   ext04  U+24000   1232 个
//   ext05  U+25000   1466 个
//   ext06  U+26000   1411 个
//   ext07  U+27000   1583 个
//   ext08  U+28000   1455 个
//   ext09  U+29000   1855 个
//   ext10  U+2A000    807 个
//   ext11  U+2B000    130 个
//   ext12  U+2C000    144 个
//   ext13  U+2D000     10 个
//   ext14  U+2E000     52 个
//   ext15  U+2F000      1 个
//   ext16  U+30000     17 个
//   ext17  U+31000    183 个
//   ext18  U+32000     56 个
 */
export const EXT_CHUNK_KNOWN = [1158, 1146, 1256, 1185, 1232, 1466, 1411, 1583, 1455, 1855, 807, 130, 144, 10, 52, 1, 17, 183, 56];

/* 片号 → 动态 import。写成静态箭头函数数组，Vite 与裸 node 都认
 * （`import.meta.glob` 只有 Vite 认，而自检是裸 node 跑的）。 */
export const EXT_LOADERS = [
  () => import('./visemeExt/ext00.js'),
  () => import('./visemeExt/ext01.js'),
  () => import('./visemeExt/ext02.js'),
  () => import('./visemeExt/ext03.js'),
  () => import('./visemeExt/ext04.js'),
  () => import('./visemeExt/ext05.js'),
  () => import('./visemeExt/ext06.js'),
  () => import('./visemeExt/ext07.js'),
  () => import('./visemeExt/ext08.js'),
  () => import('./visemeExt/ext09.js'),
  () => import('./visemeExt/ext10.js'),
  () => import('./visemeExt/ext11.js'),
  () => import('./visemeExt/ext12.js'),
  () => import('./visemeExt/ext13.js'),
  () => import('./visemeExt/ext14.js'),
  () => import('./visemeExt/ext15.js'),
  () => import('./visemeExt/ext16.js'),
  () => import('./visemeExt/ext17.js'),
  () => import('./visemeExt/ext18.js'),
];
