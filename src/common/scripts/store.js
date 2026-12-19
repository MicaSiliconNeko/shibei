/**
 * 状态存储层：SoA TypedArray（12 字节/词）+ base64 分块落盘。
 *
 * 词序空间：
 *   [0, TOTAL)                 词库里的固定词（36 个单元连续排列）
 *   [TOTAL, TOTAL + mineMax)   用户自加词（「我的词表」），按添加顺序
 * 自加词和词库词共用同一套状态表与调度代码，不需要第二套分支。
 *
 * 布局（小端，每词 12 字节）：
 *   0 state u8 | 1 strikes u8 | 2 good u8 | 3 pin_left u8 | 4 rv u8
 *   5..8 due u32（小时序号，3 小时回访才排得开）
 *   9..10 last_seq u16 | 11 保留
 */
import storage from '@system.storage';
import { TOTAL, UNITS } from '../dict/index.js';
import { ST, P, newRec, hourOf, dayOf, effNow, canStart, paceHint } from './brain.js';

const MINE_MAX = P.mineMax;
const N = TOTAL + MINE_MAX;
const STRIDE = 12;

const KEY_STATE = 'beici_s2';
const KEY_MINE = 'beici_w1';
const KEY_META = 'beici_m1';
const CHUNK = 6000;
const MAX_CHUNK = 10;
const SAVE_DELAY = 1500;

/** 每个单元在全局词序里的起始下标 */
export const UOFF = [];
(function () {
  let s = 0;
  for (let i = 0; i < UNITS.length; i++) {
    UOFF.push(s);
    s += UNITS[i].count;
  }
})();

const st = new Uint8Array(N);
const sk = new Uint8Array(N);
const gd = new Uint8Array(N);
const pl = new Uint8Array(N);
const rv = new Uint8Array(N);
const due = new Uint32Array(N);
const ls = new Uint16Array(N);
const pc = new Uint8Array(N);   // 练习模式计数

/** 我的词表：[{w, zh}]，下标 k 对应全局词序 TOTAL + k */
let mine = [];

const meta = {
  seq: 0,
  wm: 0,
  ends: [],
  knobs: { dailyNew: P.dailyNew, budget: P.budget, pinK: P.pinK },
  newDay: 0,
  newUsed: 0,
  newLog: [],      // 新词学会的时间戳（给 12 小时提示用）
  unit: 'u00'
};

let ready = false;
let dirty = false;
let dirtyMine = false;
let inFlight = false;
let timer = null;
let cbs = [];

/* ---------------- base64 ---------------- */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function b64enc(u8) {
  let out = '';
  let i = 0;
  for (; i + 2 < u8.length; i += 3) {
    const n = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63) + B64.charAt((n >> 6) & 63) + B64.charAt(n & 63);
  }
  const rest = u8.length - i;
  if (rest === 1) {
    const n = u8[i] << 16;
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63) + '==';
  } else if (rest === 2) {
    const n = (u8[i] << 16) | (u8[i + 1] << 8);
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63) + B64.charAt((n >> 6) & 63) + '=';
  }
  return out;
}

function b64dec(s) {
  const out = new Uint8Array((s.length * 3) >> 2);
  let o = 0;
  let buf = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === '=') { break; }
    const v = B64.indexOf(c);
    if (v < 0) { continue; }
    buf = (buf << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buf >> bits) & 255;
    }
  }
  return out.subarray(0, o);
}

function pack() {
  const u8 = new Uint8Array(N * STRIDE);
  for (let i = 0; i < N; i++) {
    const o = i * STRIDE;
    u8[o] = st[i];
    u8[o + 1] = sk[i];
    u8[o + 2] = gd[i];
    u8[o + 3] = pl[i];
    u8[o + 4] = rv[i];
    const d = due[i];
    u8[o + 5] = d & 255;
    u8[o + 6] = (d >> 8) & 255;
    u8[o + 7] = (d >> 16) & 255;
    u8[o + 8] = (d >> 24) & 255;
    u8[o + 9] = ls[i] & 255;
    u8[o + 10] = (ls[i] >> 8) & 255;
    u8[o + 11] = pc[i];
  }
  return u8;
}

