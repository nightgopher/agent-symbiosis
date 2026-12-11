import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { Identity, Role, RoleToolMatrix } from "@agent-symbiosis/shared";

const execFileAsync = promisify(execFile);
const serverDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = join(serverDir, "src/index.ts");
const sessionStoreUrl = pathToFileURL(join(serverDir, "src/agent/session-store.ts")).href;
const tsxLoader = import.meta.resolve("tsx");
const aliceEast: Identity = { user: "http-alice", role: "manager", dept: "华东" };
const aliceBp: Identity = { user: "http-alice", role: "bp" };
const browserA = "ab".repeat(32);
const browserB = "cd".repeat(32);
const testSecret = "isolated-http-test-secret";
const seededMessages = [
  { role: "user", text: "请整理本周的经营重点。" },
  { role: "assistant", text: "先核对销售目标，再跟进重点事项。" },
] as const;

type Login = { token: string; identity: Identity };
type SessionList = { currentId: string; sessions: { id: string; title: string; updatedAt: string }[] };
type History = { sessionId: string; messages: { role: string; text: string }[]; busy: boolean };
type SkillMatrix = Record<Role, string[]>;
type SkillConfig = { matrix: SkillMatrix; defaults: SkillMatrix; skills: { name: string }[] };
type ToolConfig = { matrix: RoleToolMatrix; defaults: RoleToolMatrix };
type Audit = { records: { user: string; tool: string; args: Record<string, unknown> }[] };
type RequestOptions = { method?: string; token?: string; browserKey?: string | null; json?: unknown; rawBody?: string };
type RunningServer = { child: ChildProcess; port: number; stop: () => Promise<void> };

// This script is run in a separate, isolated process before the server starts.
// SessionManager persists real Pi JSONL entries without contacting a model.
const seedScript = `
  import { join } from "node:path";
  import { createHash } from "node:crypto";
  const { SessionStore } = await import(process.argv[1]);
  const seeds = JSON.parse(process.argv[2]);
  const ids = [];
  for (const { identity, messages, browserKey } of seeds) {
    const owner = createHash("sha256").update(Buffer.from(browserKey, "hex")).digest("hex");
    const store = new SessionStore({ ...identity, owner }, join(process.env.APP_DATA_DIR, "sessions"), process.cwd());
    const manager = store.manager(store.currentId());
    for (const message of messages) {
      if (message.role === "user") {
        manager.appendMessage({ role: "user", content: [{ type: "text", text: message.text }], timestamp: Date.now() });
      } else {
        manager.appendMessage({
          role: "assistant", content: [{ type: "text", text: message.text }],
          api: "openai-completions", provider: "offline-test", model: "offline-test",
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop", timestamp: Date.now(),
        });
      }
    }
    ids.push(store.currentId());
  }
  process.stdout.write(JSON.stringify(ids));
`;

