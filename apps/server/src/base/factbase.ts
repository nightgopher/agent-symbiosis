/**
 * 共用底座(mock):所有能力块读同一份事实数据。
 * 教学点:跨块数字一致性的来源就是这里——"对得上同一份数"。
 *
 * 种子随机数保证重启后数据不变,演示可复现。
 * 生产替换为真实数仓/数据库,块代码不用动。
 */

import { DEPTS } from "@agent-symbiosis/shared";

export const DEPT_LIST = [...DEPTS];
export const CATEGORIES = ["空调", "冰箱", "洗衣机", "小家电", "厨电", "环境电器"] as const;

/** 统一口径:跨块引用同一个字符串,保证"差多少"和"为什么"同源 */
export const BASIS = {
  revenue: "营收=含税销售额·目标=月初节奏线(TP 口径)",
  gp: "毛利双口径:TP=公司口径·CP3=剔除渠道返利口径",
} as const;

// ---------- 种子随机 ----------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261210);
const round = (n: number) => Math.round(n);

// ---------- 日期工具 ----------

const fmtDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fmtMonth = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

export function todayStr(): string {
  return fmtDate(new Date());
}

// ---------- 日销售事实 ----------

type DayRow = { date: string; dept: string; category: string; revenue: number; target: number; orders: number };

const DAY_ROWS: DayRow[] = (() => {
  const rows: DayRow[] = [];
  const today = new Date();
  // 部门体量与季节形状:空调入冬走弱、小家电双11爆发、环境电器冬季上扬
  const deptBase: Record<string, number> = { 华东: 1.35, 华南: 1.05, 华北: 0.85, 西南: 0.6, 东北: 0.55 };
  const catShape: Record<string, (dayOfYearDate: Date) => number> = {
    空调: (d) => 0.55 + 0.5 * Math.max(0, Math.sin(((d.getMonth() + 1) / 12) * Math.PI)), // 夏强冬弱
    冰箱: () => 1,
    洗衣机: () => 1,
    小家电: (d) => 1 + (d.getMonth() === 10 && d.getDate() >= 9 && d.getDate() <= 13 ? 0.9 : 0), // 双11 爆发
    厨电: () => 0.8,
    环境电器: (d) => 0.7 + (d.getMonth() === 11 || d.getMonth() === 0 ? 0.7 : 0), // 冬季取暖上扬
  };
  // 促销/异常日:双11 前后、月末冲量、个别缺货低谷(种子固定,可复现)
  const isPromo = (d: Date) =>
    (d.getMonth() === 10 && d.getDate() >= 9 && d.getDate() <= 13) ||
    (d.getMonth() === 11 && d.getDate() >= 5 && d.getDate() <= 12) ||
    (d.getDate() >= 28); // 月末冲量
  const stockouts = new Set([11, 47, 78]); // 第 N 天缺货(相对起点)

  for (let i = 89; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const dayIdx = 89 - i;
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    const promo = isPromo(d) ? 1.55 : 1;
    for (const dept of DEPT_LIST) {
      for (const cat of CATEGORIES) {
        const base = 45_000 * (deptBase[dept] ?? 1) * (catShape[cat]?.(d) ?? 1);
        const wave = 1 + (rand() - 0.5) * 0.4;
        const stockout = stockouts.has(dayIdx) && rand() > 0.75 ? 0.25 : 1;
        const revenue = Math.round(base * wave * (weekend ? 1.28 : 1) * promo * stockout);
        // 目标:月初定盘,略乐观;促销日目标同步抬高
        const target = Math.round(base * (weekend ? 1.3 : 1) * (isPromo(d) ? 1.4 : 1) * (0.96 + rand() * 0.08));
        rows.push({ date: fmtDate(d), dept, category: cat, revenue, target, orders: Math.round(revenue / (750 + rand() * 450)) });
      }
    }
  }
  return rows;
})();

// ---------- 月度汇总 ----------

export type MonthTotal = { month: string; dept: string; revenue: number; target: number; gap: number; achPct: number };

