import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { ChatEvent, Identity, RoleToolMatrix } from "@agent-symbiosis/shared";

const serverDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverEntry = join(serverDir, "src/index.ts");
const tsxLoader = import.meta.resolve("tsx");
const providerId = "offline-sse-test-provider";
const modelId = "offline-sse-test-model";
const fakeKey = "fake-offline-sse-test-key";
const browserA = "12".repeat(32);
const browserB = "34".repeat(32);
const identity: Identity = { user: "offline-sse-manager", role: "manager", dept: "华东" };
const bpIdentity: Identity = { user: "offline-sse-bp", role: "bp" };

type Message = { role: string; text: string };
type History = { sessionId: string; messages: Message[]; busy: boolean };
type SessionList = { currentId: string; sessions: { id: string }[] };
type ProviderRequest = {
  model: string;
  stream: boolean;
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
};
type Reply = { chunks: string[]; gate?: Deferred<void> } | { failure: true };
type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };

function deferred<T>(): Deferred<T> {
  let resolvePromise!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { resolvePromise = resolve; });
  return { promise, resolve: resolvePromise };
}

async function within<T>(promise: Promise<T>, label: string, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Pi's models.md documents models.json with an OpenAI-compatible local URL and
// dummy apiKey. The provider below speaks that real HTTP streaming protocol.
async function fixture(t: TestContext, options: { holdSessionInit?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "agent-symbiosis-chat-sse-"));
  const dataDir = join(root, "data");
  const piDir = join(root, "pi-agent");
  const workDir = join(root, "work");
  for (const dir of [dataDir, piDir, workDir]) mkdirSync(dir, { recursive: true });

  const replies: Reply[] = [];
  const requests: ProviderRequest[] = [];
  const providerErrors: string[] = [];
  const gates = new Set<Deferred<void>>();
  const tokenKeys = new Map<string, string>();
  const initStarted = deferred<void>();
  const initAbort = deferred<void>();
  let child: ChildProcess | undefined;
  let childClosed: Promise<void> | undefined;
  let appPort = 0;
  let output = "";
  let mock: Server | undefined;

  t.after(async () => {
    for (const gate of gates) gate.resolve();
    await stop();
    if (mock?.listening) {
      mock.closeAllConnections();
      await new Promise<void>((resolveClose, rejectClose) => mock!.close((err) => err ? rejectClose(err) : resolveClose()));
    }
    rmSync(root, { recursive: true, force: true });
  });

  mock = createServer(async (req, res) => {
    try {
      const buffers: Buffer[] = [];
      for await (const chunk of req) buffers.push(Buffer.from(chunk));
      const payload = JSON.parse(Buffer.concat(buffers).toString("utf8")) as ProviderRequest;
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") throw new Error(`unexpected provider request: ${req.method} ${req.url}`);
      if (payload.model !== modelId || payload.stream !== true) throw new Error("provider received an unexpected model or a non-streaming request");
      if (req.headers.authorization !== `Bearer ${fakeKey}`) throw new Error("provider did not receive the explicitly fake key");
      requests.push(payload);
      const reply = replies.shift();
      if (!reply) throw new Error("provider received an unplanned request");
      if ("failure" in reply) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "deliberate offline test failure", type: "invalid_request_error" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const writeChunk = (delta: Record<string, unknown>, finishReason: string | null) => {
        res.write(`data: ${JSON.stringify({
          id: "offline-chat-completion", object: "chat.completion.chunk", created: 0, model: modelId,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        })}\n\n`);
      };
      for (const [index, text] of reply.chunks.entries()) {
        writeChunk({ ...(index === 0 ? { role: "assistant" } : {}), content: text }, null);
        if (index === 0 && reply.gate) await reply.gate.promise;
      }
      writeChunk({}, "stop");
      res.end("data: [DONE]\n\n");
    } catch (error) {
      providerErrors.push(String(error));
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "offline mock setup failed" } }));
    }
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    mock!.once("error", rejectListen);
    mock!.listen(0, "127.0.0.1", resolveListen);
  });
  const address = mock.address();
  assert.ok(address && typeof address !== "string");
  const mockPort = address.port;

  writeFileSync(join(piDir, "models.json"), JSON.stringify({
    providers: {
      [providerId]: {
        baseUrl: `http://127.0.0.1:${mockPort}/v1`, api: "openai-completions", apiKey: fakeKey,
        models: [{ id: modelId, name: "Offline SSE test model", contextWindow: 128_000, maxTokens: 128 }],
      },
    },
  }));
  writeFileSync(join(piDir, "settings.json"), JSON.stringify({ retry: { enabled: false }, cacheWarming: "off" }));

  // Keep the original home-related environment values unchanged, but do not
  // inherit credentials, proxies, SDK overrides, or other user configuration.
  const preservedNames = ["PATH", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "SYSTEMROOT", "WINDIR"];
  const childEnv: NodeJS.ProcessEnv = {};
  for (const name of preservedNames) {
    const value = process.env[name];
    if (value !== undefined) childEnv[name] = value;
  }
  Object.assign(childEnv, {
    APP_DATA_DIR: dataDir,
    PI_CODING_AGENT_DIR: piDir,
    PI_OFFLINE: "1",
    XDG_CONFIG_HOME: join(root, "xdg-config"),
    XDG_CACHE_HOME: join(root, "xdg-cache"),
    XDG_DATA_HOME: join(root, "xdg-data"),
    // Pi checks ADC availability for built-in providers even when our fake
    // model is selected. Point that check at a nonexistent temporary path.
    GOOGLE_APPLICATION_CREDENTIALS: join(root, "no-google-credentials.json"),
    AWS_EC2_METADATA_DISABLED: "true",
    DEMO_TOKEN_SECRET: "fake-offline-sse-test-secret",
    HOST: "127.0.0.1",
    PORT: "0",
    MODEL: `${providerId}/${modelId}`,
    THINKING_LEVEL: "off",
    WEB_DIST: join(root, "no-web-dist"),
  });

  // Fail closed if the child attempts any TCP connection besides the mock.
  // A data URL avoids creating or modifying any extra project files.
  const guard = `
    import net from "node:net";
    import { syncBuiltinESMExports } from "node:module";
    const connect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function (...args) {
      const options = Array.isArray(args[0]) ? args[0][0] : args[0];
      const host = typeof options === "object" && options !== null ? (options.host ?? options.hostname) : args[1];
      const port = typeof options === "object" && options !== null ? options.port : options;
      if (host !== "127.0.0.1" || Number(port) !== ${mockPort}) {
        throw new Error("Offline test blocked a non-mock network connection");
      }
      return connect.apply(this, args);
    };
    syncBuiltinESMExports();
  `;
  const guardUrl = `data:text/javascript,${encodeURIComponent(guard)}`;
  // Only the test process delays the first real session initialization; no production hook is needed.
  const initHook = `
    const { DefaultResourceLoader } = await import(${JSON.stringify(import.meta.resolve("@earendil-works/pi-coding-agent"))});
    const original = DefaultResourceLoader.prototype.reload;
    const originalAbort = AbortController.prototype.abort;
    let held = false;
    let released = false;
    AbortController.prototype.abort = function (...args) {
      const result = originalAbort.apply(this, args);
      if (held && !released) process.send?.({ type: "session-request-aborted" });
      return result;
    };
    DefaultResourceLoader.prototype.reload = async function (...args) {
      if (!held) {
        held = true;
        process.send?.({ type: "session-init-started" });
        await new Promise((resolve) => process.on("message", function release(message) {
          if (message === "release-session-init") { released = true; process.off("message", release); resolve(); }
        }));
      }
      return original.apply(this, args);
    };
  `;
  const initHookUrl = `data:text/javascript,${encodeURIComponent(initHook)}`;

  async function start() {
    output = "";
    const imports = ["--import", guardUrl, "--import", tsxLoader];
    if (options.holdSessionInit) imports.push("--import", initHookUrl);
    child = spawn(process.execPath, [...imports, serverEntry], {
      cwd: workDir, env: childEnv, stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    const running = child;
    running.on("message", (message) => {
      if (message && typeof message === "object" && "type" in message) {
        if (message.type === "session-init-started") initStarted.resolve();
        if (message.type === "session-request-aborted") initAbort.resolve();
      }
    });
    childClosed = new Promise<void>((resolveClose) => running.once("close", () => resolveClose()));
    appPort = await within(new Promise<number>((resolveReady, rejectReady) => {
      const collect = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-32_000);
        const match = output.match(/\[agent-symbiosis\].*http:\/\/localhost:(\d+)/);
        if (match) resolveReady(Number(match[1]));
      };
      running.stdout?.on("data", collect);
      running.stderr?.on("data", collect);
      running.once("error", rejectReady);
      running.once("close", (code, signal) => rejectReady(new Error(`server exited (${code}, ${signal})\n${output}`)));
    }), "server startup");
    const health = await request<{ ok: boolean; model: string }>("/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.model, `${providerId}/${modelId}`);
  }

  async function stop() {
    if (!child || !childClosed) return;
    const running = child;
    const closed = childClosed;
    child = undefined;
    childClosed = undefined;
    if (running.exitCode === null && running.signalCode === null) running.kill("SIGTERM");
    const force = setTimeout(() => running.kill("SIGKILL"), 3_000);
    try { await within(closed, "server shutdown", 6_000); } finally { clearTimeout(force); }
  }

  async function restart() { await stop(); await start(); }

  async function request<T = unknown>(path: string, options: { method?: string; token?: string; json?: unknown } = {}) {
    const headers: Record<string, string> = {};
    if (options.token) {
      headers.authorization = `Bearer ${options.token}`;
      const key = tokenKeys.get(options.token);
      if (key) headers["x-browser-key"] = key;
    }
    if (options.json !== undefined) headers["content-type"] = "application/json";
    const response = await fetch(`http://127.0.0.1:${appPort}${path}`, {
      method: options.method ?? "GET", headers,
      body: options.json === undefined ? undefined : JSON.stringify(options.json),
      signal: AbortSignal.timeout(10_000),
    });
    return { status: response.status, body: await response.json() as T };
  }

  async function login(who = identity, browserKey = browserA) {
    const result = await request<{ token: string; identity: Identity }>("/api/login", { method: "POST", json: { ...who, browserKey } });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.identity, who);
    tokenKeys.set(result.body.token, browserKey);
    return result.body.token;
  }

  async function openChat(token: string, message: string, options: { sessionId?: string; signal?: AbortSignal } = {}) {
    const query = options.sessionId ? `?sessionId=${encodeURIComponent(options.sessionId)}` : "";
    return fetch(`http://127.0.0.1:${appPort}/api/chat${query}`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "x-browser-key": tokenKeys.get(token)!, "content-type": "application/json" },
      body: JSON.stringify({ message }), signal: options.signal ?? AbortSignal.timeout(20_000),
    });
  }

  async function chat(token: string, message: string, options: { sessionId?: string; onEvent?: (event: ChatEvent) => void } = {}) {
    const response = await openChat(token, message, options);
    assert.equal(response.status, 200, await (response.status === 200 ? Promise.resolve("") : response.text()));
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/i);
    assert.ok(response.body);
    const events: ChatEvent[] = [];
    const decoder = new TextDecoder();
    let pending = "";
    for await (const chunk of response.body) {
      pending += decoder.decode(chunk, { stream: true });
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop()!;
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
        if (!data) continue;
        const event = JSON.parse(data) as ChatEvent;
        events.push(event);
        options.onEvent?.(event);
      }
    }
    assert.equal(pending.trim(), "", "SSE stream ended with an incomplete frame");
    return events;
  }

  function enqueue(reply: Reply) {
    replies.push(reply);
    if (!("failure" in reply) && reply.gate) gates.add(reply.gate);
  }

  await start();
  function diagnostics() {
    const sessionRoot = join(dataDir, "sessions");
    const errors: string[] = [];
    try {
      for (const dir of readdirSync(sessionRoot)) {
        for (const name of readdirSync(join(sessionRoot, dir))) {
          if (!name.endsWith(".jsonl")) continue;
          for (const line of readFileSync(join(sessionRoot, dir, name), "utf8").trim().split("\n")) {
            const entry = JSON.parse(line) as { message?: { errorMessage?: string } };
            if (entry.message?.errorMessage) errors.push(entry.message.errorMessage);
          }
        }
      }
    } catch { /* The test session may not have been written yet. */ }
    return { output, providerErrors, requests: requests.length, errors };
  }
  return {
    request, login, chat, openChat, restart, enqueue, requests, providerErrors, diagnostics,
    waitForInit: () => within(initStarted.promise, "session initialization"),
    waitForInitAbort: () => within(initAbort.promise, "server observed disconnect during initialization"),
    releaseInit: () => child?.send?.("release-session-init"),
  };
}