async function fixture(t: TestContext, seeds: { identity: Identity; browserKey?: string; messages: readonly { role: string; text: string }[] }[] = []) {
  const root = mkdtempSync(join(tmpdir(), "agent-symbiosis-http-"));
  const dataDir = join(root, "data");
  const workDir = join(root, "work");
  const tempDir = join(root, "tmp");
  for (const dir of [dataDir, workDir, tempDir]) mkdirSync(dir, { recursive: true });

  // Deliberately do not inherit API keys, proxy settings, NODE_OPTIONS or user
  // configuration. Pi's offline mode prevents model catalog network access.
  const childEnv: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    TMPDIR: tempDir,
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_CACHE_HOME: join(root, "xdg-cache"),
    XDG_DATA_HOME: join(root, "xdg-data"),
    PI_CODING_AGENT_DIR: join(root, "pi-agent"),
    PI_OFFLINE: "1",
    AWS_EC2_METADATA_DISABLED: "true",
    GOOGLE_APPLICATION_CREDENTIALS: join(root, "no-google-credentials.json"),
    APP_DATA_DIR: dataDir,
    DEMO_TOKEN_SECRET: testSecret,
    HOST: "127.0.0.1",
    PORT: "0", // Ask the OS for a free, independent port on every start.
    WEB_DIST: join(root, "no-web-dist"),
  };
  const processes = new Set<RunningServer>();
  const tokenKeys = new Map<string, string>();
  let server: RunningServer | undefined;
  t.after(async () => {
    await Promise.all([...processes].map((running) => running.stop()));
    rmSync(root, { recursive: true, force: true });
  });

  let seededIds: string[] = [];
  if (seeds.length) {
    const { stdout } = await execFileAsync(process.execPath, [
      "--import", tsxLoader, "--input-type=module", "--eval", seedScript,
      sessionStoreUrl, JSON.stringify(seeds.map((seed) => ({ ...seed, browserKey: seed.browserKey ?? browserA }))),
    ], { cwd: workDir, env: childEnv, timeout: 15_000 });
    seededIds = JSON.parse(stdout) as string[];
    assert.equal(seededIds.length, seeds.length);
  }

  async function start() {
    const child = spawn(process.execPath, ["--import", tsxLoader, serverEntry], {
      cwd: workDir,
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let resolveClosed!: () => void;
    const closed = new Promise<void>((resolveClose) => { resolveClosed = resolveClose; });
    child.once("close", resolveClosed);
    const running: RunningServer = {
      child,
      port: 0,
      async stop() {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
        const force = setTimeout(() => child.kill("SIGKILL"), 3_000);
        force.unref();
        try { await closed; } finally { clearTimeout(force); }
      },
    };
    processes.add(running);

    running.port = await new Promise<number>((resolveReady, rejectReady) => {
      const timer = setTimeout(() => fail("timed out waiting for the server"), 15_000);
      const fail = (reason: string) => {
        clearTimeout(timer);
        rejectReady(new Error(`${reason}\n${output}`));
      };
      const collect = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-32_000);
        const match = output.match(/\[agent-symbiosis\].*http:\/\/localhost:(\d+)/);
        if (match) {
          clearTimeout(timer);
          resolveReady(Number(match[1]));
        }
      };
      child.stdout?.on("data", collect);
      child.stderr?.on("data", collect);
      child.once("error", (error) => fail(`could not start the server: ${error.message}`));
      child.once("close", (code, signal) => fail(`server exited before startup (code=${code}, signal=${signal})`));
    });
    server = running;
    const health = await request<{ ok: boolean; model: string | null }>("/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.model, null, "the isolated server must not find real model credentials");
    return running;
  }

  async function request<T = unknown>(path: string, options: RequestOptions = {}) {
    assert.ok(server, "server has not started");
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    const browserKey = options.browserKey === undefined && options.token ? tokenKeys.get(options.token) : options.browserKey;
    if (typeof browserKey === "string") headers["X-Browser-Key"] = browserKey;
    let body: string | undefined;
    if (options.json !== undefined || options.rawBody !== undefined) {
      headers["Content-Type"] = "application/json";
      body = options.rawBody ?? JSON.stringify(options.json);
    }
    const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: options.method ?? "GET", headers, body, signal: AbortSignal.timeout(5_000),
    });
    const responseBody: unknown = response.headers.get("content-type")?.includes("application/json")
      ? await response.json()
      : await response.text();
    return { status: response.status, body: responseBody as T };
  }

  async function login(identity: Identity, browserKey = browserA) {
    const result = await request<Login>("/api/login", { method: "POST", json: { ...identity, browserKey } });
    assert.equal(result.status, 200);
    assert.ok(result.body.token);
    assert.deepEqual(result.body.identity, identity);
    tokenKeys.set(result.body.token, browserKey);
    return result.body.token;
  }

  async function restart() {
    assert.ok(server);
    await server.stop();
    processes.delete(server);
    server = undefined;
    await start();
  }

  await start();
  return { dataDir, seededIds, request, login, restart };
}

