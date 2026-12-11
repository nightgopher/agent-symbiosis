import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSessionEvent,
  type SessionCompactEvent,
  type SessionCompactFailedEvent,
} from "@earendil-works/pi-coding-agent";

// This suite exercises the SDK's automatic path. Neither the conversation nor
// its summary reaches a provider: every model response is produced below.
const MODEL = {
  id: "offline-compaction-model",
  name: "Offline compaction model",
  provider: "offline-compaction-test",
  api: "openai-completions",
  baseUrl: "offline://no-network",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1_000,
  maxTokens: 128,
} satisfies NonNullable<NonNullable<Parameters<typeof createAgentSession>[0]>["model"]>;

const RESERVE = 200;
const THRESHOLD = MODEL.contextWindow - RESERVE;
const EARLY = `Early decision: keep the blue release. ${"early-detail ".repeat(10)}`;
const RECENT = `Recent request: check the schedule. ${"recent-detail ".repeat(12)}`;
const NEXT = "What should we do next?";
const SUMMARY = "Checkpoint: the blue release remains the decision.";
const SUMMARY_ERROR = "offline summarizer failed deliberately";

type Stream = ReturnType<ModelRuntime["streamSimple"]>;
type AssistantResponse = Awaited<ReturnType<Stream["result"]>>;
type StreamContext = Parameters<ModelRuntime["streamSimple"]>[1];
type Call = { kind: "conversation" | "summary"; messages: StreamContext["messages"] };
type CompactEvent = Extract<AgentSessionEvent, { type: "compaction_start" | "compaction_end" }>;

function response(text: string, tokens: number, failed = false): AssistantResponse {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: MODEL.api,
    provider: MODEL.provider,
    model: MODEL.id,
    usage: {
      input: tokens,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: tokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: failed ? "error" : "stop",
    ...(failed ? { errorMessage: SUMMARY_ERROR } : {}),
    timestamp: Date.now(),
  };
}

// Pi's consumer uses the async iterator for normal turns and result() for
// summaries. Implement both so the real session and summarizer drive the mock.
function stream(message: AssistantResponse): Stream {
  return {
    async *[Symbol.asyncIterator]() {
      if (message.stopReason === "error") {
        yield { type: "error", reason: "error", error: message };
      } else {
        yield { type: "done", reason: "stop", message };
      }
    },
    async result() { return message; },
  } as unknown as Stream;
}