function assertDone(events: ChatEvent[], text: string) {
  const deltas = events.filter((event): event is Extract<ChatEvent, { type: "delta" }> => event.type === "delta");
  assert.ok(deltas.length >= 2, "the provider's separate chunks must reach the client as SSE deltas");
  assert.equal(deltas.map((event) => event.text).join(""), text);
  assert.deepEqual(events.filter((event) => event.type === "done" || event.type === "error"), [{ type: "done", text }]);
  assert.equal(events.at(-1)?.type, "done");
}

function conversation(request: ProviderRequest) {
  return request.messages.filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => ({ role: message.role, text: typeof message.content === "string"
      ? message.content
      : Array.isArray(message.content)
        ? message.content.filter((part) => part?.type === "text").map((part) => part.text).join("")
        : JSON.stringify(message.content) }));
}

test("disconnect before session initialization finishes releases the lock without starting a model", { timeout: 40_000 }, async (t) => {
  const f = await fixture(t, { holdSessionInit: true });
  const token = await f.login();
  const initial = (await f.request<SessionList>("/api/chat/sessions", { token })).body.currentId;
  const controller = new AbortController();
  const pending = f.openChat(token, "disconnect before model", { signal: controller.signal }).catch(() => undefined);
  await f.waitForInit();
  assert.equal((await f.request<History>("/api/chat/history", { token })).body.busy, true);
  controller.abort();
  await pending;
  await f.waitForInitAbort();
  f.releaseInit();
  await within((async () => {
    while ((await f.request<History>("/api/chat/history", { token })).body.busy) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  })(), "lock release after early disconnect");
  assert.equal(f.requests.length, 0, "the model must not start after an earlier disconnect");
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, []);
  f.enqueue({ chunks: ["恢复", "成功"] });
  assertDone(await f.chat(token, "after early disconnect"), "恢复成功");
  const created = await f.request<{ id: string }>("/api/chat/sessions", { method: "POST", token });
  assert.equal(created.status, 200);
  assert.equal((await f.request(`/api/chat/sessions/${initial}/select`, { method: "POST", token })).status, 200);
  assert.deepEqual(f.providerErrors, []);
});