test("login validates identities and protects session and configuration endpoints", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  for (const path of ["/api/me", "/api/chat/sessions", "/api/chat/history", "/api/config/tools", "/api/config/skills"]) {
    assert.equal((await f.request(path)).status, 401, path);
  }
  assert.equal((await f.request("/api/chat/sessions", { method: "POST" })).status, 401);
  assert.equal((await f.request("/api/config/skills", { method: "PUT", json: { changes: [] } })).status, 401);
  assert.equal((await f.request("/api/login", { method: "POST", rawBody: "{" })).status, 400);
  for (const identity of [
    { user: "", role: "bp" },
    { user: 42, role: "bp" },
    { user: "a".repeat(33), role: "bp" },
    { user: "http-user", role: "unknown" },
    { user: "http-user", role: "manager" },
    { user: "http-user", role: "manager", dept: "unknown" },
  ]) {
    assert.equal((await f.request("/api/login", { method: "POST", json: identity })).status, 400);
  }
  const login = await f.request<Login>("/api/login", { method: "POST", json: { user: "  http-alice  ", role: "manager", dept: "华东" } });
  assert.equal(login.status, 200);
  assert.deepEqual(login.body.identity, aliceEast);
  const me = await f.request<{ identity: Identity }>("/api/me", { token: login.body.token });
  assert.equal(me.status, 200);
  assert.deepEqual(me.body.identity, aliceEast);
  assert.equal((await f.request("/api/me", { token: `${login.body.token}invalid` })).status, 401);
});