async function fixture(
  t: TestContext,
  options: { enabled?: boolean; secondTokens?: number; summaryFails?: boolean; abort?: boolean } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "pi-compaction-test-"));
  let dispose = () => {};
  t.after(() => {
    dispose();
    rmSync(root, { recursive: true, force: true });
  });
  const settings = SettingsManager.inMemory({
    compaction: { enabled: options.enabled ?? true, reserveTokens: RESERVE, keepRecentTokens: 30 },
    retry: { enabled: false },
    cacheWarming: "off",
  });
  const manager = SessionManager.create(root, join(root, "sessions"));
  const hooks: Array<SessionCompactEvent | SessionCompactFailedEvent> = [];
  const loader = new DefaultResourceLoader({
    cwd: root,
    agentDir: join(root, "agent"),
    settingsManager: settings,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPrompt: "Offline compaction test.",
    extensionFactories: [(pi) => {
      pi.on("session_compact", (event) => { hooks.push(event); });
      pi.on("session_compact_failed", (event) => { hooks.push(event); });
    }],
  });
  await loader.reload();

  const runtime = await ModelRuntime.create({
    authPath: join(root, "unused-auth.json"),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const calls: Call[] = [];
  let conversationCount = 0;
  // Only this fictitious provider passes the SDK's preflight auth check; no
  // credential is created or read. Replace its stream before session creation.
  runtime.hasConfiguredAuth = (provider) => provider === MODEL.provider;
  runtime.streamSimple = (_model, context, streamOptions) => {
    const kind = streamOptions?.sessionId === manager.getSessionId() ? "conversation" : "summary";
    calls.push({ kind, messages: structuredClone(context.messages) });
    if (kind === "summary") return stream(response(SUMMARY, 20, options.summaryFails));
    conversationCount++;
    const tokens = conversationCount === 2 ? (options.secondTokens ?? THRESHOLD + 1) : 100;
    return stream(response(`Assistant reply ${conversationCount}`, tokens));
  };

  const { session } = await createAgentSession({
    cwd: root,
    agentDir: join(root, "agent"),
    model: MODEL,
    modelRuntime: runtime,
    settingsManager: settings,
    sessionManager: manager,
    resourceLoader: loader,
    noTools: "all",
    thinkingLevel: "off",
  });
  dispose = () => session.dispose();
  const events: CompactEvent[] = [];
  session.subscribe((event) => {
    if (event.type === "compaction_start" || event.type === "compaction_end") {
      events.push(event);
      if (event.type === "compaction_start" && options.abort) session.abortCompaction();
    }
  });
  return { session, manager, calls, events, hooks, root };
}

async function twoTurns(session: Awaited<ReturnType<typeof fixture>>["session"]) {
  await session.prompt(EARLY);
  await session.waitForIdle();
  await session.prompt(RECENT);
  await session.waitForIdle();
}

function conversation(manager: SessionManager) {
  return manager.getBranch().flatMap((entry) => {
    if (entry.type !== "message" || (entry.message.role !== "user" && entry.message.role !== "assistant")) return [];
    const content = entry.message.content;
    const text = typeof content === "string"
      ? content
      : content.filter((part) => part.type === "text").map((part) => part.text).join("");
    return [{ role: entry.message.role, text }];
  });
}

const expectedTurns = [
  { role: "user", text: EARLY },
  { role: "assistant", text: "Assistant reply 1" },
  { role: "user", text: RECENT },
  { role: "assistant", text: "Assistant reply 2" },
];

function assertNoCompaction(manager: SessionManager, calls: Call[], events: CompactEvent[]) {
  assert.deepEqual(events, []);
  assert.equal(manager.getBranch().filter((entry) => entry.type === "compaction").length, 0);
  assert.deepEqual(calls.map((call) => call.kind), ["conversation", "conversation"]);
  assert.deepEqual(conversation(manager), expectedTurns);
}

test("threshold auto-compaction persists a summary and preserves the full branch", { timeout: 15_000 }, async (t) => {
  const { session, manager, calls, events, hooks, root } = await fixture(t);
  await twoTurns(session);

  assert.equal(events.length, 2);
  assert.deepEqual(events[0], { type: "compaction_start", reason: "threshold" });
  const end = events[1];
  assert.ok(end && end.type === "compaction_end");
  assert.equal(end.reason, "threshold");
  assert.equal(end.aborted, false);
  assert.equal(end.willRetry, false);
  assert.equal(end.errorMessage, undefined);
  assert.ok(end.result);
  assert.equal(end.result.summary, SUMMARY);
  assert.ok(end.result.tokensBefore > THRESHOLD);
  assert.ok(end.result.estimatedTokensAfter !== undefined);
  assert.ok(end.result.estimatedTokensAfter < end.result.tokensBefore);
  assert.equal(end.result.usage?.totalTokens, 20);
  assert.deepEqual(calls.map((call) => call.kind), ["conversation", "conversation", "summary"]);
  assert.ok(JSON.stringify(calls[2]?.messages).includes(EARLY));

  const branch = manager.getBranch();
  const entry = branch.find((item) => item.type === "compaction");
  assert.ok(entry && entry.type === "compaction");
  assert.equal(entry.summary, end.result.summary);
  assert.equal(entry.firstKeptEntryId, end.result.firstKeptEntryId);
  assert.equal(entry.tokensBefore, end.result.tokensBefore);
  assert.equal(entry.fromHook, false);
  assert.equal(entry.parentId, branch.at(-2)?.id);
  const kept = branch.find((item) => item.id === entry.firstKeptEntryId);
  assert.ok(kept && kept.type === "message" && kept.message.role === "user");
  assert.ok(JSON.stringify(kept.message.content).includes(RECENT));
  assert.deepEqual(conversation(manager), expectedTurns);
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0]?.type, "session_compact");
  assert.equal(hooks[0]?.reason, "threshold");

  const file = manager.getSessionFile();
  assert.ok(file);
  const lines = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines[0].type, "session");
  assert.deepEqual(lines.find((line) => line.id === entry.id), entry);
  for (const original of branch.filter((item) => item.type === "message" && (item.message.role === "user" || item.message.role === "assistant"))) {
    assert.deepEqual(lines.find((line) => line.id === original.id), original);
  }
  const reopened = SessionManager.open(file, join(root, "sessions"), root);
  assert.deepEqual(conversation(reopened), expectedTurns);
  assert.deepEqual(reopened.getBranch().find((item) => item.type === "compaction"), entry);
  const reopenedContext = JSON.stringify(reopened.buildSessionContext().messages);
  assert.ok(reopenedContext.includes(SUMMARY));
  assert.ok(reopenedContext.includes(RECENT));
  assert.ok(!reopenedContext.includes(EARLY));

  await session.prompt(NEXT);
  await session.waitForIdle();
  const nextCall = calls.at(-1);
  assert.equal(nextCall?.kind, "conversation");
  const nextContext = JSON.stringify(nextCall.messages);
  assert.ok(nextContext.includes(SUMMARY));
  assert.ok(nextContext.includes(RECENT));
  assert.ok(nextContext.includes(NEXT));
  assert.ok(!nextContext.includes(EARLY));
  assert.deepEqual(conversation(manager).slice(0, 4), expectedTurns);
});

