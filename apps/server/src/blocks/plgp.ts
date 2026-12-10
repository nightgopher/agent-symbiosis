import { Type } from "@sinclair/typebox";
import { BASIS, plgpRows, todayStr } from "../base/factbase.ts";
import { blockTool, scopeDept, deptParam, type BlockDeps } from "./wrapper.ts";

const wan = (n: number) => `${(n / 10000).toFixed(0)}万`;

/** PL/GP 分析块:月次 · 价格与利润 · 双口径(TP · CP3) */
export function plgp(deps: BlockDeps) {
  return blockTool(
    {
      id: "plgp",
      label: "PL/GP 分析",
      description:
        "查月度损益与毛利(双口径:TP 公司口径 / CP3 剔除渠道返利口径),含价格施策效果与成本偏差拆解。仅参谋与总经理可用。",
      promptSnippet: "- plgp: 月度毛利双口径与价格施策效果",
      parameters: Type.Object({
        month: Type.Optional(Type.String({ description: "YYYY-MM,默认当前月" })),
        dept: deptParam,
      }),
      run: (args, deps) => {
        const { dept, denied } = scopeDept(deps, args.dept as string | undefined);
        if (denied) return denied;

        const month = (args.month as string | undefined) ?? todayStr().slice(0, 7);
        const rows = plgpRows(month, dept);
        const gp = rows.reduce((s, r) => s + r.gp, 0);
        const rev = rows.reduce((s, r) => s + r.revenue, 0);

        return {
          ok: true,
          data: {
            summary: `${month} ${dept ?? "全公司"}:毛利 ${wan(gp)}(TP 口径),营收 ${wan(rev)},综合毛利率 ${(rows.length ? (gp / rev) * 100 : 0).toFixed(1)}%`,
            month,
            scope: dept ?? "全公司",
            rows,
          },
          meta: { block: "PL/GP 分析", timeframe: month, basis: BASIS.gp },
        };
      },
    },
    deps,
  );
}
