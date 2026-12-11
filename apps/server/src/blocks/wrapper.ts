/**
 * 块工具统一包装器:每个能力块注册为 pi 自定义工具前都过这里——
 *   工具可见性(角色矩阵过滤)→ 执行 → SSE 事件 → 审计 → 结构化返回。
 * 这就是"鉴权在工具层"的代码落点。
 */

import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type, type TObject } from "@sinclair/typebox";
import type { BlockResult, ChatEvent, Identity, ToolId } from "@agent-symbiosis/shared";
import type { AuditLog } from "../audit.ts";
import { toolConfig } from "../config.ts";

export type BlockDeps = {
  identity: Identity;
  audit: AuditLog;
  /** 向当前用户的 SSE 流转发块调用事件(前端实时看到"中央调了哪块") */
  emit: (e: ChatEvent) => void;
};

export type BlockDef = {
  id: ToolId;
  label: string;
  description: string;
  /** 一行条目进系统提示的 Available tools 段 */
  promptSnippet: string;
  parameters: TObject;
  run: (args: Record<string, unknown>, deps: BlockDeps) => Promise<BlockResult> | BlockResult;
};

export function blockTool(def: BlockDef, deps: BlockDeps): ToolDefinition {
  return defineTool({
    name: def.id,
    label: def.label,
    description: def.description,
    promptSnippet: def.promptSnippet,
    parameters: def.parameters,
    execute: async (_toolCallId, params) => {
      const args = params as Record<string, unknown>;
      const t0 = Date.now();
      deps.emit({ type: "tool_start", tool: def.id, label: def.label, args });
      let result: BlockResult;
      try {
        // 配置可能在回答过程中变更,每次执行都检查当前角色的工具权限。
        result = toolConfig.matrix()[deps.identity.role].includes(def.id)
          ? await def.run(args, deps)
          : { ok: false, error: { code: "PERMISSION_DENIED", message: "当前角色已无权使用此工具" } };
      } catch (err) {
        result = { ok: false, error: { code: "UPSTREAM_DOWN", message: String(err) } };
      }
      const durationMs = Date.now() - t0;
      const summary = result.ok
        ? ((result.data as { summary?: string }).summary ?? "完成")
        : `${result.error.code}: ${result.error.message}`;
      deps.emit({ type: "tool_end", tool: def.id, label: def.label, ok: result.ok, durationMs, summary });
      deps.audit.record(deps.identity, { tool: def.id, args, ok: result.ok, durationMs, summary });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        details: { summary },
      };
    },
  });
}

/**
 * 数据级鉴权:部门长被锁在本部门;总经理/参谋可指定任意部门。
 * 越权不抛异常,返回契约里的 PERMISSION_DENIED——LLM 能读懂并向用户解释。
 */
export function scopeDept(deps: BlockDeps, requested?: string): { dept?: string; denied?: BlockResult } {
  const { role, dept } = deps.identity;
  if (role === "manager") {
    if (requested && requested !== dept) {
      return {
        denied: {
          ok: false,
          error: {
            code: "PERMISSION_DENIED",
            message: `部门长仅可查看本部门(${dept});${requested} 不在权限范围内。如需该数据请走审批流程。`,
          },
        },
      };
    }
    return { dept };
  }
  return { dept: requested };
}

/** 常用参数 schema 片段 */
export const deptParam = Type.Optional(
  Type.String({ description: "部门:华东/华南/华北;不填=可见范围内全部" }),
);