function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function monthTotals(dept?: string): MonthTotal[] {
  const acc = new Map<string, { revenue: number; target: number }>();
  for (const r of DAY_ROWS) {
    if (dept && r.dept !== dept) continue;
    const key = `${monthOf(r.date)}|${r.dept}`;
    const cur = acc.get(key) ?? { revenue: 0, target: 0 };
    cur.revenue += r.revenue;
    cur.target += r.target;
    acc.set(key, cur);
  }
  return [...acc.entries()].map(([key, v]) => {
    const [month, d] = key.split("|");
    return {
      month: month!,
      dept: d!,
      revenue: v.revenue,
      target: v.target,
      gap: v.revenue - v.target,
      achPct: round((v.revenue / v.target) * 1000) / 10,
    };
  });
}

// ---------- PL / GP ----------

const GP_TP: Record<string, number> = { 华东: 0.27, 华南: 0.24, 华北: 0.21, 西南: 0.19, 东北: 0.18 }; // TP 口径毛利率(种子固定)

/** 确定性抖动:同一 (month, dept) 永远同一数——面板和块工具必须读出同一个值 */
function hashJitter(seed: string, mod: number, offset: number): number {
  let h = 7;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) % 9973;
  return (h % mod) + offset;
}

export function plgpRows(month: string, dept?: string) {
  const depts = dept ? [dept] : DEPT_LIST;
  return depts.map((d) => {
    const row = monthTotals(d).find((m) => m.month === month);
    const revenue = row?.revenue ?? 0;
    const gpRateTp = GP_TP[d]! + hashJitter(`${month}|${d}`, 7, -3) * 0.001; // ±0.3% 确定性抖动
    const gpRateCp3 = gpRateTp - 0.025; // CP3 剔除渠道返利,口径更严
    const gp = round(revenue * gpRateTp);
    const cost = round(revenue - gp);
    return {
      month,
      dept: d,
      revenue,
      cost,
      gp,
      gpRateTp: round(gpRateTp * 1000) / 10,
      gpRateCp3: round(gpRateCp3 * 1000) / 10,
      // 教学拆解:价格施策效果与成本偏差(确定性,生产来自量价分解)
      priceEffectWan: round((hashJitter(`price|${month}|${d}`, 50, -10)) * 10) / 10,
      costDeviationWan: round((hashJitter(`cost|${month}|${d}`, 35, -5)) * 10) / 10,
    };
  });
}

// ---------- 宏观 · 外部 ----------

export const MACRO_INDICATORS = [
  { indicator: "制造业 PMI", region: "全国", value: 50.4, yoy: "+0.6", trend: "温和扩张" },
  { indicator: "社会消费品零售增速", region: "全国", value: 4.8, yoy: "+1.2pct", trend: "回暖" },
  { indicator: "铜价(原材料先行)", region: "LME", value: 9840, yoy: "+11%", trend: "成本上行" },
  { indicator: "地产竣工面积增速", region: "全国", value: -9.3, yoy: "-2.1pct", trend: "拖累家电后周期" },
] as const;

// ---------- 日序列 ----------

export function last7Series(dept?: string) {
  const dates = [...new Set(DAY_ROWS.map((r) => r.date))].sort().slice(-7);
  return dates.map((date) => {
    const rows = DAY_ROWS.filter((r) => r.date === date && (!dept || r.dept === dept));
    const revenue = rows.reduce((s, r) => s + r.revenue, 0);
    const target = rows.reduce((s, r) => s + r.target, 0);
    return { date, revenue, target, achPct: round((revenue / target) * 1000) / 10 };
  });
}

export function dayTotals(date: string, dept?: string) {
  const rows = DAY_ROWS.filter((r) => r.date === date && (!dept || r.dept === dept));
  if (rows.length === 0) return null;
  const revenue = rows.reduce((s, r) => s + r.revenue, 0);
  const target = rows.reduce((s, r) => s + r.target, 0);
  const byCategory = CATEGORIES.map((cat) => {
    const cr = rows.filter((r) => r.category === cat);
    return {
      category: cat,
      revenue: cr.reduce((s, r) => s + r.revenue, 0),
      target: cr.reduce((s, r) => s + r.target, 0),
    };
  });
  return { date, dept: dept ?? "全部", revenue, target, byCategory };
}