function unpack(u8) {
  if (!u8 || u8.length < N * STRIDE) { return false; }
  for (let i = 0; i < N; i++) {
    const o = i * STRIDE;
    st[i] = u8[o];
    sk[i] = u8[o + 1];
    gd[i] = u8[o + 2];
    pl[i] = u8[o + 3];
    rv[i] = u8[o + 4];
    due[i] = (u8[o + 5] | (u8[o + 6] << 8) | (u8[o + 7] << 16) | (u8[o + 8] << 24)) >>> 0;
    ls[i] = u8[o + 9] | (u8[o + 10] << 8);
    pc[i] = u8[o + 11];
  }
  return true;
}

/* ---------------- 分块读写 ---------------- */

function readChunks(prefix, max, cb) {
  let parts = '';
  let k = 0;
  const step = () => {
    if (k >= max) { cb(parts); return; }
    storage.get({
      key: prefix + k,
      success: (v) => {
        if (typeof v === 'string' && v.length) {
          parts += v;
          k += 1;
          step();
        } else {
          cb(parts);
        }
      },
      fail: () => { cb(parts); }
    });
  };
  step();
}

function writeChunks(prefix, body, cb) {
  const total = Math.ceil(body.length / CHUNK) || 1;
  let k = 0;
  const step = () => {
    if (k >= total) { cb(true); return; }
    storage.set({
      key: prefix + k,
      value: body.substr(k * CHUNK, CHUNK),
      success: () => { k += 1; step(); },
      fail: () => { cb(false); }
    });
  };
  step();
}

/* ---------------- 初始化 ---------------- */

export function init(cb) {
  if (ready) { cb(true); return; }
  cbs.push(cb);
  if (cbs.length > 1) { return; }
  let gotState = false;
  let gotMeta = false;
  let gotMine = false;
  const done = () => {
    if (!gotState || !gotMeta || !gotMine) { return; }
    if (ready) { return; }
    ready = true;
    const list = cbs;
    cbs = [];
    for (let i = 0; i < list.length; i++) {
      try { list[i](true); } catch (e) { console.error('背词：store init 回调异常 ' + e); }
    }
  };
  try {
    readChunks(KEY_STATE, MAX_CHUNK, (body) => {
      try { if (body) { unpack(b64dec(body)); } } catch (e) { console.error('背词：状态解码失败 ' + e); }
      gotState = true;
      done();
    });
    readChunks(KEY_MINE, 4, (body) => {
      try {
        if (body) {
          const arr = JSON.parse(body);
          if (arr && arr.length) { mine = arr; }
        }
      } catch (e) { console.error('背词：我的词表解析失败 ' + e); }
      gotMine = true;
      done();
    });
    storage.get({
      key: KEY_META,
      success: (v) => {
        try {
          if (v) {
            const m = typeof v === 'string' ? JSON.parse(v) : v;
            if (m) {
              meta.seq = m.seq || 0;
              meta.wm = m.wm || 0;
              meta.ends = m.ends || [];
              meta.newDay = m.newDay || 0;
              meta.newUsed = m.newUsed || 0;
              meta.newLog = m.newLog || [];
              meta.unit = m.unit || 'u00';
              if (m.knobs) { meta.knobs = m.knobs; }
            }
          }
        } catch (e) { console.error('背词：meta 解析失败 ' + e); }
        gotMeta = true;
        done();
      },
      fail: () => { gotMeta = true; done(); }
    });
  } catch (e) {
    console.error('背词：storage 不可用 ' + e);
    ready = true;
    const list = cbs;
    cbs = [];
    for (let i = 0; i < list.length; i++) { try { list[i](false); } catch (e2) {} }
  }
}

/** 强制重读（页面级模块实例各持一份内存表，主页 onShow 必须重读） */
export function reload(cb) {
  const go = () => {
    ready = false;
    cbs = [];
    st.fill(0); sk.fill(0); gd.fill(0); pl.fill(0); rv.fill(0); due.fill(0); ls.fill(0); pc.fill(0);
    init(cb);
  };
  if (dirty) { flush(() => { go(); }); } else { go(); }
}

/* ---------------- 记录读写 ---------------- */

export function get(i) {
  const r = newRec();
  if (i < 0 || i >= N) { return r; }
  r.state = st[i]; r.strikes = sk[i]; r.good = gd[i]; r.pin_left = pl[i];
  r.rv = rv[i]; r.due = due[i]; r.last_seq = ls[i]; r.pc = pc[i];
  return r;
}