test("disconnect during a model turn keeps its lock until completion, then permits chat and session changes", { timeout: 40_000 }, async (t) => {
  const f = await fixture(t);
  const token = await f.login();
  const other = await f.login(identity, browserB);
  const original = (await f.request<SessionList>("/api/chat/sessions", { token })).body.currentId;
  const otherId = (await f.request<SessionList>("/api/chat/sessions", { token: other })).body.currentId;
  assert.notEqual(original, otherId);
  const gate = deferred<void>();
  const controller = new AbortController();
  f.enqueue({ chunks: ["处理中", "的回答"], gate });
  const response = await f.openChat(token, "disconnect during model", { signal: controller.signal });
  assert.equal(response.status, 200);
  assert.ok(response.body);
  const reader = response.body.getReader();
  assert.equal((await within(reader.read(), "first SSE frame")).done, false);
  controller.abort();
  await reader.read().catch(() => undefined);
  assert.equal((await f.request<History>("/api/chat/history", { token })).body.busy, true);
  assert.equal((await f.request("/api/chat/sessions", { method: "POST", token })).status, 409);
  assert.equal((await f.request(`/api/chat/sessions/${original}/select`, { method: "POST", token })).status, 409);
  assert.equal((await f.request(`/api/chat/history?sessionId=${original}`, { token: other })).status, 404);
  assert.equal((await f.request("/api/chat/sessions", { method: "POST", token: other })).status, 200);
  gate.resolve();
  await within((async () => {
    while ((await f.request<History>("/api/chat/history", { token })).body.busy) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  })(), "lock release after running model completes");
  f.enqueue({ chunks: ["后续", "回答"] });
  assertDone(await f.chat(token, "continue after disconnect"), "后续回答");
  const created = await f.request<{ id: string }>("/api/chat/sessions", { method: "POST", token });
  assert.equal(created.status, 200);
  assert.equal((await f.request(`/api/chat/sessions/${original}/select`, { method: "POST", token })).status, 200);
  assert.deepEqual(f.providerErrors, []);
});

