import { Type } from "@sinclair/typebox";
import { ledgerStore } from "../base/factbase.ts";
import { blockTool, scopeDept, deptParam, type BlockDeps } from "./wrapper.ts";

/** 对策台账 · 读:承诺与兑现的权威记录(记忆外置,不依赖会话历史) */
export function ledgerRead(deps: BlockDeps) {
  return blockTool(
    {
      id: "ledger_read",
      label: "对策台账·读",
      description: "查对策台账:各部门的承诺(谁、承诺什么、何时兑现)与状态。这回答'上次说好的补缺口,补了吗'。",
      promptSnippet: "- ledger_read: 对策台账查询(承诺与兑现)",
      parameters: Type.Object({
        dept: deptParam,
        status: Type.Optional(Type.Union([Type.Literal("open"), Type.Literal("done")])),
      }),
      run: (args, deps) => {
        const { dept, denied } = scopeDept(deps, args.dept as string | undefined);
        if (denied) return denied;

        const status = args.status as "open" | "done" | undefined;
        let entries = ledgerStore.list(dept);
        if (status) entries = entries.filter((e) => e.status === status);
        const open = entries.filter((e) => e.status === "open").length;

        return {
          ok: true,
          data: {
            summary: `台账:${entries.length} 条(${open} 条未兑现${dept ? `,范围 ${dept}` : ""})`,
            entries,
          },
          meta: { block: "对策台账", timeframe: "全部", basis: "台账为唯一权威记录" },
        };
      },
    },
    deps,
  );
}

/** 对策台账 · 写:登记承诺 / 标记兑现。仅参谋与总经理可用(部门长无此工具) */
export function ledgerWrite(deps: BlockDeps) {
  return blockTool(
    {
      id: "ledger_write",
      label: "对策台账·写",
      description: "写对策台账:action=add 登记新承诺(dept/commitment/due 必填,owner 取当前用户);action=fulfill 标记某条已兑现(id 必填)。",
      promptSnippet: "- ledger_write: 登记承诺 / 标记兑现",
      parameters: Type.Object({
        action: Type.Union([Type.Literal("add"), Type.Literal("fulfill")]),
        id: Type.Optional(Type.String({ description: "fulfill 时必填,如 C-001" })),
        dept: Type.Optional(Type.String({ description: "add 时必填:承诺归属部门" })),
        commitment: Type.Optional(Type.String({ description: "add 时必填:承诺内容" })),
        due: Type.Optional(Type.String({ description: "add 时必填:兑现截止 YYYY-MM-DD" })),
      }),
      run: (args, deps) => {
        // 纵深防御:工具已按角色隐藏,这里再拦一次(教学:权限永不依赖单一层)
        if (deps.identity.role === "manager") {
          return {
            ok: false,
            error: { code: "PERMISSION_DENIED", message: "部门长无台账写入权限,请联系参谋部登记" },
          };
        }
        const action = args.action as "add" | "fulfill";
        if (action === "add") {
          const commitment = args.commitment as string | undefined;
          const due = args.due as string | undefined;
          const dept = (args.dept as string | undefined) ?? deps.identity.dept;
          if (!commitment || !due || !dept) {
            return {
              ok: false,
              error: { code: "DATA_MISSING", message: "add 需要 commitment / due / dept 三个字段" },
            };
          }
          const e = ledgerStore.add({ dept, owner: deps.identity.user, commitment, due });
          return {
            ok: true,
            data: { summary: `已登记承诺 ${e.id}(${dept},${due} 前):${commitment}`, entry: e },
            meta: { block: "对策台账", timeframe: e.createdAt, basis: "台账为唯一权威记录" },
          };
        }
        const id = args.id as string | undefined;
        if (!id) {
          return { ok: false, error: { code: "DATA_MISSING", message: "fulfill 需要 id 字段" } };
        }
        const e = ledgerStore.fulfill(id);
        if (!e) {
          return { ok: false, error: { code: "DATA_MISSING", message: `找不到承诺 ${id}` } };
        }
        return {
          ok: true,
          data: { summary: `${e.id} 已标记兑现:${e.commitment}`, entry: e },
          meta: { block: "对策台账", timeframe: e.createdAt, basis: "台账为唯一权威记录" },
        };
      },
    },
    deps,
  );
}
