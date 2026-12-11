/**
 * 仓库 skills/ 中的技能定义与独立的角色 × 技能矩阵。
 * 会话按需读取角色已启用的技能正文；技能不改变工具权限或数据权限。
 */

import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ROLES, type Role } from "@agent-symbiosis/shared";
import { loadSkillsFromDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";

const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../skills");
const CONFIG_FILE = process.env.APP_DATA_DIR
  ? resolve(process.env.APP_DATA_DIR, "skill-config.json")
  : resolve(dirname(fileURLToPath(import.meta.url)), "../logs/skill-config.json");
const CONFIG_VERSION = 1;

export type SkillDef = { name: string; description: string; body: string };
export type SkillLocation = { filePath: string; realFilePath: string; baseDir: string; realBaseDir: string };
export type SkillMatrix = Record<Role, string[]>;
export type SkillConfigChange = { role: Role; skills: string[] };
export type SkillConfigStoreOptions = { skillDir?: string; configFile?: string };

/** 默认矩阵仅包含实际加载成功的技能。 */
export const DEFAULT_SKILL_MATRIX: SkillMatrix = {
  bp: ["daily-three-signals", "monthly-four-steps", "plgp-dual-lens", "macro-prior", "exec-briefing"],
  manager: ["daily-three-signals", "monthly-four-steps", "exec-briefing"],
  gm: ["monthly-four-steps", "plgp-dual-lens", "macro-prior", "exec-briefing"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringList(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  for (const item of value) if (typeof item !== "string") return false;
  return true;
}

function isWithin(root: string, file: string): boolean {
  const path = relative(root, file);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export class SkillConfigStore {
  private readonly skillDir: string;
  private readonly configFile: string;
  private readonly locations = new Map<string, SkillLocation>();
  private readonly defs: SkillDef[];
  private data: SkillMatrix;
  private blockedWriteReason: string | undefined;

  constructor(options: SkillConfigStoreOptions = {}) {
    this.skillDir = options.skillDir ?? SKILL_DIR;
    this.configFile = options.configFile ?? CONFIG_FILE;
    this.defs = this.loadDefs();
    this.data = this.defaults();
    this.loadConfig();
  }

  private loadDefs(): SkillDef[] {
    const defs: SkillDef[] = [];
    let entries;
    try {
      entries = readdirSync(this.skillDir, { withFileTypes: true });
    } catch (error) {
      this.blockedWriteReason = `无法读取技能目录 ${this.skillDir}: ${String(error)}`;
      console.warn(`[skills] ${this.blockedWriteReason}`);
      return defs;
    }
    for (const entry of entries) {
      // 只接受不重叠的直接子目录包，不跟随技能目录符号链接。
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name)) continue;
      const directory = resolve(this.skillDir, entry.name);
      const file = resolve(directory, "SKILL.md");
      try {
        const stat = lstatSync(file);
        if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error("SKILL.md 不是文件");
        const realBaseDir = realpathSync(directory);
        const realFilePath = realpathSync(file);
        if (!isWithin(realBaseDir, realFilePath)) throw new Error("SKILL.md 指向技能目录之外");
        // 逐包调用 SDK，避免扫描根目录散装文件、嵌套包和其他目录符号链接。
        const loaded = loadSkillsFromDir({ dir: directory, source: "path" });
        for (const diagnostic of loaded.diagnostics) console.warn(`[skills] ${diagnostic.path ?? file}: ${diagnostic.message}`);
        const skill = loaded.skills.find((item) => item.name === entry.name && resolve(item.filePath) === file);
        if (!skill || skill.description.length > 1024) {
          console.warn(`[skills] 技能格式无效，已跳过 ${file}`);
          continue;
        }
        const body = parseFrontmatter(readFileSync(file, "utf8")).body.trim();
        if (!body) {
          console.warn(`[skills] 技能正文为空，已跳过 ${file}`);
          continue;
        }
        defs.push({ name: skill.name, description: skill.description, body });
        this.locations.set(skill.name, { filePath: file, realFilePath, baseDir: directory, realBaseDir });
      } catch (error) {
        console.warn(`[skills] 无法读取技能，已跳过 ${file}: ${String(error)}`);
      }
    }
    return defs.sort((a, b) => a.name.localeCompare(b.name));
  }

  private loadConfig(): void {
    let content: string;
    try {
      content = readFileSync(this.configFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.blockedWriteReason = `无法读取现有技能配置 ${this.configFile}: ${String(error)}`;
        console.warn(`[skills] ${this.blockedWriteReason}`);
      }
      return;
    }

    let raw: unknown;
    try {
      raw = JSON.parse(content);
    } catch {
      console.warn(`[skills] 技能配置 JSON 损坏，暂用可用技能的默认矩阵: ${this.configFile}`);
      return;
    }
    if (!isRecord(raw)) {
      console.warn(`[skills] 技能配置格式无效，暂用可用技能的默认矩阵: ${this.configFile}`);
      return;
    }
    const version = raw.version ?? 1;
    if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
      console.warn(`[skills] 技能配置版本无效，暂用可用技能的默认矩阵: ${this.configFile}`);
      return;
    }
    if (version > CONFIG_VERSION) {
      this.blockedWriteReason = `技能配置版本 ${version} 高于支持的版本 ${CONFIG_VERSION}，请升级服务后再保存`;
      console.warn(`[skills] ${this.blockedWriteReason}`);
      return;
    }
    if (!isRecord(raw.matrix)) {
      console.warn(`[skills] 技能配置格式无效，暂用可用技能的默认矩阵: ${this.configFile}`);
      return;
    }

    const known = new Set(this.defs.map((def) => def.name));
    for (const role of ROLES) {
      const list = raw.matrix[role];
      if (list === undefined) continue;
      if (!isStringList(list)) {
        console.warn(`[skills] 角色 ${role} 的技能配置损坏，暂用该角色的默认矩阵`);
        continue;
      }
      const kept = [...new Set(list.filter((name) => known.has(name)))];
      if (kept.length !== list.length) console.warn(`[skills] 角色 ${role} 的失效或重复技能已忽略`);
      this.data[role] = kept;
    }
    // 读取配置不改写原文件；用户明确保存时再一次性持久化。
  }

  private save(next: SkillMatrix): void {
    if (this.blockedWriteReason) throw new Error(this.blockedWriteReason);
    mkdirSync(dirname(this.configFile), { recursive: true });
    const temporaryFile = `${this.configFile}.${randomUUID()}.tmp`;
    let fd: number | undefined;
    try {
      fd = openSync(temporaryFile, "wx", 0o600);
      writeFileSync(fd, `${JSON.stringify({ version: CONFIG_VERSION, matrix: next }, null, 2)}\n`, "utf8");
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(temporaryFile, this.configFile);
    } catch (error) {
      if (fd !== undefined) {
        try { closeSync(fd); } catch { /* 保留原始错误 */ }
      }
      try { unlinkSync(temporaryFile); } catch { /* 文件可能尚未创建 */ }
      throw error;
    }
  }

  list(): SkillDef[] {
    return this.defs.map((def) => ({ ...def }));
  }

  get(name: string): SkillDef | undefined {
    const def = this.defs.find((item) => item.name === name);
    return def ? { ...def } : undefined;
  }

  /** 服务端会话加载时用于匹配启动时验证过的文件与目录；不会通过 list 暴露。 */
  getLocation(name: string): SkillLocation | undefined {
    const location = this.locations.get(name);
    return location ? { ...location } : undefined;
  }

  matrix(): SkillMatrix {
    return structuredClone(this.data);
  }

  defaults(): SkillMatrix {
    const known = new Set(this.defs.map((def) => def.name));
    return Object.fromEntries(ROLES.map((role) => [role, DEFAULT_SKILL_MATRIX[role].filter((name) => known.has(name))])) as SkillMatrix;
  }

  /** 先验证整个变更集，再通过同目录临时文件原子替换；失败时内存和原文件均不变。 */
  setMany(changes: readonly SkillConfigChange[]): SkillMatrix {
    if (!Array.isArray(changes)) throw new Error("changes 需为数组");
    if (changes.length === 0) return this.matrix();
    const next = this.matrix();
    const known = new Set(this.defs.map((def) => def.name));
    const seen = new Set<Role>();
    for (const change of changes) {
      if (!isRecord(change) || !ROLES.includes(change.role as Role)) throw new Error("包含未知角色");
      const role = change.role as Role;
      if (seen.has(role)) throw new Error(`角色 ${role} 重复`);
      seen.add(role);
      if (!isStringList(change.skills) || change.skills.some((name) => !known.has(name))) {
        throw new Error(`角色 ${role} 包含无效或未知技能`);
      }
      if (new Set(change.skills).size !== change.skills.length) throw new Error(`角色 ${role} 包含重复技能`);
      next[role] = [...change.skills];
    }
    this.save(next);
    this.data = next;
    return this.matrix();
  }

  /** 兼容现有调用方；多角色提交应改用 setMany。 */
  set(role: Role, skills: string[]): void {
    this.setMany([{ role, skills }]);
  }
}

export const skillConfig = new SkillConfigStore();
