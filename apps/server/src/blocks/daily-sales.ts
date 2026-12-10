import { Type } from "@sinclair/typebox";
import { BASIS, dayTotals, latestDates, last7Series } from "../base/factbase.ts";
import { blockTool, scopeDept, deptParam, type BlockDeps } from "./wrapper.ts";

/** 日销售分析块:日次 · BBB 进度 · 日累计 vs 节奏线 */
export function dailySales(deps: BlockDeps) {
  return blockTool(
    {
      id: "daily_sales",
      label: "日销售分析",
      description:
        "查当日销售进度:当日营收 vs 目标、达成率、分品类明细、近 7 日趋势。日期默认最新一天,部门默认可见范围。",
      promptSnippet: "- daily_sales: 日销售进度(当日达成、近 7 日趋势)",
      parameters: Type.Object({
        date: Type.Optional(Type.String({ description: "YYYY-MM-DD,默认最新一天" })),
        dept: deptParam,
      }),
      run: (args, deps) => {
        const { dept, denied } = scopeDept(deps, args.dept as string | undefined);
        if (denied) return denied;

        const dates = latestDates();
        const date = (args.date as string | undefined) ?? dates[dates.length - 1]!;
        if (!dates.includes(date)) {
          return {
            ok: false,
            error: {
              code: "DATA_MISSING",
              message: `无 ${date} 的数据(可用范围 ${dates[0]} ~ ${dates[dates.length - 1]})`,
            },
          };
        }
        const day = dayTotals(date, dept);
        if (!day) {
          return { ok: false, error: { code: "DATA_MISSING", message: `${date} 无数据` } };
        }
        const series = last7Series(dept);
        const achPct = Math.round((day.revenue / day.target) * 1000) / 10;
        const wRev = series.reduce((s, r) => s + r.revenue, 0);
        const wTar = series.reduce((s, r) => s + r.target, 0);
        const weekAchPct = Math.round((wRev / wTar) * 1000) / 10;

        return {
          ok: true,
          data: {
            summary: `${day.dept} ${date}:日销 ${(day.revenue / 10000).toFixed(1)}万 / 目标 ${(day.target / 10000).toFixed(1)}万(达成 ${achPct}%),近 7 日累计达成 ${weekAchPct}%`,
            date,
            scope: day.dept,
            dayRevenue: day.revenue,
            dayTarget: day.target,
            achPct,
            byCategory: day.byCategory,
            last7: series,
          },
          meta: { block: "日销售分析", timeframe: date, basis: BASIS.revenue },
        };
      },
    },
    deps,
  );
}