export function latestDates(): string[] {
  return [...new Set(DAY_ROWS.map((r) => r.date))].sort();
}

// ---------- 对策台账(可变状态,教学:记忆外置) ----------

export type LedgerEntry = {
  id: string;
  dept: string;
  owner: string;
  commitment: string;
  due: string;
  status: "open" | "done";
  createdAt: string;
};

const LEDGER: LedgerEntry[] = [
  { id: "C-001", dept: "华东", owner: "王志远", commitment: "空调品类缺口 380 万,补 2 场渠道团购 + 1 场门店爆破", due: "2026-12-20", status: "open", createdAt: "2026-12-05" },
  { id: "C-002", dept: "华南", owner: "李雯", commitment: "小家电动销转化率低于 3%,上 4 场直播专场拉转化", due: "2026-12-15", status: "open", createdAt: "2026-12-06" },
  { id: "C-003", dept: "华北", owner: "赵铁柱", commitment: "西南区冷柜串货压价,出具跨区冲货处理方案", due: "2026-12-10", status: "done", createdAt: "2026-12-02" },
  { id: "C-004", dept: "西南", owner: "陈斌", commitment: "环境电器新品铺市率不足 40%,12 月中旬前完成 60 家门店铺货", due: "2026-12-18", status: "open", createdAt: "2026-12-08" },
  { id: "C-005", dept: "东北", owner: "孙雪", commitment: "取暖季窗口期备货不足,追单 800 台并协调移仓", due: "2026-12-12", status: "open", createdAt: "2026-12-04" },
  { id: "C-006", dept: "华东", owner: "周凯", commitment: "双11 大促遗留客诉 27 单,全部闭环回访", due: "2026-12-08", status: "done", createdAt: "2026-11-28" },
  { id: "C-007", dept: "华南", owner: "李雯", commitment: "厨电套餐绑定率提升至 25%,出套餐设计 v2", due: "2026-12-22", status: "open", createdAt: "2026-12-09" },
];

let ledgerSeq = LEDGER.length;

export const ledgerStore = {
  list(dept?: string): LedgerEntry[] {
    return dept ? LEDGER.filter((e) => e.dept === dept) : [...LEDGER];
  },
  add(entry: { dept: string; owner: string; commitment: string; due: string }): LedgerEntry {
    ledgerSeq += 1;
    const e: LedgerEntry = {
      id: `C-${String(ledgerSeq).padStart(3, "0")}`,
      dept: entry.dept,
      owner: entry.owner,
      commitment: entry.commitment,
      due: entry.due,
      status: "open",
      createdAt: todayStr(),
    };
    LEDGER.push(e);
    return e;
  },
  fulfill(id: string): LedgerEntry | null {
    const e = LEDGER.find((x) => x.id === id);
    if (!e) return null;
    e.status = "done";
    return e;
  },
};

// ---------- 块分析:每个块自带确定性分析结论(界面生成 + 分析,图右两栏) ----------

export type Signal = { name: string; status: "good" | "warn" | "risk"; headline: string; detail: string };

const statusOf = (pct: number): "good" | "warn" | "risk" => (pct >= 100 ? "good" : pct >= 95 ? "warn" : "risk");

