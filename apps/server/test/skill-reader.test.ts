import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Identity, Role } from "@agent-symbiosis/shared";
import { createSyntheticSourceInfo, type Skill, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createSkillReader } from "../src/agent/skill-reader.ts";
import { skillConfig } from "../src/skills.ts";

const identity: Identity = { user: "test", role: "manager", dept: "华东" };
const originalMatrix = skillConfig.matrix;
let matrix: Record<Role, string[]>;
let dir: string;
let enabledDir: string;
let disabledDir: string;
let skills: Skill[];

function skill(name: string, baseDir: string): Skill {
  const filePath = join(baseDir, "SKILL.md");
  return {
    name,
    description: `${name} description`,
    filePath,
    baseDir,
    sourceInfo: createSyntheticSourceInfo(filePath, { source: "test" }),
    disableModelInvocation: false,
  };
}

async function read(tool: ToolDefinition, args: unknown, cwd = dir) {
  const context = { cwd } as Parameters<ToolDefinition["execute"]>[4];
  const response = await tool.execute("test-call", args, undefined, undefined, context);
  const block = response.content[0];
  assert.equal(block?.type, "text");
  if (!block || block.type !== "text") throw new Error("Expected text result");
  return { text: block.text, isError: response.isError === true };
}

describe("createSkillReader", () => {
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), "skill-reader-test-")));
    enabledDir = join(dir, "skills", "daily-three-signals");
    disabledDir = join(dir, "skills", "macro-prior");
    await mkdir(join(enabledDir, "references"), { recursive: true });
    await mkdir(disabledDir, { recursive: true });
    await writeFile(join(enabledDir, "SKILL.md"), "---\nname: daily-three-signals\n---\n技能正文");
    await writeFile(join(enabledDir, "references", "guide.txt"), "alpha\nbeta\n第三行\ndelta");
    await writeFile(join(disabledDir, "SKILL.md"), "DISABLED_SECRET");
    await writeFile(join(dir, "secret.txt"), "OUTSIDE_SECRET");
    skills = [skill("daily-three-signals", enabledDir), skill("macro-prior", disabledDir)];
    matrix = { bp: [], manager: ["daily-three-signals"], gm: [] };
    skillConfig.matrix = () => structuredClone(matrix);
  });

  afterEach(async () => {
    skillConfig.matrix = originalMatrix;
    await rm(dir, { recursive: true, force: true });
  });

  it("reads an enabled SKILL.md and text resources with 1-based pagination", async () => {
    const tool = createSkillReader(identity, skills);
    assert.equal(tool.name, "read");
    const body = await read(tool, { path: skills[0]!.filePath });
    assert.equal(body.isError, false);
    assert.match(body.text, /技能正文/);

    const reference = join(enabledDir, "references", "guide.txt");
    const page = await read(tool, { path: relative(dir, reference), offset: 2, limit: 2 });
    assert.equal(page.isError, false);
    assert.match(page.text, /^beta\n第三行\n/);
    assert.match(page.text, /offset=4/);
    assert.equal((await read(tool, { path: reference, offset: 4 })).text, "delta");
  });

  it("checks the role matrix on every call and again before returning content", async () => {
    const tool = createSkillReader(identity, skills);
    const first = skills[0]!.filePath;
    const second = skills[1]!.filePath;
    assert.equal((await read(tool, { path: first })).isError, false);
    assert.equal((await read(tool, { path: second })).isError, true);
    matrix.manager = ["macro-prior"];
    assert.equal((await read(tool, { path: first })).isError, true);
    assert.equal((await read(tool, { path: second })).text, "DISABLED_SECRET");

    let calls = 0;
    skillConfig.matrix = () => {
      calls++;
      return { bp: [], manager: calls === 1 ? ["macro-prior"] : [], gm: [] };
    };
    const revoked = await read(tool, { path: second });
    assert.equal(revoked.isError, true);
    assert.doesNotMatch(revoked.text, /DISABLED_SECRET/);
    assert.equal(calls, 2);
  });

  it("rejects outside paths, prefix collisions, traversal and symlink escapes", async () => {
    const sibling = `${enabledDir}-other`;
    await mkdir(sibling);
    await writeFile(join(sibling, "secret.txt"), "SIBLING_SECRET");
    await symlink(join(dir, "secret.txt"), join(enabledDir, "link.txt"));
    await symlink(dir, join(enabledDir, "outside-dir"));
    await symlink(skills[1]!.filePath, join(enabledDir, "other-skill.md"));
    const tool = createSkillReader(identity, skills);
    const paths = [
      join(dir, "secret.txt"),
      join(sibling, "secret.txt"),
      join(enabledDir, "..", "..", "secret.txt"),
      join(enabledDir, "link.txt"),
      join(enabledDir, "outside-dir", "secret.txt"),
      join(enabledDir, "other-skill.md"),
      skills[1]!.filePath,
    ];
    for (const path of paths) {
      const output = await read(tool, { path });
      assert.equal(output.isError, true, path);
      assert.doesNotMatch(output.text, /OUTSIDE_SECRET|SIBLING_SECRET|DISABLED_SECRET/);
      assert.ok(!output.text.includes(dir));
    }
    matrix.manager.push("macro-prior");
    assert.equal((await read(tool, { path: join(enabledDir, "other-skill.md") })).isError, true);
  });

  it("does not grant access when a skill root symlink is replaced", async () => {
    const alias = join(dir, "alias");
    await symlink(enabledDir, alias);
    const tool = createSkillReader(identity, [skill("daily-three-signals", alias)]);
    assert.equal((await read(tool, { path: join(alias, "SKILL.md") })).isError, false);
    await unlink(alias);
    await symlink(disabledDir, alias);
    const output = await read(tool, { path: join(alias, "SKILL.md") });
    assert.equal(output.isError, true);
    assert.doesNotMatch(output.text, /DISABLED_SECRET/);
  });

  it("respects the most specific skill when enabled and disabled roots overlap", async () => {
    const nested = join(enabledDir, "nested-skill");
    await mkdir(nested);
    await writeFile(join(nested, "SKILL.md"), "NESTED_SECRET");
    const tool = createSkillReader(identity, [skills[0]!, skill("nested-skill", nested)]);
    assert.equal((await read(tool, { path: join(nested, "SKILL.md") })).isError, true);
    matrix.manager = ["nested-skill"];
    assert.equal((await read(tool, { path: join(nested, "SKILL.md") })).text, "NESTED_SECRET");
    assert.equal((await read(tool, { path: skills[0]!.filePath })).isError, true);
  });

  it("enforces file size, text format, file type and range limits", async () => {
    const oversized = join(enabledDir, "too-large.txt");
    const binary = join(enabledDir, "binary.dat");
    const invalidUtf8 = join(enabledDir, "invalid.txt");
    await writeFile(oversized, Buffer.alloc(128 * 1024 + 1, 0x61));
    await writeFile(binary, Buffer.from([0x61, 0, 0x62]));
    await writeFile(invalidUtf8, Buffer.from([0xff, 0xfe]));
    const tool = createSkillReader(identity, skills);
    assert.match((await read(tool, { path: oversized })).text, /128 KiB/);
    for (const path of [binary, invalidUtf8, enabledDir, join(enabledDir, "missing.txt")]) {
      assert.equal((await read(tool, { path })).isError, true);
    }
    for (const args of [
      { path: skills[0]!.filePath, offset: 0 },
      { path: skills[0]!.filePath, offset: 1.5 },
      { path: skills[0]!.filePath, limit: -1 },
      { path: skills[0]!.filePath, limit: Number.MAX_SAFE_INTEGER + 1 },
      { path: skills[0]!.filePath, offset: 999 },
      { path: "" },
      null,
    ]) assert.equal((await read(tool, args)).isError, true);
  });

  it("bounds total output and provides useful continuation for long resources", async () => {
    const manyLines = join(enabledDir, "many.txt");
    const byteLimited = join(enabledDir, "byte-limited.txt");
    const longLine = join(enabledDir, "long-line.txt");
    const lines = Array.from({ length: 4_000 }, (_, i) => `line-${String(i).padStart(4, "0")}`);
    const wideLines = Array.from({ length: 1_000 }, (_, i) => `${i}:${"文".repeat(30)}`);
    await writeFile(manyLines, lines.join("\n"));
    await writeFile(byteLimited, wideLines.join("\n"));
    await writeFile(longLine, `${"中".repeat(15_000)}\nnext line`);
    const tool = createSkillReader(identity, skills);
    const first = await read(tool, { path: manyLines });
    assert.equal(first.isError, false);
    assert.ok(Buffer.byteLength(first.text) <= 32 * 1024);
    assert.match(first.text, /offset=2001/);
    assert.match((await read(tool, { path: manyLines, offset: 2001 })).text, /line-3999/);

    const bytePage = await read(tool, { path: byteLimited });
    assert.ok(Buffer.byteLength(bytePage.text) <= 32 * 1024);
    const next = Number(bytePage.text.match(/offset=(\d+)/)?.[1]);
    assert.ok(next > 1 && next <= wideLines.length);
    const nextPage = await read(tool, { path: byteLimited, offset: next });
    assert.ok(nextPage.text.startsWith(wideLines[next - 1]!));

    const long = await read(tool, { path: longLine });
    assert.equal(long.isError, false);
    assert.ok(Buffer.byteLength(long.text) <= 32 * 1024);
    assert.doesNotMatch(long.text, /\uFFFD/);
    assert.match(long.text, /第 1 行过长/);
    assert.match(long.text, /offset=2/);
    assert.equal((await read(tool, { path: longLine, offset: 2 })).text, "next line");
  });

  it("reads scripts as text without executing them", async () => {
    const script = join(enabledDir, "script.sh");
    const marker = join(dir, "executed");
    await writeFile(script, `#!/bin/sh\nprintf executed > '${marker}'\n`);
    const output = await read(createSkillReader(identity, skills), { path: script });
    assert.equal(output.isError, false);
    assert.match(output.text, /^#!\/bin\/sh/);
    await assert.rejects(() => realpath(marker), { code: "ENOENT" });
  });

  it("notifies only after successful reads of registered SKILL.md files", async () => {
    const events: string[] = [];
    const tool = createSkillReader(identity, skills, (name) => events.push(name));
    await read(tool, { path: join(enabledDir, "references", "guide.txt") });
    await read(tool, { path: skills[1]!.filePath });
    await read(tool, { path: skills[0]!.filePath, offset: 999 });
    assert.deepEqual(events, []);
    await read(tool, { path: skills[0]!.filePath });
    assert.deepEqual(events, ["daily-three-signals"]);
    matrix.manager = [];
    await read(tool, { path: skills[0]!.filePath });
    assert.deepEqual(events, ["daily-three-signals"]);

    matrix.manager = ["daily-three-signals"];
    const failingCallback = createSkillReader(identity, skills, () => { throw new Error("callback failed"); });
    assert.equal((await read(failingCallback, { path: skills[0]!.filePath })).isError, false);
    const rejectingCallback = createSkillReader(identity, skills, async () => { throw new Error("callback rejected"); });
    assert.equal((await read(rejectingCallback, { path: skills[0]!.filePath })).isError, false);
  });
});
