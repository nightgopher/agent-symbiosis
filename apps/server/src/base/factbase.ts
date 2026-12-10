/**
 * 共用底座(mock):所有能力块读同一份事实数据。
 * 教学点:跨块数字一致性的来源就是这里——"对得上同一份数"。
 *
 * 种子随机数保证重启后数据不变,演示可复现。
 * 生产替换为真实数仓/数据库,块代码不用动。
 */

import { DEPTS } from "@agent-symbiosis/shared";

export const DEPT_LIST = [...DEPTS];
export const CATEGORIES = ["空调", "冰箱", "洗衣机", "小家电"] as const;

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
  const deptBase: Record<string, number> = { 华东: 1.25, 华南: 1.0, 华北: 0.8 };
  for (let i = 34; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const weekend = d.getDay() === 0 || d.getDay() === 6;
    for (const dept of DEPT_LIST) {
      for (const cat of CATEGORIES) {
        const base = 60_000 * deptBase[dept]! * (CATEGORIES.indexOf(cat) === 0 ? 1.6 : 1);
        const wave = 1 + (rand() - 0.5) * 0.35;
        const revenue = round(base * wave * (weekend ? 1.3 : 1));
        // 目标 = 均值节奏 ×(略偏乐观),个别日期会"欠账"制造教学情景
        const target = round(base * (weekend ? 1.35 : 1) * (0.98 + rand() * 0.06));
        rows.push({
          date: fmtDate(d),
          dept,
          category: cat,
          revenue,
          target,
          orders: round(revenue / (900 + rand() * 500)),
        });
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

const GP_TP: Record<string, number> = { 华东: 0.27, 华南: 0.24, 华北: 0.21 }; // TP 口径毛利率(种子固定)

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
  { id: "C-001", dept: "华东", owner: "王强", commitment: "空调缺口 380 万,补 2 场渠道团购", due: "2026-12-20", status: "open", createdAt: "2026-12-05" },
  { id: "C-002", dept: "华南", owner: "李敏", commitment: "小家电动销弱,上直播专场拉转化", due: "2026-12-15", status: "open", createdAt: "2026-12-06" },
  { id: "C-003", dept: "华北", owner: "赵磊", commitment: "完成 Q4 进度补齐方案并报参谋部", due: "2026-12-10", status: "done", createdAt: "2026-12-02" },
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
