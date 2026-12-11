import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import { apiAudit, apiChatStream, apiLogin, apiMe, apiPanel } from "../../web/src/api.ts";

test("browser login persists a random key and every authenticated entry sends it", async (t) => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const originalCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  const originalFetch = globalThis.fetch;
  const values = new Map<string, string>();
  let randomCalls = 0;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    },
  });
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { getRandomValues: (bytes: Uint8Array) => { randomCalls++; return webcrypto.getRandomValues(bytes); } },
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
    if (originalCrypto) Object.defineProperty(globalThis, "crypto", originalCrypto);
    else Reflect.deleteProperty(globalThis, "crypto");
    globalThis.fetch = originalFetch;
  });

  const calls: { url: string; headers: Headers; body?: string }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, headers, body: typeof init?.body === "string" ? init.body : undefined });
    if (url === "/api/login") {
      return Response.json({ token: "browser-token", identity: { user: "alice", role: "bp" } });
    }
    // Simulate a legacy demo-token rejected by the server when the browser sends proof.
    if (url === "/api/me" && headers.get("authorization") === "Bearer legacy-demo-token") {
      return Response.json({ error: "未登录" }, { status: 401 });
    }
    if (url.startsWith("/api/chat?")) return new Response('data: {"type":"done","text":"ok"}\n\n');
    return Response.json({ identity: { user: "alice", role: "bp" }, tools: [], records: [] });
  }) as typeof fetch;

  await apiLogin({ user: "alice", role: "bp", browserKey: "untrusted-caller-value" });
  const key = JSON.parse(calls[0]!.body!).browserKey as string;
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(randomCalls, 1);
  assert.equal(values.get("agent-symbiosis.browser-key"), key);
  await apiLogin({ user: "alice", role: "bp" });
  assert.equal(JSON.parse(calls[1]!.body!).browserKey, key);
  assert.equal(randomCalls, 1);
  await apiMe("browser-token");
  await apiAudit("browser-token");
  await apiPanel("browser-token", "summary");
  const events: unknown[] = [];
  await apiChatStream("browser-token", "hello", "test-id", (event) => events.push(event));
  assert.deepEqual(events, [{ type: "done", text: "ok" }]);
  for (const call of calls.slice(2)) assert.equal(call.headers.get("x-browser-key"), key, call.url);

  // A legacy bearer cannot bypass the proof sent by the current browser client.
  await assert.rejects(apiMe("legacy-demo-token"), /未登录/);
  assert.equal(calls.at(-1)!.headers.get("x-browser-key"), key);
  values.delete("agent-symbiosis.browser-key");
  await apiMe("browser-token");
  const replacement = calls.at(-1)!.headers.get("x-browser-key");
  assert.match(replacement ?? "", /^[0-9a-f]{64}$/);
  assert.notEqual(replacement, key);
  assert.equal(randomCalls, 2);
  await apiLogin({ user: "alice", role: "bp" });
  assert.equal(JSON.parse(calls.at(-1)!.body!).browserKey, replacement);
});
