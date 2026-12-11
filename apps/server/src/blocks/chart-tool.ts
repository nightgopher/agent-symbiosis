/**
 * 技能工具:生成图表(make_chart)
 * 智能体先用数据块查数,再调用本工具把数据画成图,前端在对话流里内嵌渲染。
 * 纪律:图表数据点必须来自已查到的工具结果,禁止编造。
 */

import { Type } from "@sinclair/typebox";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ChartSpec } from "@agent-symbiosis/shared";
import { blockTool, type BlockDeps } from "./wrapper.ts";

export function makeChart(deps: BlockDeps): ToolDefinition {
  return blockTool(
    {
      id: "make_chart",
      label: "生成图表",
      description:
        "把已查到的数据绘制成图表展示给用户(折线/柱状/饼图)。必须先用数据分析块取得数字,再用本工具出图;x_labels 与各 series.data 长度必须一致。",
      promptSnippet: "- make_chart: 把查到的数据画成图表(折线/柱状/饼图)给用户看",
      parameters: Type.Object({
        title: Type.String({ description: "图表标题" }),
        chart_type: Type.Union([Type.Literal("line"), Type.Literal("bar"), Type.Literal("pie")], {
          description: "趋势用 line,对比用 bar,占比用 pie",
        }),
        unit: Type.Optional(Type.String({ description: "数值单位,如 万元 / %" })),
        x_labels: Type.Array(Type.String(), { description: "横轴标签(如日期/部门/品类)", minItems: 1 }),
        series: Type.Array(
          Type.Object({ name: Type.String(), data: Type.Array(Type.Number()) }),
          { description: "数据系列;饼图只传一个系列", minItems: 1 },
        ),
      }),
      run: (args, deps) => {
        const chart: ChartSpec = {
          title: (args.title as string) ?? "图表",
          chart_type: (args.chart_type as ChartSpec["chart_type"]) ?? "bar",
          unit: args.unit as string | undefined,
          x_labels: (args.x_labels as string[]) ?? [],
          series: (args.series as ChartSpec["series"]) ?? [],
        };
        if (chart.series.some((s) => s.data.length !== chart.x_labels.length)) {
          return {
            ok: false,
            error: { code: "DATA_MISSING", message: "x_labels 与 series.data 长度不一致,请对齐后重试" },
          };
        }
        deps.emit({ type: "chart", chart });
        return {
          ok: true,
          data: {
            summary: `图表《${chart.title}》已生成并展示给用户,可直接引用图中数字继续分析`,
            chart,
          },
          meta: { block: "生成图表", basis: "数据来自已调用的能力块" },
        };
      },
    },
    deps,
  );
}
