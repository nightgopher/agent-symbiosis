/**
 * 角色 × 工具矩阵的运行时配置。
 * 默认值来自 shared 的 DEFAULT_ROLE_TOOLS;改动持久化到 logs/tool-config.json,
 * 服务重启后保留。配置变更必须留审计(由调用方写入)。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ROLE_TOOLS, ROLES, TOOL_LABELS, type Role, type ToolId } from "@agent-symbiosis/shared";

const FILE = resolve(dirname(fileURLToPath(import.meta.url)), "../logs/tool-config.json");
const ALL_TOOL_IDS = Object.keys(TOOL_LABELS) as ToolId[];

const CONFIG_VERSION = 2;

export class ToolConfigStore {
  private version = CONFIG_VERSION;
  private data: Record<Role, ToolId[]> = structuredClone(DEFAULT_ROLE_TOOLS);

  constructor() {
    this.load();
  }

  private load() {
    try {
      if (existsSync(FILE)) {
        const raw = JSON.parse(readFileSync(FILE, "utf8")) as {
          version?: number;
          matrix?: Partial<Record<Role, string[]>>;
        };
        // v1 时代没有 make_chart 等新技能:加载后把默认矩阵中的新工具合并进来
        const version = raw.version ?? 1;
        const matrix = raw.matrix ?? {};
        for (const role of ROLES) {
          const list = matrix[role];
          if (Array.isArray(list)) {
            const kept = new Set(list.filter((t): t is ToolId => ALL_TOOL_IDS.includes(t as ToolId)));
            if (version < 2) {
              for (const t of DEFAULT_ROLE_TOOLS[role]) kept.add(t); // v1→v2:新技能默认开启
            }
            this.data[role] = [...kept];
          }
        }
        this.version = Math.max(version, 2);
        this.save();
      }
    } catch {
      // 配置文件损坏走默认矩阵
    }
  }

  private save() {
    try {
      mkdirSync(dirname(FILE), { recursive: true });
      writeFileSync(FILE, JSON.stringify({ version: this.version, matrix: this.data }, null, 2));
    } catch {
      // 只读环境则仅内存生效
    }
  }

  matrix(): Record<Role, ToolId[]> {
    return structuredClone(this.data);
  }

  defaults(): Record<Role, ToolId[]> {
    return structuredClone(DEFAULT_ROLE_TOOLS);
  }

  /** 设置某角色工具集,返回旧值 */
  set(role: Role, tools: ToolId[]): ToolId[] {
    const prev = [...(this.data[role] ?? [])];
    this.data[role] = [...tools];
    this.save();
    return prev;
  }
}

export const toolConfig = new ToolConfigStore();

export function allToolIds(): ToolId[] {
  return [...ALL_TOOL_IDS];
}
