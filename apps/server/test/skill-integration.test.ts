import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// 此文件由 node:test 作为独立进程执行；所有会读取配置的模块都在设置环境变量后导入。
test("center session exposes Pi's native skill index only for enabled skills", async () => {
  const temp = await mkdtemp(join(tmpdir(), "skill-session-test-"));
  const previous = {
    APP_DATA_DIR: process.env.APP_DATA_DIR,
    PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
    PI_OFFLINE: process.env.PI_OFFLINE,
  };
  process.env.APP_DATA_DIR = join(temp, "data");
  process.env.PI_CODING_AGENT_DIR = join(temp, "pi");
  process.env.PI_OFFLINE = "1";
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  try {
    const [{ SessionManager }, { AuditLog }, { createCenterSession }, { skillConfig }] = await Promise.all([
      import("@earendil-works/pi-coding-agent"),
      import("../src/audit.ts"),
      import("../src/agent/session.ts"),
      import("../src/skills.ts"),
    ]);
    const identity = { user: "skill-integration-test", role: "manager" as const, dept: "华东" };
    const enabledName = "daily-three-signals";
    const def = skillConfig.get(enabledName);
    assert.ok(def, "the repository skill must be available");
    skillConfig.set("manager", [enabledName]);

    const enabled = await createCenterSession(identity, new AuditLog(), SessionManager.inMemory(projectRoot));
    try {
      const prompt = enabled.session.systemPrompt;
      assert.match(prompt, /<available_skills>/);
      assert.ok(prompt.includes(`<name>${enabledName}</name>`));
      assert.ok(prompt.includes(`<location>${join(projectRoot, "skills", enabledName, "SKILL.md")}</location>`));
      assert.ok(!prompt.includes(def.body), "skill body must be loaded on demand");
      assert.ok(enabled.session.getActiveToolNames().includes("read"));
      assert.ok(!enabled.session.getActiveToolNames().includes("bash"));
      assert.equal(enabled.session.autoCompactionEnabled, true);
    } finally {
      enabled.dispose();
    }

    skillConfig.set("manager", []);
    const disabled = await createCenterSession(identity, new AuditLog(), SessionManager.inMemory(projectRoot));
    try {
      assert.ok(!disabled.session.systemPrompt.includes("<available_skills>"));
      assert.ok(!disabled.session.systemPrompt.includes(`<name>${enabledName}</name>`));
      assert.ok(!disabled.session.getActiveToolNames().includes("read"));
    } finally {
      disabled.dispose();
    }
  } finally {
    for (const key of Object.keys(previous) as (keyof typeof previous)[]) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(temp, { recursive: true, force: true });
  }
});
