/**
 * 记忆机制内核：纯计算，不碰 UI、不碰存储，可在 Node 下离线跑模拟。
 *
 * 设计依据：资料库《背诵手环_记忆机制总规划》v1.3
 *   6 状态 / 3 计数器 / 1 提交预算 / 1 套节奏闸
 *
 * 状态：0 new 1 pinned 2 review 3 deep 4 graduated 5 dropped
 * 场内结果：1 clean 2 messy（抄写后对）3 fail（提示后仍错）
 *
 * 约定：所有函数都只接收/返回普通对象，字段名与存储层一致：
 *   { state, strikes, good, pin_left, due, last_seq, grad_day, dropped_day }
 *   due / grad_day / dropped_day 都是「天序号」= Math.floor(ms / 86400000)，不是时间戳。
 */

export const ST = { NEW: 0, PINNED: 1, REVIEW: 2, DEEP: 3, GRAD: 4, DROP: 5 };
/** 回访阶梯的档位上限（rv 的最大值） */
export const RV_MAX = 5;
export const RES = { CLEAN: 1, MESSY: 2, FAIL: 3 };

/** 可调参数（设置页三个旋钮对应 budget / dailyNew / pinK） */
export const P = {
  budget: 14,          // 一场提交预算
  maxWords: 6,         // 一场词数软上限
  pinK: 3,             // 置顶（pinned）强制出场的场数
  pinKWithDeep: 2,     // 本场有 deep 时 pinned 降为 2
  deepPerSession: 1,   // deep 每场上限
  newPerSession: 2,    // 新词每场上限
  dailyNew: 8,         // 每日新词上限（跨场累计）
  strikeDeep: 10,      // 软熔断
  strikeDrop: 30,      // 硬熔断
  gradGood: 3,         // 毕业所需 good
  revisitRate: 0.05,   // 每场回访抽样概率
  mineMax: 200,        // 我的词表上限
  // 不再限制防刷：只给提示
  softSessions: 10,    // 1 小时内完成 10 场 -> 提示
  softSessionsWin: 60 * 60000,
  softNew: 20,         // 12 小时内学 20 个新词 -> 提示
  softNewWin: 12 * 3600000,
  maxWordsMin: 2,
  maxWordsMax: 10,
  gradGoodMin: 1,
  gradGoodMax: 6,
  practiceGrad: 15,    // 练习模式：同一个词练超过 15 次可毕业
  // 来源优先级（slot 0 置顶/错词 1 新词 2 复习）
  orders: [
    [0, 1, 0, 2, 1, 2, 0, 2, 1, 2],
    [2, 0, 2, 1, 0, 1, 2, 1, 0, 1],
    [1, 0, 1, 2, 0, 2, 1, 2, 0, 2]
  ],
  // 毕业回访阶梯（小时）：3h / 6h / 24h / 30h / 3d / 15d，逐级拉长
  revisitHours: [3, 6, 24, 30, 72, 360],
  hintAfterCopy: 1     // 抄写后再错才给提示
};

/** 判定规范化：键盘只有 26 字母 + 空格，撇号括号一律抹掉 */
export function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim();
}

/** 毫秒 -> 天序号（只用于「每天」计数） */
export function dayOf(ms) {
  return Math.floor(ms / 86400000);
}

/** 毫秒 -> 小时序号（到期时间用小时，3h 回访才排得开） */
export function hourOf(ms) {
  return Math.floor(ms / 3600000);
}

/** 距离下一个整天还有多少毫秒 */
export function msToNextDay(ms) {
  return 86400000 - (ms % 86400000);
}

export function newRec() {
  return { state: ST.NEW, strikes: 0, good: 0, pin_left: 0, rv: 0, due: 0, last_seq: 0, pc: 0 };
}

/** 复习间隔（小时）：good 0/1 -> 24h，2 -> 72h */
export function intervalHours(good) {
  if (good >= P.gradGood) { return 168; }
  if (good === 2) { return 72; }
  return 24;
}

/** 回访间隔（小时）：按 rv 档位取阶梯值 */
export function revisitHours(rv) {
  const i = Math.max(0, Math.min(RV_MAX, rv || 0));
  return P.revisitHours[i];
}

/** 首字母 + 词长提示，如 "a _ _ _ _ _ (6)" */
export function hintOf(word) {
  const w = String(word || '');
  let s = '';
  for (let i = 0; i < w.length; i++) {
    const c = w.charAt(i);
    if (c === ' ' || c === '-' || c === "'") { s += ' '; continue; }
    s += (i === 0 ? c : '_') + ' ';
  }
  return s + '(' + w.replace(/[^A-Za-z]/g, '').length + ')';
}

/**
 * 场末结算：对一个「本场真正出现过」的词施加一次结果。
 * 顺序照文档 8.1：先改计数器，再 pin_left 递减，再迁移，最后算 due。
 * 时间参数一律用「小时序号」（hourOf），因为回访阶梯最小 3 小时。
 * 返回同一个对象（原地修改）。
 */