export function put(i, r) {
  if (i < 0 || i >= N) { return; }
  st[i] = r.state; sk[i] = r.strikes; gd[i] = r.good; pl[i] = r.pin_left;
  rv[i] = r.rv || 0; due[i] = r.due; ls[i] = r.last_seq; pc[i] = r.pc || 0;
  touch();
}

export function stateOf(i) { return st[i]; }

/** 全局词序下标 -> 单元下标（i >= TOTAL 时返回 -1，表示是我的词表） */
export function unitIndexOf(i) {
  if (i >= TOTAL || i < 0) { return -1; }
  let lo = 0, hi = UOFF.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (UOFF[mid] <= i) { lo = mid; } else { hi = mid - 1; }
  }
  return lo;
}
export function size() { return N; }
export function seq() { return meta.seq; }
export function mineBase() { return TOTAL; }

export function newUsed(today) {
  if (meta.newDay !== today) { meta.newDay = today; meta.newUsed = 0; }
  return meta.newUsed;
}

export function addNew(n, today, now) {
  if (meta.newDay !== today) { meta.newDay = today; meta.newUsed = 0; }
  meta.newUsed += n;
  if (now) {
    for (let i = 0; i < n; i++) { meta.newLog.push(now); }
    // 只留 24 小时内的，避免数组无限长
    while (meta.newLog.length && now - meta.newLog[0] > 24 * 3600000) { meta.newLog.shift(); }
  }
  touch();
}

/** 节奏提示（不拦人）：1 小时内 10 场 / 12 小时内 20 个新词 */
export function paceTips(now) {
  try { return paceHint(meta.ends, meta.newLog, now); } catch (e) { return []; }
}

/* ---------------- 我的词表 ---------------- */

export function mineAll() { return mine; }
export function mineCount() { return mine.length; }

/** 加词：重复或已满返回 false */
export function mineAdd(w, zh) {
  const word = String(w || '').trim();
  if (!word) { return false; }
  if (mine.length >= MINE_MAX) { return false; }
  for (let i = 0; i < mine.length; i++) {
    if (mine[i].w.toLowerCase() === word.toLowerCase()) { return false; }
  }
  let z = String(zh || '');
  // 多词的词条视为短语，在前标（短）；词典释义前面可能已带词性
  if (word.indexOf(' ') >= 0 && z.indexOf('（短）') !== 0) { z = '（短）' + z; }
  mine.push({ w: word, zh: z });
  dirtyMine = true;
  touch();
  return true;
}

/** 删词：后面的状态整体前移一位，保持「下标 = TOTAL + k」这个不变量 */
export function mineDel(k) {
  if (k < 0 || k >= mine.length) { return false; }
  mine.splice(k, 1);
  const from = TOTAL + k;
  const last = TOTAL + mine.length;
  for (let i = from; i < N; i++) {
    const src = i + 1;
    if (i < last) {
      st[i] = st[src]; sk[i] = sk[src]; gd[i] = gd[src]; pl[i] = pl[src];
      rv[i] = rv[src]; due[i] = due[src]; ls[i] = ls[src]; pc[i] = pc[src];
    } else {
      st[i] = 0; sk[i] = 0; gd[i] = 0; pl[i] = 0; rv[i] = 0; due[i] = 0; ls[i] = 0; pc[i] = 0;
    }
  }
  dirtyMine = true;
  touch();
  return true;
}

/* ---------------- 统计 / 节奏 ---------------- */

/** 待清：置顶 + 已到期复习（deep 单列）。from/to 可限定词序范围 */
export function stats(now, from, to) {
  const nowHour = hourOf(now);
  const lo = (from === undefined || from === null) ? 0 : from;
  const hi = (to === undefined || to === null) ? N : to;
  let dueN = 0, pinned = 0, deep = 0, dropped = 0, learned = 0, grad = 0;
  for (let i = lo; i < hi && i < N; i++) {
    const s = st[i];
    if (s === ST.NEW) { continue; }
    learned++;
    if (s === ST.PINNED) { pinned++; dueN++; }
    else if (s === ST.DEEP) { deep++; dueN++; }
    else if (s === ST.DROP) { dropped++; }
    else if (s === ST.GRAD) { grad++; }
    else if (s === ST.REVIEW && due[i] <= nowHour) { dueN++; }
  }
  return { due: dueN, pinned: pinned, deep: deep, dropped: dropped, learned: learned, grad: grad };
}

