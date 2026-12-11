/**
 * 能力块注册表:按角色矩阵组装当前用户的工具集。
 * 教学:加一个新块 = 这里加一个 builder + ROLE_TOOLS 里配权限,中央调度逻辑零改动。
 */

import type { ChatEvent, Identity, ToolId } from "@agent-symbiosis/shared";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { AuditLog } from "../audit.ts";
import { dailySales } from "./daily-sales.ts";
import { macroBlock } from "./macro.ts";
import { monthlySales } from "./monthly-sales.ts";
import { plgp } from "./plgp.ts";
import { ledgerRead, ledgerWrite } from "./ledger.ts";
import { makeChart } from "./chart-tool.ts";
import { type BlockDeps } from "./wrapper.ts";

const BUILDERS = {
  daily_sales: dailySales,
  monthly_sales: monthlySales,
  plgp,
  macro: macroBlock,
  ledger_read: ledgerRead,
  ledger_write: ledgerWrite,
  make_chart: makeChart,
} as const satisfies Record<ToolId, (deps: BlockDeps) => ToolDefinition>;

export function buildBlockTools(
  identity: Identity,
  audit: AuditLog,
  emit: (e: ChatEvent) => void,
  allowedTools: ToolId[],
): ToolDefinition[] {
  const deps: BlockDeps = { identity, audit, emit };
  const allowed = allowedTools;
  // 每个 builder 内部已经过 blockTool 统一包装(鉴权/审计/SSE)
  return (Object.keys(BUILDERS) as ToolId[])
    .filter((id) => allowed.includes(id))
    .map((id) => BUILDERS[id](deps));
}
