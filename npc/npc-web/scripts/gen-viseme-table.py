#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
汉字 → 口型：死表的生成器（离线跑，产物提交进仓库）

为什么要"离线 + 生成"而不是运行时算：

  · 运行时在浏览器，pypinyin 是 Python 包，用不了；换 JS 拼音库要多背一个
    几百 KB 的词典，而这里只需要「每个字一个五元音之一」。
  · 需要的字是**闭集**，一人一字节的字符串就装得下。
  · 生成的表是死的，所以行为可复现：同一个字永远同一个口型，不需要种子。

两档产物：

  src/compile/visemeTable.js   BMP：基本区 20992 + 扩展 A 6592，**随包加载**
  src/compile/visemeExt/       B–I + G/H：74672 个码位切成 19 片，**按需懒加载**
    ext00.js … ext14.js        每片 4096 字，一片 4 KB
  src/compile/visemeExtIndex.js  片号 → import() 的清单 + 常量

为什么 B–I/G/H 要拆：它们在星形平面（U+20000 以上），跨度 74672 个码位，
但只有 20% 有韵母（B 区 34%、I 区 0%、G/H 更低）；整包塞进去会让首屏白白背
75 KB，而这些字绝大多数会话里一个都不会出现。拆片之后：句子用到哪片才拉哪片。

用法：

    python -m pip install pypinyin        # 只需一次
    python scripts/gen-viseme-table.py    # 重写上述全部产物