test("automatic compaction stays off at or below the threshold", { timeout: 15_000 }, async (t) => {
  for (const tokens of [THRESHOLD - 1, THRESHOLD]) {
    await t.test(`usage ${tokens} does not exceed ${THRESHOLD}`, async (subtest) => {
      const { session, manager, calls, events, hooks } = await fixture(subtest, { secondTokens: tokens });
      await twoTurns(session);
      assertNoCompaction(manager, calls, events);
      assert.deepEqual(hooks, []);
    });
  }
});

test("disabled automatic compaction stays off above the threshold", { timeout: 15_000 }, async (t) => {
  const { session, manager, calls, events, hooks } = await fixture(t, { enabled: false });
  await twoTurns(session);
  assertNoCompaction(manager, calls, events);
  assert.deepEqual(hooks, []);
});

test("a failed automatic summary reports failure and does not write a compaction", { timeout: 15_000 }, async (t) => {
  const { session, manager, calls, events, hooks } = await fixture(t, { summaryFails: true });
  await twoTurns(session);
  assert.deepEqual(events[0], { type: "compaction_start", reason: "threshold" });
  assert.equal(events.length, 2);
  const end = events[1];
  assert.ok(end && end.type === "compaction_end");
  assert.equal(end.reason, "threshold");
  assert.equal(end.result, undefined);
  assert.equal(end.aborted, false);
  assert.equal(end.willRetry, false);
  assert.match(end.errorMessage ?? "", /offline summarizer failed deliberately/);
  assert.deepEqual(calls.map((call) => call.kind), ["conversation", "conversation", "summary"]);
  assert.equal(manager.getEntries().filter((entry) => entry.type === "compaction").length, 0);
  assert.deepEqual(conversation(manager), expectedTurns);
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0]?.type, "session_compact_failed");
  assert.equal(hooks[0]?.reason, "threshold");
  if (hooks[0]?.type === "session_compact_failed") {
    assert.equal(hooks[0].aborted, false);
    assert.match(hooks[0].errorMessage ?? "", /offline summarizer failed deliberately/);
  }
  const file = manager.getSessionFile();
  assert.ok(file);
  const reopened = SessionManager.open(file);
  assert.deepEqual(conversation(reopened), expectedTurns);
  assert.equal(reopened.getEntries().filter((entry) => entry.type === "compaction").length, 0);
});

test("aborting automatic compaction reports an abort and preserves history", { timeout: 15_000 }, async (t) => {
  const { session, manager, calls, events, hooks } = await fixture(t, { abort: true });
  await twoTurns(session);
  assert.deepEqual(events[0], { type: "compaction_start", reason: "threshold" });
  assert.equal(events.length, 2);
  const end = events[1];
  assert.ok(end && end.type === "compaction_end");
  assert.equal(end.reason, "threshold");
  assert.equal(end.result, undefined);
  assert.equal(end.aborted, true);
  assert.equal(end.willRetry, false);
  assert.equal(end.errorMessage, undefined);
  assert.deepEqual(calls.map((call) => call.kind), ["conversation", "conversation"]);
  assert.equal(manager.getEntries().filter((entry) => entry.type === "compaction").length, 0);
  assert.deepEqual(conversation(manager), expectedTurns);
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0]?.type, "session_compact_failed");
  assert.equal(hooks[0]?.reason, "threshold");
  if (hooks[0]?.type === "session_compact_failed") assert.equal(hooks[0].aborted, true);
});
