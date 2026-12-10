import { Type } from "@sinclair/typebox";
import { MACRO_INDICATORS } from "../base/factbase.ts";
import { blockTool, type BlockDeps } from "./wrapper.ts";

/** 宏观经济 · 外部块:月/季 · 环境变量 · 先行指标 */
export function macroBlock(deps: BlockDeps) {
  return blockTool(
    {
      id: "macro",
      label: "宏观经济·外部",
      description:
        "查外部宏观与行业先行指标(PMI、社零增速、原材料价格、地产竣工等),用于外部归因与兑现率先验。",
      promptSnippet: "- macro: 宏观与行业先行指标",
      parameters: Type.Object({}),
      run: () => {
        return {
          ok: true,
          data: {
            summary: `外部环境:PMI ${MACRO_INDICATORS[0]!.value}(${MACRO_INDICATORS[0]!.trend}),社零增速 ${MACRO_INDICATORS[1]!.value}%,铜价 +11%(成本上行)`,
            indicators: MACRO_INDICATORS,
            note: "铜价为成本先行指标;社零为需求兑现率先验",
          },
          meta: { block: "宏观经济·外部", timeframe: "2026-12", basis: "宏观公开数据(教学 mock)" },
        };
      },
    },
    deps,
  );
}
