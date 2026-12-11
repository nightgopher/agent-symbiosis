import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { SessionIdentity } from "../auth.ts";

const DEFAULT_ROOT = process.env.APP_DATA_DIR
  ? resolve(process.env.APP_DATA_DIR, "sessions")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../../logs/sessions");
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SessionRecord = { id: string; createdAt: string };
type SessionIndex = { version: 1; currentId: string; sessions: SessionRecord[] };
export type ConversationMessage = { role: "user" | "assistant"; text: string };

/** 浏览器 owner 与自选身份共同确定空间;角色标签不能代替真实认证。 */
export function identityKey(identity: SessionIdentity): string {
  if (typeof identity.owner !== "string" || !/^[0-9a-f]{64}$/.test(identity.owner)) {
    throw new Error("会话缺少有效 owner");
  }
  return createHash("sha256").update(JSON.stringify([identity.owner, identity.user, identity.role, identity.dept ?? ""])).digest("hex");
}

/** 每个浏览器和身份组合一个索引和目录;旧目录不迁移。 */
export class SessionStore {
  readonly dir: string;
  private readonly indexFile: string;
  private index: SessionIndex;

  constructor(identity: SessionIdentity, root = DEFAULT_ROOT, private readonly cwd = process.cwd()) {
    this.dir = resolve(root, identityKey(identity));
    this.indexFile = resolve(this.dir, "index.json");
    if (existsSync(this.indexFile)) {
      const data: unknown = JSON.parse(readFileSync(this.indexFile, "utf8"));
      if (!SessionStore.validIndex(data)) throw new Error("会话索引无效,请检查服务端会话记录");
      this.index = data;
    } else {
      const id = randomUUID();
      this.index = { version: 1, currentId: id, sessions: [{ id, createdAt: new Date().toISOString() }] };
      this.save(this.index);
    }
  }

  private static validIndex(data: unknown): data is SessionIndex {
    if (!data || typeof data !== "object") return false;
    const index = data as SessionIndex;
    return index.version === 1 && typeof index.currentId === "string" && Array.isArray(index.sessions)
      && index.sessions.length > 0
      && index.sessions.every((record) => record && typeof record.id === "string" && ID_PATTERN.test(record.id)
        && typeof record.createdAt === "string" && !Number.isNaN(Date.parse(record.createdAt)))
      && index.sessions.some((record) => record.id === index.currentId)
      && new Set(index.sessions.map((record) => record.id)).size === index.sessions.length;
  }

  private save(index: SessionIndex): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temp = `${this.indexFile}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, JSON.stringify(index, null, 2), { mode: 0o600 });
      renameSync(temp, this.indexFile);
    } catch (error) {
      try { unlinkSync(temp); } catch { /* 临时文件可能尚未创建 */ }
      throw error;
    }
  }

  currentId(): string { return this.index.currentId; }
  has(id: string): boolean { return this.index.sessions.some((record) => record.id === id); }

  create(): string {
    const id = randomUUID();
    const next: SessionIndex = {
      ...this.index,
      currentId: id,
      sessions: [...this.index.sessions, { id, createdAt: new Date().toISOString() }],
    };
    this.save(next);
    this.index = next;
    return id;
  }

  select(id: string): boolean {
    if (!this.has(id)) return false;
    const next = { ...this.index, currentId: id };
    this.save(next);
    this.index = next;
    return true;
  }

  private openExisting(path: string, id: string): SessionManager {
    try {
      const lines = readFileSync(path, "utf8").split("\n").filter((line) => line.trim());
      const entries: unknown[] = lines.map((line) => JSON.parse(line));
      const header = entries[0];
      if (!header || typeof header !== "object" || !("type" in header) || header.type !== "session"
        || !("id" in header) || header.id !== id) throw new Error("invalid header");
      if (entries.some((entry) => !entry || typeof entry !== "object" || !("type" in entry) || typeof entry.type !== "string")) {
        throw new Error("invalid entry");
      }
    } catch {
      throw new Error("会话文件无法恢复,原始记录已保留,请检查服务端文件");
    }
    return SessionManager.open(path, this.dir, this.cwd);
  }

  manager(id: string): SessionManager {
    if (!this.has(id)) throw new Error("会话不存在");
    const candidates = readdirSync(this.dir).filter((name) => name.endsWith(`_${id}.jsonl`));
    if (candidates.length > 1) throw new Error("会话文件重复,原始记录已保留,请检查服务端文件");
    const file = SessionManager.findById(this.cwd, id, this.dir);
    if (file) return this.openExisting(file, id);
    // Pi 按原 cwd 查找;应用从别的目录启动时仍须恢复同一身份目录下的记录。
    if (candidates.length) {
      return this.openExisting(resolve(this.dir, candidates[0]!), id);
    }
    return SessionManager.create(this.cwd, this.dir, { id });
  }

  async list(): Promise<{ id: string; title: string; updatedAt: string }[]> {
    const files = await SessionManager.list(this.cwd, this.dir);
    const byId = new Map(files.map((file) => [file.id, file]));
    return this.index.sessions.map((record) => {
      const file = byId.get(record.id);
      if (file) return {
        id: record.id,
        title: file.firstMessage.replace(/\s+/g, " ").trim().slice(0, 36) || "新会话",
        updatedAt: file.modified.toISOString(),
      };
      // SDK 列表会跳过其他 cwd 的文件;从身份目录恢复以展示真实标题。
      try {
        const manager = this.manager(record.id);
        const title = conversationHistory(manager).find((message) => message.role === "user")?.text;
        const updatedAt = manager.getBranch().filter((entry) => entry.type === "message").at(-1)?.timestamp;
        return {
          id: record.id,
          title: title?.replace(/\s+/g, " ").trim().slice(0, 36) || "新会话",
          updatedAt: updatedAt ?? record.createdAt,
        };
      } catch {
        return { id: record.id, title: "会话记录无法读取", updatedAt: record.createdAt };
      }
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
}

/** 历史展示使用完整分支,不受发送给模型的压缩摘要裁剪影响。 */
export function conversationHistory(manager: SessionManager): ConversationMessage[] {
  const result: ConversationMessage[] = [];
  for (const entry of manager.getBranch()) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role !== "user" && message.role !== "assistant") continue;
    // 工具调用中的中间回答和失败/中止的输出不能冒充本轮最终回答。
    if (message.role === "assistant" && message.stopReason !== "stop") continue;
    const text = typeof message.content === "string"
      ? message.content
      : message.content.filter((part) => part.type === "text").map((part) => part.text).join("");
    if (!text.trim()) continue;
    // 一轮工具调用可能包含多条 assistant 消息,界面按最终回答展示。
    if (message.role === "assistant" && result.at(-1)?.role === "assistant") {
      result[result.length - 1] = { role: "assistant", text };
    } else {
      result.push({ role: message.role, text });
    }
  }
  return result;
}