export function markEnd(submits, now) {
  meta.ends.push(now);
  if (meta.ends.length > 40) { meta.ends.splice(0, meta.ends.length - 40); }
  meta.lastSubmit = submits || 0;
  touch();
}

export function gate(now) {
  return canStart(meta.ends, now);
}

/** 今天已做几场（主页/场次页显示用） */
export function todayCount(now) {
  const today = dayOf(now);
  let n = 0;
  for (let i = meta.ends.length - 1; i >= 0; i--) {
    if (dayOf(meta.ends[i]) === today) { n++; } else { break; }
  }
  return n;
}

/* ---------------- 旋钮 / 单元 ---------------- */

export function knob(name) {
  const k = meta.knobs || {};
  if (k[name] !== undefined && k[name] !== null) { return k[name]; }
  return P[name];
}

const KNOB_RANGE = {
  maxWords: [P.maxWordsMin, P.maxWordsMax],
  gradGood: [P.gradGoodMin, P.gradGoodMax],
  budget: [6, 30],
  dailyNew: [2, 40],
  pinK: [1, 6]
};

export function setKnob(name, v) {
  if (!meta.knobs) { meta.knobs = {}; }
  const r = KNOB_RANGE[name];
  if (r) {
    if (v < r[0]) { v = r[0]; }
    if (v > r[1]) { v = r[1]; }
  }
  meta.knobs[name] = v;
  touch();
}

export function knobRange(name) { return KNOB_RANGE[name] || [0, 99]; }

export function unitId() { return meta.unit || 'u00'; }

export function setUnit(id) {
  meta.unit = id;
  touch();
}

/** 手动把某个毕业词提前拉回来（下一次开场就会抽到它） */
export function revisitNow(i, nowHour) {
  const r = get(i);
  r.state = ST.GRAD;
  r.due = nowHour;
  put(i, r);
}

/** 毕业词列表（当前单元 + 我的词表）用：返回 [{i, rv, due, state}] 里的 i 由调用方给 */
export function gradOf(i) {
  return st[i] === ST.GRAD;
}

/** 捞回已放弃的词：strikes 回到 10（回深挖），不清零 */
export function restore(i, nowHour) {
  const r = get(i);
  r.state = ST.DEEP;
  r.strikes = P.strikeDeep;
  r.good = 0;
  r.pin_left = 0;
  r.rv = 0;
  r.due = nowHour;
  put(i, r);
}

/* ---------------- 时钟 ---------------- */

export function clock() {
  const raw = new Date().getTime();
  const e = effNow(raw, meta.wm);
  if (e.wm !== meta.wm) { meta.wm = e.wm; touch(); }
  if (e.reset) { console.error('背词：检测到时钟回拨，水位已重置'); }
  return { now: e.now, today: dayOf(e.now), hour: hourOf(e.now) };
}

/* ---------------- 落盘 ---------------- */

export function touch() {
  dirty = true;
  if (timer) { return; }
  timer = setTimeout(() => {
    timer = null;
    flush();
  }, SAVE_DELAY);
}

export function flush(done) {
  if (timer) { clearTimeout(timer); timer = null; }
  if (inFlight || !dirty) { if (done) { done(); } return; }
  inFlight = true;
  const body = b64enc(pack());
  const metaStr = JSON.stringify(meta);
  const mineStr = dirtyMine ? JSON.stringify(mine) : '';
  dirty = false;
  dirtyMine = false;
  const writeMeta = () => {
    storage.set({
      key: KEY_META,
      value: metaStr,
      success: () => { inFlight = false; if (done) { done(); } },
      fail: () => { inFlight = false; if (done) { done(); } }
    });
  };
  try {
    writeChunks(KEY_STATE, body, (ok) => {
      if (!ok) {
        inFlight = false;
        dirty = true;
        console.error('背词：状态写入失败');
        return;
      }
      if (mineStr) {
        writeChunks(KEY_MINE, mineStr, (ok2) => {
          if (!ok2) { dirtyMine = true; }
          writeMeta();
        });
      } else {
        writeMeta();
      }
    });
  } catch (e) {
    inFlight = false;
    dirty = true;
    console.error('背词：落盘异常 ' + e);
  }
}

export function isReady() { return ready; }
