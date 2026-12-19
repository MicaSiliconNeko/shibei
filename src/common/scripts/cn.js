/**
 * 语文课文数据：解析 + 分屏。
 *
 * 数据文件 /common/chinese/chinese.txt（UTF-8，由 tools/chinese/gen_chinese.py 从 docx 生成）：
 *   #册名          一级
 *   @篇名          二级
 *   !背诵第X段      可选
 *   作者/出处       篇名后的第一行正文
 *   其余行          正文段落
 *
 * 注音约定：括号里的拼音用「基字母 + 上标数字」表示声调（jīn -> ji¹n），
 * 因为手环字库没有带声调的元音字形。
 */
import { readUtf8 } from './u8.js';

const URI = '/common/chinese/chinese.txt';

const NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };

/** 「背诵第三段」 -> 3；没有则 0 */
function reciteNo(line) {
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (NUM[c]) {
      const next = line.charAt(i + 1);
      if (c === '十' && NUM[next]) { return 10 + NUM[next]; }
      return NUM[c];
    }
  }
  return 0;
}

export function parse(text) {
  const books = [];
  let book = null;
  let t = null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) { continue; }
    const h = line.charAt(0);
    if (h === '#') {
      book = { name: line.slice(1), texts: [] };
      books.push(book);
      t = null;
      continue;
    }
    if (h === '@') {
      if (!book) { book = { name: '', texts: [] }; books.push(book); }
      t = { title: line.slice(1), author: '', paras: [], recite: 0 };
      book.texts.push(t);
      continue;
    }
    if (!t) { continue; }
    if (h === '!') { t.recite = reciteNo(line); continue; }
    if (!t.author && t.paras.length === 0) { t.author = line; continue; }
    t.paras.push(line);
  }
  return books;
}

/**
 * 把段落切成「屏」：一屏 per 个字，尽量在标点处断开。
 * 返回 [{ t, p }]，p 是段落号（用于跳转背诵段）。
 */
export function makeScreens(paras, per) {
  const out = [];
  for (let p = 0; p < paras.length; p++) {
    const s = paras[p];
    let i = 0;
    while (i < s.length) {
      let end = Math.min(i + per, s.length);
      if (end < s.length) {
        const min = i + Math.floor(per * 0.6);
        for (let k = end; k > min; k--) {
          const c = s.charAt(k - 1);
          if (c === '。' || c === '！' || c === '？' || c === '；' || c === '，' || c === '：') {
            end = k;
            break;
          }
        }
      }
      out.push({ t: s.slice(i, end), p: p });
      i = end;
    }
  }
  return out;
}

export function load(cb) {
  readUtf8(URI, 0, (text) => {
    if (!text) { cb(null); return; }
    try { cb(parse(text)); } catch (e) { console.error('背词：课文解析失败 ' + e); cb(null); }
  });
}