/** 日销售块·三信号:①当日达成 ②七日动能 ③缺口收敛 */
export function dailySignals(dept?: string): { signals: Signal[] } {
  const dates = latestDates();
  const today = dates[dates.length - 1]!;
  const day = dayTotals(today, dept);
  if (!day) return { signals: [] };
  const dayAch = Math.round((day.revenue / day.target) * 1000) / 10;
  const series = last7Series(dept);
  const last3 = series.slice(-3).reduce((s, r) => s + r.revenue, 0) / 3;
  const prev4 = series.slice(0, 4).reduce((s, r) => s + r.revenue, 0) / 4 || 1;
  const momentum = Math.round((last3 / prev4) * 1000) / 10;
  const month = today.slice(0, 7);
  const mrow = monthTotals(dept).find((m) => m.month === month);
  const mAch = mrow?.achPct ?? 0;
  const signals: Signal[] = [
    {
      name: "信号① 当日达成",
      status: statusOf(dayAch),
      headline: `${Math.round(day.revenue / 10000)}万 / ${Math.round(day.target / 10000)}万(${dayAch}%)`,
      detail: dayAch >= 100 ? "当日踩线达标" : dayAch >= 95 ? "贴线,临界状态" : "当日欠账,需当日补",
    },
    {
      name: "信号② 七日动能",
      status: momentum >= 100 ? "good" : momentum >= 92 ? "warn" : "risk",
      headline: `近 3 日均值 = 前 4 日均值的 ${momentum}%`,
      detail: momentum >= 100 ? "动能向上,趋势成立" : momentum >= 92 ? "动能走平,观察一日" : "动能向下,趋势性下滑风险",
    },
    {
      name: "信号③ 月度缺口",
      status: statusOf(mAch),
      headline: `月累计达成 ${mAch}%(缺口 ${Math.round(((mrow?.gap ?? 0) / 10000))}万)`,
      detail: mAch >= 100 ? "累计已达标" : mAch >= 95 ? "缺口可控,节奏线内" : "缺口扩大,需启动对策",
    },
  ];
  return { signals };
}

/** 日销售块·分析:赶得上吗 / 趋势还是偶发(线性外推) */
export function dailyAnalysis(dept?: string): string[] {
  const dates = latestDates();
  const month = dates[dates.length - 1]!.slice(0, 7);
  // 聚合所有部门(monthTotals 按 (月,部门) 分组,不能 find 单行)
  const rows = monthTotals(dept).filter((m) => m.month === month);
  if (rows.length === 0) return ["暂无数据"];
  const rev = rows.reduce((acc, r) => acc + r.revenue, 0);
  const tar = rows.reduce((acc, r) => acc + r.target, 0);
  const elapsed = DAY_ROWS.filter((r) => r.date.startsWith(month) && (!dept || r.dept === dept))
    .reduce((set, r) => set.add(r.date), new Set<string>()).size;
  const totalDays = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const series = last7Series(dept);
  const last3 = series.slice(-3).reduce((s, r) => s + r.revenue, 0) / 3;
  const prev4 = series.slice(0, 4).reduce((s, r) => s + r.revenue, 0) / 4 || 1;
  const momentum = last3 / prev4;
  // 动能修正外推:剩余天数按"当前日均 × 动能"推算,目标按同比例放大到全月
  const projRev = rev + (rev / elapsed) * momentum * (totalDays - elapsed);
  const projTar = (tar / elapsed) * totalDays;
  const projAch = projTar ? Math.round((projRev / projTar) * 1000) / 10 : 0;
  return [
    `赶得上吗:动能修正外推(${month} 全月),预计达成 ${projAch}%(${Math.round(projRev / 10000)}万 / 全月目标约 ${Math.round(projTar / 10000)}万)${projAch >= 100 ? "——赶得上,守住节奏" : "——有缺口,需要对策介入"}`,
    `趋势还是偶发:近 3 日动能为前 4 日的 ${Math.round(momentum * 1000) / 10}%${momentum >= 0.98 ? ",欠账属偶发波动,观察一日再定" : ",呈趋势性走弱,应立即启动补位"}`,
    `兑现前提:未来 ${totalDays - elapsed} 天日均需 ${Math.round(Math.max(0, projTar - rev) / Math.max(1, totalDays - elapsed) / 10000)}万(当前动能日均 ${Math.round(((rev / elapsed) * momentum) / 10000)}万)`,
  ];
}

/** 月销售块·四步复盘:差多少 → 为什么 → 谁补 → 补了吗 */
export function monthCategoryTotals(month: string, dept?: string) {
  const cats = new Map<string, { revenue: number; target: number }>();
  for (const r of DAY_ROWS) {
    if (!r.date.startsWith(month)) continue;
    if (dept && r.dept !== dept) continue;
    const cur = cats.get(r.category) ?? { revenue: 0, target: 0 };
    cur.revenue += r.revenue;
    cur.target += r.target;
    cats.set(r.category, cur);
  }
  return [...cats.entries()].map(([category, v]) => ({
    category,
    revenue: v.revenue,
    target: v.target,
    gap: v.revenue - v.target,
  }));
}

