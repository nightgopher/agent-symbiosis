/** 角色 × 工具矩阵;持久化配置在服务端执行工具时也会再次检查。 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ROLE_TOOLS, ROLES, TOOL_LABELS, type Role, type ToolId } from "@agent-symbiosis/shared";

const FILE = process.env.APP_DATA_DIR
  ? resolve(process.env.APP_DATA_DIR, "tool-config.json")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../logs/tool-config.json");
const ALL_TOOL_IDS = Object.keys(TOOL_LABELS) as ToolId[];
const CONFIG_VERSION = 2;

export class ToolConfigStore {
  private data: Record<Role, ToolId[]> = structuredClone(DEFAULT_ROLE_TOOLS);

  constructor() {
    if (!existsSync(FILE)) return;
    try {
      const raw: unknown = JSON.parse(readFileSync(FILE, "utf8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("配置必须是对象");
      const object = raw as Record<string, unknown>;
      const version = typeof object.version === "number" ? object.version : 1;
      const matrix = (object.matrix ?? object) as Record<string, unknown>;
      if (!matrix || typeof matrix !== "object" || Array.isArray(matrix)) throw new Error("matrix 必须是对象");
      for (const role of ROLES) {
        const list = matrix[role];
        if (!Array.isArray(list) || list.some((id) => !ALL_TOOL_IDS.includes(id as ToolId))) {
          throw new Error(`角色 ${role} 的工具列表无效`);
        }
        const kept = new Set(list as ToolId[]);
        // v1 增加图表工具时只添加新工具,不恢复管理员主动关闭的其他工具。
        if (version < 2 && DEFAULT_ROLE_TOOLS[role].includes("make_chart")) kept.add("make_chart");
        this.data[role] = [...kept];
      }
    } catch (error) {
      throw new Error(`工具配置无法读取,请检查 ${FILE}: ${String(error)}`);
    }
  }

  matrix(): Record<Role, ToolId[]> {
    return structuredClone(this.data);
  }

  defaults(): Record<Role, ToolId[]> {
    return structuredClone(DEFAULT_ROLE_TOOLS);
  }

  /** 完整校验后原子写入,失败时保持旧配置。 */
  setMany(changes: { role: Role; tools: ToolId[] }[]): void {
    const next = this.matrix();
    for (const { role, tools } of changes) {
      if (!ROLES.includes(role) || !Array.isArray(tools) || tools.some((id) => !ALL_TOOL_IDS.includes(id))) {
        throw new Error("无效的角色或工具");
      }
      next[role] = [...new Set(tools)];
    }
    mkdirSync(dirname(FILE), { recursive: true });
    const temp = `${FILE}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify({ version: CONFIG_VERSION, matrix: next }, null, 2), { mode: 0o600 });
      renameSync(temp, FILE);
    } catch (error) {
      try { unlinkSync(temp); } catch { /* 临时文件可能尚未创建 */ }
      throw error;
    }
    this.data = next;
  }
}

export const toolConfig = new ToolConfigStore();

export function allToolIds(): ToolId[] {
  return [...ALL_TOOL_IDS];
}
