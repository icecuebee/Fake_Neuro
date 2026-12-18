/**
 * 口型字母表：一字一字节里的那个字节 → 五个口型
 *
 * 生成的表（`visemeTable.js` 与 `visemeExt/*.js`）只存字母，
 * 字母到 VRM 表情名的这一步放在这里，两边共用一份。
 */

export const LETTER_TO_SHAPE = { a: 'aa', o: 'oh', u: 'ou', e: 'ee', i: 'ih' };

/**
 * @param {string} letter 'a'|'o'|'u'|'e'|'i'
 * @returns {string|null} 五个口型之一；'.'（表里没有）或非法字母 → null
 */
export function shapeOfLetter(letter) {
  if (!letter || letter === '.') return null;
  return LETTER_TO_SHAPE[letter] ?? null;
}
