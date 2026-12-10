import { Type } from "@sinclair/typebox";
import { BASIS, monthTotals, todayStr } from "../base/factbase.ts";
import { blockTool, scopeDept, deptParam, type BlockDeps } from "./wrapper.ts";

const wan = (n: number) => `${(n / 10000).toFixed(0)}万`;

/** 月销售分析块:月次 · 累计达成 · 四步复盘的"差多少" */
export function monthlySales(deps: BlockDeps) {
  return blockTool(
    {
      id: "monthly_sales",
      label: "月销售分析",
      description:
        "查月度累计进度:各部门(或指定部门)营收 vs 目标、缺口、达成率。month 默认当前月。这是'这个月差多少'的权威数字。",
      promptSnippet: "- monthly_sales: 月度累计达成与缺口",
      parameters: Type.Object({
        month: Type.Optional(Type.String({ description: "YYYY-MM,默认当前月" })),
        dept: deptParam,
      }),
      run: (args, deps) => {
        const { dept, denied } = scopeDept(deps, args.dept as string | undefined);
        if (denied) return denied;

        const month = (args.month as string | undefined) ?? todayStr().slice(0, 7);
        const rows = monthTotals(dept).filter((m) => m.month === month);
        if (rows.length === 0) {
          return { ok: false, error: { code: "DATA_MISSING", message: `${month} 暂无累计数据` } };
        }
        const rev = rows.reduce((s, r) => s + r.revenue, 0);
        const tar = rows.reduce((s, r) => s + r.target, 0);
        const achPct = Math.round((rev / tar) * 1000) / 10;

        return {
          ok: true,
          data: {
            summary: `${month} ${dept ?? "全公司"}:营收 ${wan(rev)} / 目标 ${wan(tar)}(达成 ${achPct}%),缺口 ${wan(rev - tar)}`,
            month,
            scope: dept ?? "全公司",
            total: { revenue: rev, target: tar, gap: rev - tar, achPct },
            byDept: rows,
          },
          meta: { block: "月销售分析", timeframe: month, basis: BASIS.revenue },
        };
      },
    },
    deps,
  );
}