test("real SSE chat streams and restores context, sessions, and history after restart", { timeout: 45_000 }, async (t) => {
  const f = await fixture(t);
  const token = await f.login();
  const initial = await f.request<SessionList>("/api/chat/sessions", { token });
  const originalId = initial.body.currentId;
  const gate = deferred<void>();
  const firstDelta = deferred<void>();
  f.enqueue({ chunks: ["离线第一", "条回答"], gate });
  const first = f.chat(token, "第一条问题", { onEvent: (event) => { if (event.type === "delta") firstDelta.resolve(); } });
  await within(Promise.race([
    firstDelta.promise,
    first.then((events) => { throw new Error(`SSE ended before the first delta: ${JSON.stringify(events)}`); }),
  ]), "first SSE delta before provider completion").catch((error) => { throw new Error(`${error}\n${JSON.stringify(f.diagnostics())}`); });
  assert.equal((await f.request<History>("/api/chat/history", { token })).body.busy, true);
  gate.resolve();
  assertDone(await first, "离线第一条回答");
  const firstHistory: Message[] = [{ role: "user", text: "第一条问题" }, { role: "assistant", text: "离线第一条回答" }];
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body, { sessionId: originalId, messages: firstHistory, busy: false });

  await f.restart();
  assert.equal((await f.request<SessionList>("/api/chat/sessions", { token })).body.currentId, originalId);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, firstHistory);
  f.enqueue({ chunks: ["续聊", "回答"] });
  assertDone(await f.chat(token, "第二条问题"), "续聊回答");
  assert.deepEqual(conversation(f.requests[1]!), [...firstHistory, { role: "user", text: "第二条问题" }]);
  const continued = [...firstHistory, { role: "user", text: "第二条问题" }, { role: "assistant", text: "续聊回答" }];
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, continued);

  const created = await f.request<{ id: string }>("/api/chat/sessions", { method: "POST", token });
  assert.equal(created.status, 200);
  assert.notEqual(created.body.id, originalId);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, []);
  f.enqueue({ chunks: ["新会话", "回答"] });
  assertDone(await f.chat(token, "新会话问题"), "新会话回答");
  assert.deepEqual(conversation(f.requests[2]!), [{ role: "user", text: "新会话问题" }]);
  const selected = await f.request<{ id: string }>(`/api/chat/sessions/${originalId}/select`, { method: "POST", token });
  assert.equal(selected.status, 200);
  assert.equal(selected.body.id, originalId);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, continued);
  const otherHistory = [{ role: "user", text: "新会话问题" }, { role: "assistant", text: "新会话回答" }];
  assert.deepEqual((await f.request<History>(`/api/chat/history?sessionId=${created.body.id}`, { token })).body.messages, otherHistory);
  f.enqueue({ chunks: ["其他窗口", "续聊回答"] });
  assertDone(await f.chat(token, "其他窗口问题", { sessionId: created.body.id }), "其他窗口续聊回答");
  assert.deepEqual(conversation(f.requests[3]!), [...otherHistory, { role: "user", text: "其他窗口问题" }]);
  assert.deepEqual((await f.request<History>(`/api/chat/history?sessionId=${created.body.id}`, { token })).body.messages,
    [...otherHistory, { role: "user", text: "其他窗口问题" }, { role: "assistant", text: "其他窗口续聊回答" }]);
  assert.equal((await f.request<SessionList>("/api/chat/sessions", { token })).body.currentId, originalId);
  assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, continued);
  assert.deepEqual(new Set((await f.request<SessionList>("/api/chat/sessions", { token })).body.sessions.map((s) => s.id)), new Set([originalId, created.body.id]));
  assert.deepEqual(f.providerErrors, []);
});

