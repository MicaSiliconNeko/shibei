/**
 * 词库读取层（只依赖 @system.file，绝不 import 词库进 JS 模块）。
 *
 * 数据形态：/common/dict/words.txt 是全库拼接的 UTF-16LE 文本，
 * 每行「单词 \t 释义 \n」，按单元连续排列；单元清单与字节偏移在 dict/index.js。
 *
 * 为什么不在 JS 里内联：
 *   一言项目的教训——7000 条数据内联进页面模块，冷启动求值阶段就 OOM。
 *   这里按单元只读 2~4KB，读出来立刻解析成数组，用完即可丢弃。
 */
import file from '@system.file';
import { UNITS } from '../dict/index.js';

const URI = '/common/dict/words.txt';
const DEFAULT_UNIT = 'u00';

let cache = null;          // 只缓存当前单元，切单元时置空
let cacheId = '';

/** UTF-16LE 字节 -> 字符串 */
function decode(buf) {
  let s = '';
  for (let i = 0; i + 1 < buf.length; i += 2) {
    s += String.fromCharCode(buf[i] | (buf[i + 1] << 8));
  }
  return s;
}

/** 一行 -> { w: 单词, zh: 释义 } */
function parseText(s) {
  const out = [];
  const rows = s.split('\n');
  for (let i = 0; i < rows.length; i++) {
    const line = rows[i];
    if (!line) {
      continue;
    }
    const t = line.indexOf('\t');
    if (t <= 0) {
      continue;
    }
    out.push({ w: line.slice(0, t), zh: line.slice(t + 1) });
  }
  return out;
}

/**
 * 读一个单元的词。
 * cb(words, info)：words 为 [{w, zh}]，info 为该单元的清单项；失败时 words 为 null。
 */
export function loadUnit(unitId, cb) {
  const id = unitId || DEFAULT_UNIT;
  if (cache && cacheId === id) {
    cb(cache.words, cache.info);
    return;
  }
  let info = null;
  for (let i = 0; i < UNITS.length; i++) {
    if (UNITS[i].id === id) {
      info = UNITS[i];
      break;
    }
  }
  if (!info) {
    console.error('背词：未知单元 ' + id);
    cb(null, null);
    return;
  }
  try {
    file.readArrayBuffer({
      uri: URI,
      position: info.off,
      length: info.len,
      success: (data) => {
        try {
          const words = parseText(decode(data.buffer));
          if (!words.length) {
            cb(null, info);
            return;
          }
          cache = { words: words, info: info };
          cacheId = id;
          cb(words, info);
        } catch (e) {
          console.error('背词：解析失败 ' + e);
          cb(null, info);
        }
      },
      fail: (data, code) => {
        console.error('背词：读词库失败 code=' + code);
        cb(null, info);
      }
    });
  } catch (e) {
    console.error('背词：读取异常 ' + e);
    cb(null, info);
  }
}

/**
 * 按单元下标读一次词（不进缓存，供跨单元调度临时取词用）。
 * 跨单元调度的候选只从状态表里算，真正要显示的少数几个词才读文件。
 */
export function readUnitAt(unitIdx, cb) {
  const info = UNITS[unitIdx];
  if (!info) { cb(null, null); return; }
  try {
    file.readArrayBuffer({
      uri: URI,
      position: info.off,
      length: info.len,
      success: (data) => {
        try { cb(parseText(decode(data.buffer)), info); }
        catch (e) { console.error('背词：解析失败 ' + e); cb(null, info); }
      },
      fail: (d, code) => { console.error('背词：读词失败 code=' + code); cb(null, info); }
    });
  } catch (e) {
    console.error('背词：读取异常 ' + e);
    cb(null, info);
  }
}

/** 释放缓存（页面销毁时调用，别让整单元的词挂在模块级） */
export function release() {
  cache = null;
  cacheId = '';
}

export const DEFAULT_UNIT_ID = DEFAULT_UNIT;
