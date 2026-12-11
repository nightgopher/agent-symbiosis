/**
 * 审计:每次工具调用记录 who/when/params/结果摘要。
 * 教学:安全边界的最后一块拼图——模型说了什么不可信,工具做了什么全留痕。
 */

import { appendFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AuditRecord, Identity } from "@agent-symbiosis/shared";

const LOG_DIR = process.env.APP_DATA_DIR
  ? resolve(process.env.APP_DATA_DIR)
  : resolve(dirname(fileURLToPath(import.meta.url)), "../logs");
const LOG_FILE = resolve(LOG_DIR, "audit.jsonl");

export class AuditLog {
  private ready = false;
  private records: AuditRecord[] = [];

  private async ensureFile() {
    if (this.ready) return;
    try {
      await mkdir(LOG_DIR, { recursive: true });
      await appendFile(LOG_FILE, "");
    } catch {
      // 文件不可写时只留内存,不影响演示
    }
    this.ready = true;
  }

  record(identity: Identity, entry: Omit<AuditRecord, "ts" | "user" | "role">) {
    const rec: AuditRecord = {
      ts: new Date().toISOString(),
      user: identity.user,
      role: identity.role,
      ...entry,
    };
    this.records.push(rec);
    console.log(`[audit] ${rec.user}(${rec.role}) -> ${rec.tool} ok=${rec.ok} ${rec.durationMs}ms ${rec.summary}`);
    void this.ensureFile().then(() => appendFile(LOG_FILE, JSON.stringify(rec) + "\n").catch(() => {}));
  }

  list(user?: string): AuditRecord[] {
    return user ? this.records.filter((r) => r.user === user) : [...this.records];
  }
}