test("a failed or empty second response never reuses the previous answer", { timeout: 60_000 }, async (t) => {
  for (const mode of ["provider error", "empty response"] as const) {
    await t.test(mode, async (st) => {
      const f = await fixture(st);
      const token = await f.login();
      f.enqueue({ chunks: ["上一轮", "有效答案"] });
      assertDone(await f.chat(token, "成功的问题"), "上一轮有效答案");
      f.enqueue(mode === "provider error" ? { failure: true } : { chunks: [] });
      const failed = await f.chat(token, "失败的问题");
      assert.equal(f.requests.length, 2, "the second turn must reach the mock provider");
      assert.deepEqual(failed.filter((event) => event.type === "delta" || event.type === "done"), []);
      assert.equal(failed.filter((event) => event.type === "error").length, 1);
      assert.equal(failed.at(-1)?.type, "error");
      assert.ok(!JSON.stringify(failed).includes("上一轮有效答案"));
      const expected = [
        { role: "user", text: "成功的问题" }, { role: "assistant", text: "上一轮有效答案" },
        { role: "user", text: "失败的问题" },
      ];
      assert.deepEqual(conversation(f.requests[1]!), expected);
      assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, expected);
      await f.restart();
      assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages, expected);
      f.enqueue({ chunks: ["恢复", "回答"] });
      assertDone(await f.chat(token, "恢复的问题"), "恢复回答");
      assert.deepEqual((await f.request<History>("/api/chat/history", { token })).body.messages,
        [...expected, { role: "user", text: "恢复的问题" }, { role: "assistant", text: "恢复回答" }]);
      assert.deepEqual(f.providerErrors, []);
    });
  }
});