关键设计：**韵母 → 口型这张映射表不在本文件里**，而是反过来从
`src/compile/pinyin.js` 的 `FINAL_TO_SHAPE` 读。这样只有一份事实来源；
pypinyin 万一吐出没登记过的韵母，这里直接报错退出，而不是悄悄归到兜底。
"""

from __future__ import annotations

import re
import sys
from collections import Counter
from pathlib import Path

try:
    from pypinyin import Style, pinyin
    import pypinyin
except ImportError:  # pragma: no cover
    sys.exit("缺少 pypinyin：python -m pip install pypinyin")

ROOT = Path(__file__).resolve().parent.parent          # 交互侧/npc-web
PINYIN_JS = ROOT / "src" / "compile" / "pinyin.js"
OUT_BMP = ROOT / "src" / "compile" / "visemeTable.js"
OUT_EXT_DIR = ROOT / "src" / "compile" / "visemeExt"
OUT_EXT_INDEX = ROOT / "src" / "compile" / "visemeExtIndex.js"

# BMP 两区：随包加载，一字一字节，行宽 64（正好整除）
BMP_RANGES = [
    ("BASIC", 0x4E00, 0x9FFF),
    ("EXTA", 0x3400, 0x4DBF),
]
BMP_ROW = 64

# 星形平面 B–I + G/H：U+20000–U+323AF 连续跨度（含未分配的洞），切成固定大小的片。
# 跨度的意义：片号 = (码位 - 起点) // 片长，一行算式就够，不用为每个区维护偏移。
#
# 为什么连洞一起算（U+2EE60–U+2FFFF 那 4420 个未分配码位也占两片）：
# 多段跨度就得按"落在哪一段"分支再减偏移，而那种分支写错不会报错，
# 只会把别的字的口型贴到这个名字上。洞里的片永远没人 import —— 代价只是
# 仓库里多两个 4 KB 的文本文件（gzip 后各不到 100 B），换来一条算式。
EXT_BASE = 0x20000
EXT_END = 0x323AF
EXT_CHUNK = 4096
EXT_REPORT = [
    ("B", 0x20000, 0x2A6DF),
    ("C", 0x2A700, 0x2B73F),
    ("D", 0x2B740, 0x2B81F),
    ("E", 0x2B820, 0x2CEAF),
    ("F", 0x2CEB0, 0x2EBEF),
    ("I", 0x2EBF0, 0x2EE5F),
    ("G", 0x30000, 0x3134F),
    ("H", 0x31350, 0x323AF),
]

LETTER = {"aa": "a", "oh": "o", "ou": "u", "ee": "e", "ih": "i"}
SHAPE_OF_LETTER = {"a": "aa", "o": "oh", "u": "ou", "e": "ee", "i": "ih"}
UNKNOWN = "."


def read_mapping() -> dict[str, str]:
    """从 pinyin.js 里抠出 FINAL_TO_SHAPE（只有一份事实来源）。"""
    src = PINYIN_JS.read_text(encoding="utf-8")
    m = re.search(r"export const FINAL_TO_SHAPE = \{(.*?)\n\};", src, re.S)
    if not m:
        sys.exit(f"在 {PINYIN_JS} 里找不到 FINAL_TO_SHAPE 字面量")
    body = re.sub(r"//[^\n]*", "", m.group(1))
    body = re.sub(r"/\*.*?\*/", "", body, flags=re.S)
    pairs = re.findall(r"([A-Za-z]+)\s*:\s*'(\w+)'", body)
    if not pairs:
        sys.exit("FINAL_TO_SHAPE 解析出 0 条，格式变了？")
    bad = [v for _, v in pairs if v not in LETTER]
    if bad:
        sys.exit(f"FINAL_TO_SHAPE 里有非法口型：{sorted(set(bad))}（只允许 {list(LETTER)}）")
    return dict(pairs)


def lookup(code: int, mapping: dict[str, str]) -> tuple[str, str]:
    """→ (字母 or '.', 韵母)；韵母没登记时直接退出。"""
    got = pinyin(chr(code), style=Style.FINALS, heteronym=False, errors=lambda _: [[""]])
    final = got[0][0] if got and got[0] else ""
    if not final:
        return UNKNOWN, ""
    shape = mapping.get(final)
    if shape is None:
        sys.exit(f"韵母 {final!r}（U+{code:04X}）没有映射，先补 pinyin.js 的 FINAL_TO_SHAPE")
    return LETTER[shape], final


# ══════════════════════════════════════════════════════════════
# BMP：一张随包的死表
# ══════════════════════════════════════════════════════════════
def build_bmp(mapping):
    letters, used, unknown, seen = [], Counter(), [], Counter()
    for _name, lo, hi in BMP_RANGES:
        for code in range(lo, hi + 1):
            letter, final = lookup(code, mapping)
            letters.append(letter)
            if letter == UNKNOWN:
                unknown.append(chr(code))
            else:
                used[SHAPE_OF_LETTER[letter]] += 1
                seen[final] += 1
    return "".join(letters), used, unknown, seen


def render_bmp(table: str, used: Counter, unknown: list[str], seen: Counter) -> str:
    basic_lo, basic_hi = BMP_RANGES[0][1], BMP_RANGES[0][2]
    exta_lo, exta_hi = BMP_RANGES[1][1], BMP_RANGES[1][2]
    basic_n = basic_hi - basic_lo + 1
    exta_n = exta_hi - exta_lo + 1
    assert basic_n % BMP_ROW == 0 and exta_n % BMP_ROW == 0, "行宽必须整除两个区"
    total = len(table)
    known = total - len(unknown)

    rows = []
    for i in range(0, basic_n, BMP_ROW):
        rows.append("  '" + table[i:i + BMP_ROW] + "',")
    rows.append("  /* ── 以上 基本区 U+4E00–U+9FFF ───────────────────────── */")
    for i in range(basic_n, basic_n + exta_n, BMP_ROW):
        rows.append("  '" + table[i:i + BMP_ROW] + "',")

    pct = lambda k: f"{used.get(k, 0) / known * 100:5.1f}%"
    dist = " · ".join(f"{k} {pct(k)}" for k in ("aa", "oh", "ou", "ee", "ih"))

    return f'''/**
 * ⚠ 生成文件，不要手改 —— 重跑 `python scripts/gen-viseme-table.py`
 *
 * 数据来源：pypinyin {pypinyin.__version__}，逐字取 Style.FINALS，
 * 再按 pinyin.js 的 FINAL_TO_SHAPE 归到五个口型。
 *
 * 覆盖：基本区 U+4E00–U+9FFF（{basic_n}）+ 扩展 A U+3400–U+4DBF（{exta_n}）= {total} 字。
 * 有依据 {known} 字（{known / total * 100:.1f}%），无韵母 {len(unknown)} 字记为 '.'（走哈希兜底）。
 * 形状分布：{dist}
 * 韵母种类：{len(seen)} 个（pypinyin 实际吐出来的全部）
 *
 * 星形平面的扩展 B–F **不在这里**（懒加载，见 visemeExt/ 与 visemeExtIndex.js）。
 *
 * 一字一字节：a/o/u/e/i = 五个口型，'.' = 表里没有。
 */

import {{ shapeOfLetter }} from './visemeLetters.js';

export const BASIC_BASE = 0x{basic_lo:04x};
export const BASIC_COUNT = {basic_n};
export const EXTA_BASE = 0x{exta_lo:04x};
export const EXTA_COUNT = {exta_n};
export const KNOWN_COUNT = {known};

const LETTERS = [
{chr(10).join(rows)}
].join('');

/**
 * @param {{number}} code 码位（**必须是码点**，不是 UTF-16 单元）
 * @returns {{string|null}} 五个口型之一；不在两个区内 / 表里没有 → null
 */
export function cjkShapeOf(code) {{
  let i = -1;
  if (code >= BASIC_BASE && code < BASIC_BASE + BASIC_COUNT) i = code - BASIC_BASE;
  else if (code >= EXTA_BASE && code < EXTA_BASE + EXTA_COUNT) i = BASIC_COUNT + code - EXTA_BASE;
  if (i < 0) return null;
  return shapeOfLetter(LETTERS[i]);
}}

/** 表本身（自检用：长度、非法字符、分布） */
export const LETTERS_TEXT = LETTERS;
'''


# ══════════════════════════════════════════════════════════════
# 星形平面 B–I + G/H：按片生成，运行时 dynamic import
# ══════════════════════════════════════════════════════════════
def build_ext(mapping):
    span = EXT_END - EXT_BASE + 1
    n_chunks = (span + EXT_CHUNK - 1) // EXT_CHUNK
    letters = []
    per_chunk_known = [0] * n_chunks

    for off in range(span):
        letter, _final = lookup(EXT_BASE + off, mapping)
        letters.append(letter)
        if letter != UNKNOWN:
            per_chunk_known[off // EXT_CHUNK] += 1

    text = "".join(letters)
    chunks = []
    for i in range(n_chunks):
        part = text[i * EXT_CHUNK:(i + 1) * EXT_CHUNK].ljust(EXT_CHUNK, UNKNOWN)
        chunks.append((i, part, per_chunk_known[i]))
    return chunks, span, n_chunks


def render_ext_chunk(i: int, part: str, known: int, total_known: int) -> str:
    lo = EXT_BASE + i * EXT_CHUNK
    hi = lo + EXT_CHUNK - 1
    rows = ["  '" + part[j:j + 64] + "'," for j in range(0, EXT_CHUNK, 64)]
    return f'''/**
 * ⚠ 生成文件，不要手改 —— `python scripts/gen-viseme-table.py`
 *
 * 星形平面第 {i:02d} 片：U+{lo:05X}–U+{hi:05X}（{EXT_CHUNK} 码位，有韵母 {known} 个）
 * 全表共 {total_known} 个有韵母码位，按片懒加载。
 */

const LETTERS = [
{chr(10).join(rows)}
].join('');

export default LETTERS;
'''


def render_ext_index(chunks, span: int, total_known: int) -> str:
    loaders = "\n".join(f"  () => import('./visemeExt/ext{i:02d}.js')," for i, _, _ in chunks)
    per = "\n".join(
        f"//   ext{i:02d}  U+{EXT_BASE + i * EXT_CHUNK:05X}  {known:5d} 个" for i, _, known in chunks
    )
    return f'''/**
 * ⚠ 生成文件，不要手改 —— `python scripts/gen-viseme-table.py`
 *
 * 星形平面（B–I + G/H）的分片清单。跨度 U+{EXT_BASE:05X}–U+{EXT_END:05X}（{span} 码位，含未分配的洞），
 * 切 {len(chunks)} 片、每片 {EXT_CHUNK} 码位；有韵母的共 {total_known} 个（{total_known / span * 100:.1f}%）。
 *
 * 每片单独一个模块，`import()` 才拉；Vite 会把它切成独立的 chunk 文件，
 * 句子用不到那片就一个字节都不下载 —— 这就是拆片的全部理由。
 */

export const EXT_BASE = 0x{EXT_BASE:05x};
export const EXT_END = 0x{EXT_END:05x};
export const EXT_COUNT = {span};
export const EXT_CHUNK = {EXT_CHUNK};
export const EXT_CHUNKS = {len(chunks)};
export const EXT_KNOWN = {total_known};

/* 每片有多少个有韵母的码位（自检用，也是"分片值不值"的账本）
{per}
 */
export const EXT_CHUNK_KNOWN = [{", ".join(str(k) for _, _, k in chunks)}];

/* 片号 → 动态 import。写成静态箭头函数数组，Vite 与裸 node 都认
 * （`import.meta.glob` 只有 Vite 认，而自检是裸 node 跑的）。 */
export const EXT_LOADERS = [
{loaders}
];
'''


def report_ext(mapping) -> None:
    """按扩展区打印覆盖率（分片按跨度切，报告要按区看）。"""
    print("\n扩展区覆盖率")
    tot = ok_all = 0
    for name, lo, hi in EXT_REPORT:
        n = hi - lo + 1
        ok = 0
        for code in range(lo, hi + 1):
            letter, _ = lookup(code, mapping)
            if letter != UNKNOWN:
                ok += 1
        print(f"  {name:2s} U+{lo:05X}–U+{hi:05X}  {n:5d} 码位  有韵母 {ok:5d}（{ok / n * 100:4.1f}%）")
        tot += n
        ok_all += ok
    print(f"  合计 {tot} 码位 · 有韵母 {ok_all}（{ok_all / tot * 100:.1f}%）")


def main() -> None:
    mapping = read_mapping()

    # ── BMP ──
    table, used, unknown, seen = build_bmp(mapping)
    OUT_BMP.write_text(render_bmp(table, used, unknown, seen), encoding="utf-8", newline="\n")
    known = len(table) - len(unknown)
    print(f"映射表 {len(mapping)} 个韵母")
    print(f"BMP  {OUT_BMP.relative_to(ROOT)}：{len(table)} 字 · 有依据 {known}（{known / len(table) * 100:.1f}%）")

    # ── 扩展 B–F ──
    chunks, span, _n = build_ext(mapping)
    OUT_EXT_DIR.mkdir(parents=True, exist_ok=True)
    total_known = sum(k for _, _, k in chunks)
    for i, part, k in chunks:
        (OUT_EXT_DIR / f"ext{i:02d}.js").write_text(
            render_ext_chunk(i, part, k, total_known), encoding="utf-8", newline="\n"
        )
    OUT_EXT_INDEX.write_text(
        render_ext_index(chunks, span, total_known), encoding="utf-8", newline="\n"
    )
    print(f"EXT  {OUT_EXT_DIR.relative_to(ROOT)}/：{len(chunks)} 片 × {EXT_CHUNK} 码位 · "
          f"跨度 {span} · 有韵母 {total_known}（{total_known / span * 100:.1f}%）")

    report_ext(mapping)
    print("\n形状分布（BMP）" + " · ".join(f"{k} {used.get(k, 0)}" for k in ("aa", "oh", "ou", "ee", "ih")))
    print("韵母分布（BMP）" + " · ".join(f"{k}:{v}" for k, v in seen.most_common()))


if __name__ == "__main__":
    main()
