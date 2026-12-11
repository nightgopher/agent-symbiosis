import { constants, realpathSync, statSync } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { TextDecoder } from "node:util";
import type { Identity, Role } from "@agent-symbiosis/shared";
import { defineTool, type Skill, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import { skillConfig } from "../skills.ts";

const MAX_FILE_BYTES = 128 * 1024;
const MAX_CONTENT_BYTES = 30 * 1024; // 留出空间给截断和继续读取提示，总返回量小于 32 KiB。
const MAX_OUTPUT_LINES = 2_000;
const UNAVAILABLE = "读取失败：路径不可用或当前角色无权读取。";

type SkillRoot = { name: string; path: string; realPath: string; skillFile?: string };

function contains(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** 重叠目录取最具体的技能，避免启用父技能时读到已禁用的子技能。 */
function matchingRoots(roots: readonly SkillRoot[], target: string, realOnly: boolean): SkillRoot[] {
  let longest = -1;
  let matches: SkillRoot[] = [];
  for (const root of roots) {
    const candidates = realOnly ? [root.realPath] : [root.path, root.realPath];
    const length = Math.max(-1, ...candidates.filter((dir) => contains(dir, target)).map((dir) => dir.length));
    if (length > longest) {
      longest = length;
      matches = length < 0 ? [] : [root];
    } else if (length >= 0 && length === longest) {
      matches.push(root);
    }
  }
  return matches;
}

function enabledNames(role: Role): Set<string> {
  return new Set(skillConfig.matrix()[role] ?? []);
}

function authorizedRoots(roots: readonly SkillRoot[], requested: string, enabled: Set<string>): SkillRoot[] {
  const matches = matchingRoots(roots, requested, false);
  return matches.length > 0 && matches.every((root) => enabled.has(root.name)) ? matches : [];
}

function authorizedTarget(
  roots: readonly SkillRoot[], requested: string, target: string, enabled: Set<string>,
): boolean {
  const requestedRoots = authorizedRoots(roots, requested, enabled);
  if (!requestedRoots.some((root) => contains(root.realPath, target))) return false;
  const targetRoots = matchingRoots(roots, target, true);
  return targetRoots.length > 0 && targetRoots.every((root) => enabled.has(root.name));
}

function utf8Prefix(text: string, maxBytes: number): string {
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, "utf8");
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += char.length;
  }
  return text.slice(0, end);
}

function pageText(text: string, offset: number, limit: number | undefined): string | null {
  const lines = text.split("\n");
  const start = offset - 1;
  if (start >= lines.length) return null;
  const end = Math.min(lines.length, start + Math.min(limit ?? MAX_OUTPUT_LINES, MAX_OUTPUT_LINES));
  const selected: string[] = [];
  let bytes = 0;
  let next = start;
  let partialLine = false;
  while (next < end) {
    const line = lines[next]!;
    const lineBytes = Buffer.byteLength(line, "utf8") + (selected.length ? 1 : 0);
    if (bytes + lineBytes > MAX_CONTENT_BYTES) {
      if (selected.length === 0) {
        selected.push(utf8Prefix(line, MAX_CONTENT_BYTES));
        next++;
        partialLine = true;
      }
      break;
    }
    selected.push(line);
    bytes += lineBytes;
    next++;
  }

  const notes: string[] = [];
  if (partialLine) notes.push(`第 ${offset} 行过长，已截断；该行剩余内容无法按行继续读取。`);
  if (next < lines.length) notes.push(`还有 ${lines.length - next} 行，使用 offset=${next + 1} 继续读取。`);
  return selected.join("\n") + (notes.length ? `\n\n[${notes.join(" ")}]` : "");
}

function result(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], details: {}, ...(isError ? { isError: true } : {}) };
}