test("a delayed turn rejects concurrent chat and survives an in-flight tool configuration change", { timeout: 40_000 }, async (t) => {
  const f = await fixture(t);
  const token = await f.login();
  const bp = await f.login(bpIdentity);
  const current = (await f.request<SessionList>("/api/chat/sessions", { token })).body.currentId;
  const gate = deferred<void>();
  const firstDelta = deferred<void>();
  f.enqueue({ chunks: ["等待期间", "完成回答"], gate });
  const inFlight = f.chat(token, "需要等待的问题", { onEvent: (event) => { if (event.type === "delta") firstDelta.resolve(); } });
  await within(firstDelta.promise, "delayed provider's first SSE delta");
  assert.equal((await f.request("/api/chat", { method: "POST", token, json: { message: "并发问题" } })).status, 409);
  assert.equal((await f.request("/api/chat/sessions", { method: "POST", token })).status, 409);
  assert.equal((await f.request(`/api/chat/sessions/${current}/select`, { method: "POST", token })).status, 409);
  assert.equal((await f.request<History>("/api/chat/history", { token })).body.busy, true);
  const before = await f.request<{ matrix: RoleToolMatrix }>("/api/config/tools", { token: bp });
  assert.ok(before.body.matrix.manager.includes("daily_sales"));
  const managerTools = before.body.matrix.manager.filter((tool) => tool !== "daily_sales");
  const changed = await f.request<{ ok: boolean; matrix: RoleToolMatrix }>("/api/config/tools", {
    method: "PUT", token: bp, json: { changes: [{ role: "manager", tools: managerTools }] },
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.ok, true);
  assert.deepEqual(changed.body.matrix.manager, managerTools);
  assert.ok(f.requests[0]?.tools?.some((tool) => tool.function.name === "daily_sales"));
  gate.resolve();
  assertDone(await inFlight, "等待期间完成回答");
  assert.equal((await f.request<History>("/api/chat/history", { token })).body.busy, false);
  f.enqueue({ chunks: ["配置更新", "后回答"] });
  assertDone(await f.chat(token, "更新后的问题"), "配置更新后回答");
  assert.ok(!f.requests[1]?.tools?.some((tool) => tool.function.name === "daily_sales"));
  assert.deepEqual(conversation(f.requests[1]!), [
    { role: "user", text: "需要等待的问题" }, { role: "assistant", text: "等待期间完成回答" },
    { role: "user", text: "更新后的问题" },
  ]);
  assert.deepEqual(f.providerErrors, []);
});
