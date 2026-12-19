/**
 * 物理公式数据：解析 physics.txt（由 tools/physics/gen_physics.py 生成）。
 *
 * 格式：
 *   #序号|模块名
 *   @分节名
 *   $公式名
 *   =公式文本（备用；实际页面显示的是渲染图）
 *   &宽|高    （渲染图尺寸，/common/physics/img/p{id}.png）
 *   ~符号|含义|单位
 *   !说明
 */
import { readUtf8 } from './u8.js';

const URI = '/common/physics/physics.txt';
const IMG_DIR = '/common/physics/img/';

export function parse(text) {
  const mods = [];
  let mod = null;
  let cur = null;
  let seq = 0;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) { continue; }
    const h = line.charAt(0);
    if (h === '#') {
      const rest = line.slice(1);
      const k = rest.indexOf('|');
      mod = {
        no: k >= 0 ? rest.slice(0, k) : '',
        name: k >= 0 ? rest.slice(k + 1) : rest,
        formulas: []
      };
      mods.push(mod);
      cur = null;
      continue;
    }
    if (!mod) { continue; }
    if (h === '@') { mod.sec = line.slice(1); continue; }
    if (h === '$') {
      cur = {
        id: seq++,
        mi: mods.length - 1,
        name: line.slice(1),
        sec: mod.sec || '',
        f: '',
        w: 0,
        h: 0,
        src: IMG_DIR + 'p' + (seq - 1) + '.png',
        syms: [],
        note: ''
      };
      mod.formulas.push(cur);
      continue;
    }
    if (!cur) { continue; }
    if (h === '=') {
      cur.f = line.slice(1);
    } else if (h === '&') {
      const p = line.slice(1).split('|');
      cur.w = parseInt(p[0], 10) || 0;
      cur.h = parseInt(p[1], 10) || 0;
    } else if (h === '~') {
      const p = line.slice(1).split('|');
      cur.syms.push({ s: p[0] || '', m: p[1] || '', u: p[2] || '' });
    } else if (h === '!') {
      cur.note = line.slice(1);
    }
  }
  return mods;
}

/** 在全部模块里按 id 找一条公式（id 用 Number 比较，路由参数可能是字符串） */
export function findById(mods, id) {
  const n = Number(id);
  for (let m = 0; m < mods.length; m++) {
    const list = mods[m].formulas;
    for (let k = 0; k < list.length; k++) {
      if (list[k].id === n) { return { f: list[k], mi: m }; }
    }
  }
  return null;
}

export function load(cb) {
  readUtf8(URI, 0, (text) => {
    if (!text) { cb(null); return; }
    try { cb(parse(text)); } catch (e) {
      console.error('背词：物理数据解析失败 ' + e);
      cb(null);
    }
  });
}