/** 仅为传入的技能目录提供文本读取；不会执行技能中包含的脚本。 */
export function createSkillReader(identity: Identity, skills: Skill[], onRead?: (skillName: string) => void): ToolDefinition {
  const role = identity.role;
  // 固定创建时的真实根目录，防止之后替换根目录符号链接扩大权限。
  const roots: SkillRoot[] = [];
  for (const skill of skills) {
    try {
      const path = resolve(skill.baseDir);
      const realPath = realpathSync(path);
      if (!statSync(realPath).isDirectory()) continue;
      let skillFile: string | undefined;
      try {
        if (basename(skill.filePath) === "SKILL.md") {
          const file = realpathSync(resolve(skill.filePath));
          if (contains(realPath, file) && statSync(file).isFile()) skillFile = file;
        }
      } catch {
        // 技能正文不可用时仍可读取该目录内的其他受限文本资源。
      }
      roots.push({ name: skill.name, path, realPath, skillFile });
    } catch {
      // 不存在或无法解析的技能目录不会获得读取权限。
    }
  }

  return defineTool({
    name: "read",
    label: "read",
    description: "Read UTF-8 text files inside currently enabled skill directories. Use absolute paths; relative paths are resolved from the session working directory. Results are limited; use 1-based offset and limit to read more lines. Scripts are read as text, never executed.",
    promptSnippet: "Read enabled skill instructions and text resources",
    parameters: Type.Object({
      path: Type.String({ minLength: 1, description: "Absolute path to a file in an enabled skill directory, or a path relative to the session working directory" }),
      offset: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "First line to read, starting at 1" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Maximum number of lines to return" })),
    }),
    execute: async (_toolCallId, params, signal, _onUpdate, ctx) => {
      if (typeof params !== "object" || params === null) {
        return result("读取失败：需要提供 path 和可选的 offset、limit。", true);
      }
      const { path, offset, limit } = params;
      if (typeof path !== "string" || path.length === 0 ||
          (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 1)) ||
          (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))) {
        return result("读取失败：path 必须是非空字符串，offset 和 limit 必须是从 1 开始的整数。", true);
      }
      if (signal?.aborted) return result("读取已取消。", true);

      let requested: string;
      let target: string;
      let data: Buffer;
      let handle: FileHandle | undefined;
      try {
        requested = resolve(ctx?.cwd || process.cwd(), path);
        const enabled = enabledNames(role);
        if (!authorizedRoots(roots, requested, enabled).length) return result(UNAVAILABLE, true);
        target = await realpath(requested);
        if (!authorizedTarget(roots, requested, target, enabled)) return result(UNAVAILABLE, true);

        const before = await lstat(target);
        if (!before.isFile()) return result("读取失败：只能读取普通文本文件。", true);
        if (before.size > MAX_FILE_BYTES) return result("读取失败：文件超过 128 KiB 大小限制。", true);
        // 禁止跟随最后一级符号链接，并避免遇到被替换的 FIFO 时阻塞。
        handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const opened = await handle.stat();
        if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) return result(UNAVAILABLE, true);
        if (opened.size > MAX_FILE_BYTES) return result("读取失败：文件超过 128 KiB 大小限制。", true);

        const buffer = Buffer.allocUnsafe(MAX_FILE_BYTES + 1);
        let used = 0;
        while (used < buffer.length) {
          const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used);
          if (!bytesRead) break;
          used += bytesRead;
        }
        if (used > MAX_FILE_BYTES) return result("读取失败：文件超过 128 KiB 大小限制。", true);
        // 检测读取期间路径或文件被替换；不向调用方暴露底层路径和异常信息。
        const [requestedAfter, targetAfter, after] = await Promise.all([
          realpath(requested), realpath(target), lstat(target),
        ]);
        if (requestedAfter !== target || targetAfter !== target || !after.isFile() ||
            after.dev !== opened.dev || after.ino !== opened.ino) return result(UNAVAILABLE, true);
        data = buffer.subarray(0, used);
      } catch {
        return result(UNAVAILABLE, true);
      } finally {
        if (handle) await handle.close().catch(() => {});
      }

      if (signal?.aborted) return result("读取已取消。", true);
      try {
        // 读取进行中也可能禁用技能；交付内容前再次检查。
        if (!authorizedTarget(roots, requested, target, enabledNames(role))) return result(UNAVAILABLE, true);
      } catch {
        return result(UNAVAILABLE, true);
      }
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(data);
      } catch {
        return result("读取失败：文件不是受支持的 UTF-8 文本。", true);
      }
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
        return result("读取失败：文件不是受支持的 UTF-8 文本。", true);
      }
      const page = pageText(text, offset ?? 1, limit);
      if (page === null) return result("读取失败：offset 超出文件行数。", true);
      const readSkill = matchingRoots(roots, target, true).find((root) => root.skillFile === target);
      if (readSkill && onRead) {
        try { void Promise.resolve(onRead(readSkill.name)).catch(() => {}); } catch { /* 提示回调不应影响读取结果。 */ }
      }
      return result(page);
    },
  });
}