test("browser ownership protects history on re-login and restart, while legacy tokens and clients stay isolated", { timeout: 40_000 }, async (t) => {
  const f = await fixture(t, [{ identity: aliceEast, messages: seededMessages }]);
  const tokenA = await f.login(aliceEast, browserA);
  const tokenB = await f.login(aliceEast, browserB);
  const ownerA = createHash("sha256").update(Buffer.from(browserA, "hex")).digest("hex");
  const claims = JSON.parse(Buffer.from(tokenA.split(".")[0]!, "base64url").toString()) as Record<string, unknown>;
  assert.equal(claims.owner, ownerA);
  assert.ok(!JSON.stringify(claims).includes(browserA));
  const me = await f.request<{ identity: Record<string, unknown> }>("/api/me", { token: tokenA });
  assert.deepEqual(me.body.identity, aliceEast);
  assert.ok(!JSON.stringify(me.body).includes(ownerA));
  assert.ok(!JSON.stringify(me.body).includes(browserA));
  const idA = f.seededIds[0]!;
  // A copied token is useless without the original browser key, on every protected endpoint.
  for (const path of ["/api/me", "/api/chat/sessions", "/api/chat/history", "/api/audit", "/api/config/tools", "/api/panel/summary"]) {
    assert.equal((await f.request(path, { token: tokenA, browserKey: null })).status, 401, path);
    assert.equal((await f.request(path, { token: tokenA, browserKey: browserB })).status, 401, path);
  }
  assert.equal((await f.request("/api/chat", { method: "POST", token: tokenA, browserKey: browserB, json: { message: "not authorized" } })).status, 401);
  const listB = await f.request<SessionList>("/api/chat/sessions", { token: tokenB });
  assert.notEqual(listB.body.currentId, idA);
  assert.equal((await f.request(`/api/chat/history?sessionId=${idA}`, { token: tokenB })).status, 404);
  assert.equal((await f.request(`/api/chat/sessions/${idA}/select`, { method: "POST", token: tokenB })).status, 404);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token: tokenB })).body.messages, []);
  const relogin = await f.login(aliceEast, browserA);
  assert.equal((await f.request<SessionList>("/api/chat/sessions", { token: relogin })).body.currentId, idA);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token: relogin })).body.messages, seededMessages);
  await f.restart();
  const afterRestart = await f.login(aliceEast, browserA);
  assert.equal((await f.request<SessionList>("/api/chat/sessions", { token: afterRestart })).body.currentId, idA);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token: afterRestart })).body.messages, seededMessages);
  assert.equal((await f.request(`/api/chat/history?sessionId=${idA}`, { token: await f.login(aliceEast, browserB) })).status, 404);

  // An attacker cannot replace the signed owner, and even correctly signed pre-upgrade tokens fail closed.
  const signed = (payload: unknown) => {
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${encoded}.${createHmac("sha256", testSecret).update(encoded).digest("base64url")}`;
  };
  const forgedPayload = Buffer.from(JSON.stringify({ ...claims, owner: "0".repeat(64) })).toString("base64url");
  const forged = `${forgedPayload}.${tokenA.split(".")[1]}`;
  for (const token of [forged, signed(aliceEast), signed({ ...aliceEast, owner: "" }), `${tokenA}.extra`]) {
    assert.equal((await f.request("/api/me", { token, browserKey: browserA })).status, 401);
    assert.equal((await f.request("/api/chat/sessions", { token, browserKey: browserA })).status, 401);
  }
  for (const browserKey of [null, "", "a".repeat(63), "g".repeat(64), 42]) {
    assert.equal((await f.request("/api/login", { method: "POST", json: { ...aliceEast, browserKey } })).status, 400);
  }
  const legacy1 = await f.request<Login>("/api/login", { method: "POST", json: aliceEast });
  const legacy2 = await f.request<Login>("/api/login", { method: "POST", json: aliceEast });
  assert.equal(legacy1.status, 200);
  assert.equal(legacy2.status, 200);
  assert.deepEqual(legacy1.body.identity, aliceEast);
  // A legacy bearer works for old clients only; a new browser cannot be tricked into its space via demo-token.
  assert.equal((await f.request("/api/me", { token: legacy1.body.token, browserKey: browserA })).status, 401);
  assert.equal((await f.request("/api/chat/sessions", { token: legacy1.body.token, browserKey: browserB })).status, 401);
  assert.equal((await f.request("/api/me", { token: legacy1.body.token, browserKey: "" })).status, 401);
  const legacyId1 = (await f.request<SessionList>("/api/chat/sessions", { token: legacy1.body.token })).body.currentId;
  const legacyId2 = (await f.request<SessionList>("/api/chat/sessions", { token: legacy2.body.token })).body.currentId;
  assert.notEqual(legacyId1, legacyId2);
  assert.notEqual(legacyId1, idA);
  assert.equal((await f.request(`/api/chat/history?sessionId=${legacyId1}`, { token: legacy2.body.token })).status, 404);
  assert.equal((await f.request(`/api/chat/history?sessionId=${idA}`, { token: legacy1.body.token })).status, 404);
});

test("audit records are scoped to the browser and identity without exposing browser secrets", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  const who: Identity = { user: "same-audit-user", role: "bp" };
  const tokenA = await f.login(who, browserA);
  const tokenB = await f.login(who, browserB);
  const before = await f.request<ToolConfig>("/api/config/tools", { token: tokenA });
  const tools = before.body.matrix.manager.includes("daily_sales")
    ? before.body.matrix.manager.filter((tool) => tool !== "daily_sales")
    : [...before.body.matrix.manager, "daily_sales" as const];
  assert.equal((await f.request("/api/config/tools", { method: "PUT", token: tokenA, json: { changes: [{ role: "manager", tools }] } })).status, 200);
  const own = await f.request<Audit>("/api/audit", { token: tokenA });
  assert.equal(own.body.records.length, 1);
  assert.equal(own.body.records[0]?.tool, "config.tools");
  assert.deepEqual((await f.request<Audit>("/api/audit", { token: tokenB })).body.records, []);
  assert.deepEqual((await f.request<Audit>("/api/audit", { token: await f.login(who, browserA) })).body.records, own.body.records);
  const owner = createHash("sha256").update(Buffer.from(browserA, "hex")).digest("hex");
  assert.ok(!JSON.stringify(own.body).includes(owner));
  assert.ok(!JSON.stringify(own.body).includes(browserA));
  let auditText = "";
  for (let attempt = 0; attempt < 100; attempt++) {
    auditText = await readFile(join(f.dataDir, "audit.jsonl"), "utf8").catch(() => "");
    if (auditText.includes("config.tools")) break;
    await delay(20);
  }
  assert.equal(JSON.parse(auditText.trim()).owner, owner);
  assert.ok(!auditText.includes(browserA));
});

test("session list, creation, selection and history restore seeded messages over HTTP", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t, [{ identity: aliceEast, messages: seededMessages }]);
  const token = await f.login(aliceEast);
  const seededId = f.seededIds[0]!;
  const initial = await f.request<SessionList>("/api/chat/sessions", { token });
  assert.equal(initial.status, 200);
  assert.equal(initial.body.currentId, seededId);
  assert.deepEqual(initial.body.sessions.map((session) => session.id), [seededId]);
  assert.equal(initial.body.sessions[0]?.title, seededMessages[0].text);
  const history = await f.request<History>("/api/chat/history", { token });
  assert.equal(history.status, 200);
  assert.deepEqual(history.body, { sessionId: seededId, messages: seededMessages, busy: false });

  const created = await f.request<{ id: string }>("/api/chat/sessions", { method: "POST", token });
  assert.equal(created.status, 200);
  const emptyId = created.body.id;
  assert.notEqual(emptyId, seededId);
  const list = await f.request<SessionList>("/api/chat/sessions", { token });
  assert.equal(list.body.currentId, emptyId);
  assert.deepEqual(new Set(list.body.sessions.map((session) => session.id)), new Set([seededId, emptyId]));
  assert.equal(list.body.sessions.find((session) => session.id === emptyId)?.title, "新会话");
  const empty = await f.request<History>("/api/chat/history", { token });
  assert.deepEqual(empty.body, { sessionId: emptyId, messages: [], busy: false });
  const selected = await f.request<{ id: string }>(`/api/chat/sessions/${seededId}/select`, { method: "POST", token });
  assert.equal(selected.status, 200);
  assert.equal(selected.body.id, seededId);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, seededMessages);
  assert.deepEqual((await f.request<History>(`/api/chat/history?sessionId=${emptyId}`, { token })).body.messages, []);
  assert.equal((await f.request<SessionList>("/api/chat/sessions", { token })).body.currentId, seededId);

  await f.restart();
  assert.equal((await f.request<SessionList>("/api/chat/sessions", { token })).body.currentId, seededId);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, seededMessages);
  assert.deepEqual((await f.request<History>(`/api/chat/history?sessionId=${emptyId}`, { token })).body.messages, []);
});

test("an empty selected session survives a server process restart", { timeout: 40_000 }, async (t) => {
  const f = await fixture(t);
  const token = await f.login(aliceEast);
  const initial = await f.request<SessionList>("/api/chat/sessions", { token });
  const created = await f.request<{ id: string }>("/api/chat/sessions", { method: "POST", token });
  assert.equal(created.status, 200);
  assert.notEqual(created.body.id, initial.body.currentId);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, []);

  await f.restart();
  const list = await f.request<SessionList>("/api/chat/sessions", { token });
  assert.equal(list.status, 200);
  assert.equal(list.body.currentId, created.body.id);
  assert.deepEqual(new Set(list.body.sessions.map((session) => session.id)), new Set([initial.body.currentId, created.body.id]));
  const history = await f.request<History>("/api/chat/history", { token });
  assert.equal(history.status, 200);
  assert.deepEqual(history.body, { sessionId: created.body.id, messages: [], busy: false });
  assert.equal((await f.request(`/api/chat/sessions/${initial.body.currentId}/select`, { method: "POST", token })).status, 200);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, []);
});

test("session access is isolated by username, role and department", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t, [
    { identity: aliceEast, messages: seededMessages },
    { identity: aliceBp, messages: seededMessages },
  ]);
  const identities: Identity[] = [
    aliceEast,
    { user: "http-bob", role: "manager", dept: "华东" },
    { user: "http-alice", role: "manager", dept: "华南" },
    aliceBp,
    { user: "http-alice", role: "gm" },
  ];
  const actors = await Promise.all(identities.map(async (identity) => {
    const token = await f.login(identity);
    const list = await f.request<SessionList>("/api/chat/sessions", { token });
    assert.equal(list.status, 200);
    assert.equal(list.body.sessions.length, 1);
    return { token, id: list.body.currentId };
  }));
  assert.equal(actors[0]!.id, f.seededIds[0]);
  assert.equal(actors[3]!.id, f.seededIds[1]);
  assert.equal(new Set(actors.map((actor) => actor.id)).size, actors.length);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token: actors[0]!.token })).body.messages, seededMessages);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token: actors[3]!.token })).body.messages, seededMessages);

  // Each pair differs in exactly the identity dimension being tested.
  for (const [left, right] of [[0, 1], [0, 2], [3, 4]] as const) {
    const first = actors[left]!;
    const second = actors[right]!;
    for (const [owner, other] of [[first, second], [second, first]] as const) {
      const list = await f.request<SessionList>("/api/chat/sessions", { token: other.token });
      assert.ok(!list.body.sessions.some((session) => session.id === owner.id));
      assert.equal((await f.request(`/api/chat/history?sessionId=${owner.id}`, { token: other.token })).status, 404);
      assert.equal((await f.request(`/api/chat/sessions/${owner.id}/select`, { method: "POST", token: other.token })).status, 404);
      assert.equal((await f.request<SessionList>("/api/chat/sessions", { token: other.token })).body.currentId, other.id);
    }
  }
});

test("invalid and nonexistent session IDs cannot be selected or read", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t, [{ identity: aliceEast, messages: seededMessages }]);
  const token = await f.login(aliceEast);
  const originalId = f.seededIds[0]!;
  for (const id of ["not-a-uuid", "../outside", `${originalId}.jsonl`, randomUUID()]) {
    assert.equal((await f.request(`/api/chat/history?sessionId=${encodeURIComponent(id)}`, { token })).status, 404, id);
    assert.equal((await f.request(`/api/chat/sessions/${encodeURIComponent(id)}/select`, { method: "POST", token })).status, 404, id);
  }
  assert.equal((await f.request("/api/chat/history?sessionId=", { token })).status, 404);
  assert.equal((await f.request<SessionList>("/api/chat/sessions", { token })).body.currentId, originalId);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, seededMessages);
});

test("only bp can view or change skills; invalid changes are atomic and configurations survive restart", { timeout: 40_000 }, async (t) => {
  const f = await fixture(t);
  const bp = await f.login({ user: "http-config-bp", role: "bp" });
  const manager = await f.login({ user: "http-config-manager", role: "manager", dept: "华东" });
  const gm = await f.login({ user: "http-config-gm", role: "gm" });
  const initialSkills = await f.request<SkillConfig>("/api/config/skills", { token: bp });
  assert.equal(initialSkills.status, 200);
  const knownSkill = initialSkills.body.skills[0]?.name;
  assert.ok(knownSkill, "the project must provide at least one valid skill");
  const initialMatrix = initialSkills.body.matrix;
  const validChange = { changes: [{ role: "manager", skills: [knownSkill] }] };
  for (const token of [manager, gm]) {
    const denied = await f.request<{ error: string; skills?: unknown }>("/api/config/skills", { token });
    assert.equal(denied.status, 403);
    assert.equal(typeof denied.body.error, "string");
    assert.equal(denied.body.skills, undefined);
    assert.equal((await f.request("/api/config/skills", { method: "PUT", token, json: validChange })).status, 403);
  }

  const invalidChanges = [
    {},
    { changes: [] },
    { changes: [{ role: "unknown", skills: [knownSkill] }] },
    { changes: [{ role: "manager", skills: "not-an-array" }] },
    { changes: [{ role: "manager", skills: ["http-test-no-such-skill"] }] },
    { changes: [{ role: "manager", skills: [knownSkill, knownSkill] }] },
    { changes: [{ role: "manager", skills: [] }, { role: "manager", skills: [knownSkill] }] },
    { changes: [{ role: "manager", skills: [] }, { role: "gm", skills: ["http-test-no-such-skill"] }] },
  ];
  for (const json of invalidChanges) {
    assert.equal((await f.request("/api/config/skills", { method: "PUT", token: bp, json })).status, 400);
    assert.deepEqual((await f.request<SkillConfig>("/api/config/skills", { token: bp })).body.matrix, initialMatrix);
  }
  assert.deepEqual((await f.request<Audit>("/api/audit", { token: bp })).body.records, []);

  const managerSkills = initialMatrix.manager.length ? [] : [knownSkill];
  const gmSkills = initialMatrix.gm.length ? [] : [knownSkill];
  const skillsUpdate = await f.request<{ ok: boolean; matrix: SkillMatrix }>("/api/config/skills", {
    method: "PUT", token: bp,
    json: { changes: [{ role: "manager", skills: managerSkills }, { role: "gm", skills: gmSkills }] },
  });
  assert.equal(skillsUpdate.status, 200);
  assert.equal(skillsUpdate.body.ok, true);
  assert.deepEqual(skillsUpdate.body.matrix, { ...initialMatrix, manager: managerSkills, gm: gmSkills });

  const initialTools = await f.request<ToolConfig>("/api/config/tools", { token: bp });
  assert.equal(initialTools.status, 200);
  const managerTools = initialTools.body.matrix.manager.includes("daily_sales")
    ? initialTools.body.matrix.manager.filter((tool) => tool !== "daily_sales")
    : [...initialTools.body.matrix.manager, "daily_sales" as const];
  const toolsUpdate = await f.request<{ ok: boolean; matrix: RoleToolMatrix }>("/api/config/tools", {
    method: "PUT", token: bp, json: { changes: [{ role: "manager", tools: managerTools }] },
  });
  assert.equal(toolsUpdate.status, 200);
  assert.equal(toolsUpdate.body.ok, true);
  assert.deepEqual(toolsUpdate.body.matrix, { ...initialTools.body.matrix, manager: managerTools });
  const me = await f.request<{ tools: string[]; skills: string[] }>("/api/me", { token: manager });
  assert.deepEqual(me.body.tools, managerTools);
  assert.deepEqual(me.body.skills, managerSkills);
  const audit = await f.request<Audit>("/api/audit", { token: bp });
  assert.deepEqual(audit.body.records.map((record) => record.tool).sort(), ["config.skills", "config.skills", "config.tools"]);
  assert.ok(audit.body.records.every((record) => record.user === "http-config-bp"));

  // Audit appends are asynchronous; wait for the isolated file before stopping.
  let auditText = "";
  for (let attempt = 0; attempt < 100; attempt++) {
    auditText = await readFile(join(f.dataDir, "audit.jsonl"), "utf8").catch(() => "");
    if (auditText.trim().split("\n").filter(Boolean).length >= 3) break;
    await delay(20);
  }
  const persistedAudit = auditText.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { tool: string });
  assert.deepEqual(persistedAudit.map((record) => record.tool).sort(), ["config.skills", "config.skills", "config.tools"]);

  await f.restart();
  assert.deepEqual((await f.request<SkillConfig>("/api/config/skills", { token: bp })).body.matrix, skillsUpdate.body.matrix);
  assert.deepEqual((await f.request<ToolConfig>("/api/config/tools", { token: bp })).body.matrix, toolsUpdate.body.matrix);
  const restoredMe = await f.request<{ tools: string[]; skills: string[] }>("/api/me", { token: manager });
  assert.deepEqual(restoredMe.body.tools, managerTools);
  assert.deepEqual(restoredMe.body.skills, managerSkills);
});