export function settleWord(rec, res, nowHour, seq, K, gradGood) {
  const GG = gradGood || P.gradGood;
  // 1. 计数器
  if (res === RES.CLEAN) {
    rec.strikes = Math.max(0, rec.strikes - 1);
    rec.good = Math.min(GG, rec.good + 1);
  } else if (res === RES.MESSY) {
    rec.strikes = Math.min(P.strikeDrop, rec.strikes + 1); // messy 不计 good
  } else {
    rec.strikes = Math.min(P.strikeDrop, rec.strikes + 2);
  }
  // 2. pin_left 只对本场出现过的词递减
  rec.pin_left = Math.max(0, rec.pin_left - 1);
  rec.last_seq = seq;

  // 3. 熔断优先级最高
  if (rec.strikes >= P.strikeDrop) {
    rec.state = ST.DROP;
    rec.due = 0;
    rec.pin_left = 0;
    rec.rv = 0;
    return rec;
  }
  if (rec.strikes >= P.strikeDeep) {
    rec.state = ST.DEEP;
    rec.pin_left = 0;
    rec.rv = 0;
    rec.due = nowHour;              // deep 每场必出
    return rec;
  }
  // 4. 错了就置顶（本场刚错，pin_left 重置为 K）
  if (res !== RES.CLEAN) {
    rec.state = ST.PINNED;
    rec.pin_left = K;
    rec.due = nowHour;
    return rec;
  }
  // 5. 新词第一次检测答对直接毕业（用户要求）
  if (rec.state === ST.NEW) {
    rec.state = ST.GRAD;
    rec.strikes = 0;
    rec.pin_left = 0;
    rec.rv = 0;
    rec.due = nowHour + revisitHours(0);
    return rec;
  }
  // 6. 答对：先看毕业，再看清债
  if (rec.good >= GG) {
    rec.state = ST.GRAD;
    rec.pin_left = 0;
    rec.rv = 0;                     // 刚毕业，回访从 3 小时起
    rec.due = nowHour + revisitHours(0);
    return rec;
  }
  if (rec.state === ST.DEEP) {
    rec.state = rec.strikes > 0 ? ST.PINNED : ST.REVIEW;
    rec.pin_left = rec.strikes > 0 ? K : 0;
    rec.due = rec.strikes > 0 ? nowHour : nowHour + intervalHours(rec.good);
    return rec;
  }
  if (rec.state === ST.PINNED) {
    if (rec.strikes === 0 || rec.pin_left === 0) {
      rec.state = ST.REVIEW;
      rec.pin_left = 0;
      rec.due = nowHour + intervalHours(rec.good);
    } else {
      rec.due = nowHour;
    }
    return rec;
  }
  // new / review 答对
  rec.state = ST.REVIEW;
  rec.pin_left = 0;
  rec.due = nowHour + intervalHours(rec.good);
  return rec;
}

/**
 * 回访结果处理：答对 -> 走上下一级阶梯（3h→6h→24h→30h→3d→15d，到顶保持）；
 * 答错 -> 退回一档重走（strikes=1、good-1、阶梯归零）。
 */
export function settleRevisit(rec, res, nowHour, seq, K) {
  rec.last_seq = seq;
  if (res === RES.CLEAN) {
    const next = Math.min(RV_MAX, (rec.rv || 0) + 1);
    rec.rv = next;
    rec.state = ST.GRAD;
    rec.due = nowHour + revisitHours(next);
    return rec;
  }
  rec.state = ST.PINNED;
  rec.strikes = 1;
  rec.good = Math.max(0, rec.good - 1);
  rec.pin_left = K;
  rec.rv = 0;
  rec.due = nowHour;
  return rec;
}

/**
 * 选词装填（第 7 章）。
 * cand: [{ i, state, strikes, good, pin_left, due, last_seq, w, zh }]  —— 只是候选池，不落库
 * ctx:  { nowHour, seq, dailyNewUsed }
 * 返回：按出场顺序排好的候选数组
 */