export function monthlyFourSteps(month: string, dept?: string) {
  const rows = monthTotals(dept).filter((m) => m.month === month);
  const rev = rows.reduce((s, r) => s + r.revenue, 0);
  const tar = rows.reduce((s, r) => s + r.target, 0);
  const gap = rev - tar;
  const achPct = tar ? Math.round((rev / tar) * 1000) / 10 : 0;
  // 为什么:品类级缺口归因
  const cats = monthCategoryTotals(month, dept).sort((a, b) => a.gap - b.gap);
  const worst = cats[0];
  const worstDept = [...rows].sort((a, b) => a.gap - b.gap)[0];
  // 谁补:台账里指向缺口部门的未兑现承诺
  const involved = dept ? [dept] : rows.filter((r) => r.gap < 0).map((r) => r.dept);
  const who = ledgerStore.list().filter((e) => e.status === "open" && involved.includes(e.dept));
  // 补了吗:台账兑现 + 缺口收敛判断
  const done = ledgerStore.list(dept).filter((e) => e.status === "done").length;
  return {
    total: { revenue: rev, target: tar, gap, achPct },
    byDept: rows,
    byCategory: cats,
    why: {
      worstCategory: worst ? `${worst.category} 欠 ${Math.round(-worst.gap / 10000)}万(占缺口 ${tar - rev ? Math.round((-worst.gap / -gap) * 100) : 0}%)` : "无",
      worstDept: worstDept ? `${worstDept.dept} 欠 ${Math.round(-worstDept.gap / 10000)}万` : "无",
    },
    who,
    doneCount: done,
  };
}

export function monthlyAnalysis(month: string, dept?: string): string[] {
  const f = monthlyFourSteps(month, dept);
  const lines = [
    `性质判定:${f.total.achPct >= 100 ? "已达标,进入守达标模式" : f.total.gap > -500000 ? "贴线波动,属执行层小缺口" : "系统性缺口,需定价/库存等结构性对策"}`,
    `兑现率:台账 ${f.who.length} 条未兑现承诺指向当前缺口${f.who.length ? ",按台账截止日跟踪" : ",暂无在途对策,需先登记"}`,
    `下月盯什么:${f.why.worstCategory}是最大欠账来源;部门维度盯 ${f.why.worstDept}`,
  ];
  return lines;
}

export function plgpAnalysis(month: string, dept?: string): string[] {
  const rows = plgpRows(month, dept);
  const worst = [...rows].sort((a, b) => a.gpRateTp - b.gpRateTp)[0];
  const best = [...rows].sort((a, b) => b.gpRateTp - a.gpRateTp)[0];
  if (!worst || !best) return ["暂无数据"];
  const eroded = rows.filter((r) => r.costDeviationWan > r.priceEffectWan);
  return [
    `价格施策效果:${rows.map((r) => `${r.dept} +${r.priceEffectWan}万`).join(" · ")}——施策普遍为正`,
    `成本偏差:${rows.map((r) => `${r.dept} +${r.costDeviationWan}万`).join(" · ")};${eroded.length ? `${eroded.map((r) => r.dept).join("、")}的成本偏差已吞噬价格收益,需查采购与损耗` : "成本偏差可控"}`,
    `双口径结论:TP 与 CP3 差约 2.5pct(渠道返利);${worst.dept} 毛利率垫底(${worst.gpRateTp}%),${best.dept} 最优(${best.gpRateTp}%),施策资源向两端分化`,
  ];
}

export function macroAnalysis(): string[] {
  return [
    "外部归因:需求端(社零 +4.8%、PMI 50.4 温和扩张)支撑销量兑现;成本端(铜价 +11%)与后周期(地产竣工 -9.3%)双向挤压利润",
    "兑现率的先验:社零增速为需求兑现的先验指标,当前 +1.2pct 改善意味着销售目标的先验概率上调;铜价是毛利目标的风险先验",
    "盯什么:月内盯铜价走势(毛利),季度盯地产竣工(白电后周期需求)",
  ];
}