export function pick(cand, ctx) {
  const nowHour = ctx.nowHour;
  const seq = ctx.seq;
  const K = ctx.pinK || P.pinK;
  const pinKDeep = ctx.pinK ? Math.max(1, K - 1) : P.pinKWithDeep;
  const newCap = ctx.newPerSession || P.newPerSession;
  const dailyNew = ctx.dailyNew || P.dailyNew;
  const maxWords = ctx.maxWords || P.maxWords;
  const slots = P.orders[ctx.order || 0] || P.orders[0];
  const deeps = [];
  const pins = [];
  const reviews = [];
  const news = [];
  const revisits = [];
  for (let k = 0; k < cand.length; k++) {
    const c = cand[k];
    if (c.state === ST.DROP) { continue; }
    if (c.state === ST.GRAD) {
      // 毕业词到期才回来做一次回访，每场最多 1 个
      if (c.due <= nowHour) { revisits.push(c); }
      continue;
    }
    if (c.state === ST.DEEP) { deeps.push(c); continue; }
    if (c.state === ST.PINNED) { pins.push(c); continue; }
    if (c.state === ST.REVIEW) {
      if (c.due <= nowHour) { reviews.push(c); }
      continue;
    }
    news.push(c); // NEW
  }

  // deep：欠债最多的先出，每场 1 个
  deeps.sort(function (a, b) { return b.strikes - a.strikes; });
  const pickedDeep = deeps.slice(0, P.deepPerSession);

  // pinned：防饿死优先（连续 2 场没出现），再按欠债，再按到期早
  function staleF(c) { return (seq - c.last_seq) >= 2 ? 0 : 1; }
  pins.sort(function (a, b) {
    const sa = staleF(a), sb = staleF(b);
    if (sa !== sb) { return sa - sb; }
    if (b.strikes !== a.strikes) { return b.strikes - a.strikes; }
    return a.due - b.due;
  });
  const pinQuota = pickedDeep.length ? pinKDeep : K;
  const pickedPin = pins.slice(0, pinQuota);

  // review：到期早的先出
  reviews.sort(function (a, b) { return a.due - b.due; });

  // new：单元内顺序（cand 已按单元顺序），受单场与每日上限约束
  const newQuota = Math.max(0, Math.min(newCap, dailyNew - (ctx.dailyNewUsed || 0)));
  const pickedNew = news.slice(0, newQuota);

  // 交错排布：deep 先出，其余按「置顶 > 新词 > 置顶 > 复习」的槽位轮换，
  // 既保证 pinned 配额不被新词挤掉，又不出现连续 3 个同状态。
  const out = [];
  let pi = 0, ni = 0, ri = 0, di = 0;
  // 回访词先出（它已经毕业很久了，别再往后排）
  if (revisits.length) { out.push(revisits[0]); }
  while (di < pickedDeep.length && out.length < maxWords) { out.push(pickedDeep[di++]); }
  for (let k = 0; k < slots.length && out.length < maxWords; k++) {
    const want = slots[k];
    let pushed = false;
    for (let t = 0; t < 3 && !pushed; t++) {
      const kind = (want + t) % 3;   // 0 pinned 1 new 2 review
      if (kind === 0 && pi < pickedPin.length) { out.push(pickedPin[pi++]); pushed = true; }
      else if (kind === 1 && ni < pickedNew.length) { out.push(pickedNew[ni++]); pushed = true; }
      else if (kind === 2 && ri < reviews.length) { out.push(reviews[ri++]); pushed = true; }
    }
    if (!pushed) { break; }
  }
  // 预算兜底：按预估提交成本累计，装不下的跳过（不是直接截断，避免贵的新词把便宜复习挤没）
  const budget = ctx.budget || P.budget;
  let cost = 0;
  const final = [];
  for (let k = 0; k < out.length; k++) {
    const w = out[k];
    const c = w.state === ST.NEW ? 3 : (w.state === ST.DEEP ? 3 : 2);
    if (cost + c > budget) { continue; }
    cost += c;
    final.push(w);
  }
  return final;
}

/** 冷却时长：15 分钟 + 提交数 × 1.5 分钟 */
export function cooldownMs(submits) {
  return P.cooldownBase + Math.max(0, submits || 0) * P.cooldownPerSubmit;
}

/**
 * 节奏不再拦人（用户要求去掉防刷），只做提示：
 *   1 小时内做完 10 场 / 12 小时内学了 20 个新词 -> 提醒确认已掌握再继续
 */
export function paceHint(ends, newLog, now) {
  const tips = [];
  if (ends && ends.length) {
    let n = 0;
    for (let i = ends.length - 1; i >= 0; i--) {
      if (now - ends[i] <= P.softSessionsWin) { n++; } else { break; }
    }
    if (n >= P.softSessions) {
      tips.push('1 小时内已练 ' + n + ' 场，确认已掌握再继续');
    }
  }
  if (newLog && newLog.length) {
    let m = 0;
    for (let i = newLog.length - 1; i >= 0; i--) {
      if (now - newLog[i] <= P.softNewWin) { m++; } else { break; }
    }
    if (m >= P.softNew) {
      tips.push('12 小时内已学 ' + m + ' 个新词，建议先巩固');
    }
  }
  return tips;
}

/** 兼容旧调用：节奏闸不再拦截，永远放行 */
export function canStart(ends, now) {
  return { ok: true, waitMs: 0, reason: '' };
}

/** 练习模式结算：累计练习次数，超过 15 次直接毕业；其余按正常规则走 */
export function settlePractice(rec, res, nowHour, seq, K, gradGood) {
  rec.pc = Math.min(255, (rec.pc || 0) + 1);
  if (rec.pc > P.practiceGrad) {
    rec.state = ST.GRAD;
    rec.strikes = 0;
    rec.good = gradGood || P.gradGood;
    rec.pin_left = 0;
    rec.rv = 0;
    rec.due = nowHour + revisitHours(0);
    rec.last_seq = seq;
    return rec;
  }
  return settleWord(rec, res, nowHour, seq, K, gradGood);
}

/** 水位保护：设备重启时间退回 2000 年时不让 due / 冷却错乱 */
export function effNow(now, watermark) {
  if (now < watermark - 365 * 86400000) {
    return { now: now, wm: now, reset: true };   // 水位失真，重置但不处罚
  }
  const eff = now > watermark ? now : watermark;
  return { now: eff, wm: eff, reset: false };
}
