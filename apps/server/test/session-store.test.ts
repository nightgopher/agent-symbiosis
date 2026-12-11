import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { SessionIdentity } from "../src/auth.ts";
import { conversationHistory, identityKey, SessionStore } from "../src/agent/session-store.ts";

type PiMessage = Parameters<SessionManager["appendMessage"]>[0];
type UserMessage = Extract<PiMessage, { role: "user" }>;
type AssistantMessage = Extract<PiMessage, { role: "assistant" }>;
type ToolResultMessage = Extract<PiMessage, { role: "toolResult" }>;

const IDENTITY: SessionIdentity = { user: "alice-example", role: "manager", dept: "测试东区", owner: "1".repeat(64) };

// Both the session root and Pi's cwd are temporary; no model or credentials are used.
function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), "session-store-test-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "sessions");
  const cwd = join(temp, "project");
  mkdirSync(cwd);
  return {
    root,
    cwd,
    open: (identity: SessionIdentity = IDENTITY) => new SessionStore(identity, root, cwd),
  };
}

function user(content: UserMessage["content"]): UserMessage {
  return { role: "user", content, timestamp: Date.now() };
}

function assistant(content: AssistantMessage["content"], stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-completions",
    provider: "offline-test",
    model: "offline-test-model",
    usage: {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
}

function answer(text: string): AssistantMessage {
  return assistant([{ type: "text", text }]);
}

function toolResult(id: string, name: string, text: string): ToolResultMessage {
  return {
    role: "toolResult", toolCallId: id, toolName: name,
    content: [{ type: "text", text }], isError: false, timestamp: Date.now(),
  };
}

test("Pi writes messages to disk and a rebuilt store resumes the same conversation", async (t) => {
  const { open } = fixture(t);
  const store = open();
  const id = store.currentId();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  assert.equal(store.has(id), true);
  assert.deepEqual((await store.list()).map(({ id: listedId, title }) => ({ id: listedId, title })), [
    { id, title: "新会话" },
  ]);

  const manager = store.manager(id);
  const file = manager.getSessionFile();
  assert.ok(file);
  assert.equal(dirname(file), store.dir);
  assert.equal(existsSync(file), false);
  assert.deepEqual(conversationHistory(manager), []);

  const firstUser = user("Revenue\n   for this month");
  const firstAnswer = answer("The first answer.");
  const firstEntryId = manager.appendMessage(firstUser);
  assert.equal(existsSync(file), true, "the first user message must be persisted even without an answer");
  assert.deepEqual(conversationHistory(open().manager(id)), [
    { role: "user", text: "Revenue\n   for this month" },
  ]);
  manager.appendMessage(firstAnswer);

  const lines = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines[0].type, "session");
  assert.equal(lines[0].id, id);
  assert.deepEqual(lines.slice(1).map((entry) => entry.message), [firstUser, firstAnswer]);
  const listed = await store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.title, "Revenue for this month");
  assert.ok(!Number.isNaN(Date.parse(listed[0]!.updatedAt)));

  const restarted = open();
  assert.equal(restarted.currentId(), id);
  const resumed = restarted.manager(id);
  assert.equal(resumed.getSessionId(), id);
  assert.equal(resumed.getSessionFile(), file);
  assert.equal(resumed.getBranch()[0]?.id, firstEntryId);
  assert.deepEqual(conversationHistory(resumed), [
    { role: "user", text: "Revenue\n   for this month" },
    { role: "assistant", text: "The first answer." },
  ]);

  const nextUser = user("And the next month?");
  const nextAnswer = answer("The second answer.");
  resumed.appendMessage(nextUser);
  resumed.appendMessage(nextAnswer);
  const reopened = open().manager(id);
  assert.deepEqual(reopened.buildSessionContext().messages, [firstUser, firstAnswer, nextUser, nextAnswer]);
  assert.deepEqual(conversationHistory(reopened), [
    { role: "user", text: "Revenue\n   for this month" },
    { role: "assistant", text: "The first answer." },
    { role: "user", text: "And the next month?" },
    { role: "assistant", text: "The second answer." },
  ]);
});

test("sessions remain accessible if the server starts from another working directory", async (t) => {
  const { open, root, cwd } = fixture(t);
  const original = open();
  const id = original.currentId();
  original.manager(id).appendMessage(user("Conversation from another directory"));
  const newCwd = join(dirname(cwd), "another-project");
  mkdirSync(newCwd);
  const restarted = new SessionStore(IDENTITY, root, newCwd);
  assert.deepEqual(conversationHistory(restarted.manager(id)), [{ role: "user", text: "Conversation from another directory" }]);
  assert.equal((await restarted.list())[0]?.title, "Conversation from another directory");
  restarted.manager(id).appendMessage(answer("Resumed answer"));
  assert.deepEqual(conversationHistory(restarted.manager(id)), [
    { role: "user", text: "Conversation from another directory" }, { role: "assistant", text: "Resumed answer" },
  ]);
});

test("an unreadable existing session is not replaced with an empty conversation", (t) => {
  const { open } = fixture(t);
  const store = open();
  const id = store.currentId();
  const manager = store.manager(id);
  manager.appendMessage(user("Existing conversation"));
  const file = manager.getSessionFile();
  assert.ok(file);
  const damaged = "{invalid json}\n";
  writeFileSync(file, damaged);
  assert.throws(() => open().manager(id), /会话文件无法恢复/);
  assert.equal(readFileSync(file, "utf8"), damaged);
  assert.equal(readdirSync(store.dir).filter((name) => name.endsWith(".jsonl")).length, 1);
});

test("a malformed message entry is reported instead of silently discarded", (t) => {
  const { open } = fixture(t);
  const store = open();
  const id = store.currentId();
  const manager = store.manager(id);
  manager.appendMessage(user("Existing conversation"));
  const file = manager.getSessionFile();
  assert.ok(file);
  const damaged = `${readFileSync(file, "utf8")}{invalid entry}\n`;
  writeFileSync(file, damaged);
  assert.throws(() => open().manager(id), /会话文件无法恢复/);
  assert.equal(readFileSync(file, "utf8"), damaged);
});

test("creating and selecting sessions preserves each session's separate history", async (t) => {
  const { open } = fixture(t);
  const store = open();
  const oldId = store.currentId();
  const oldManager = store.manager(oldId);
  oldManager.appendMessage(user("Old conversation"));
  oldManager.appendMessage(answer("Old answer"));
  const oldFile = oldManager.getSessionFile();
  assert.ok(oldFile && existsSync(oldFile));

  const newId = store.create();
  assert.notEqual(newId, oldId);
  assert.equal(store.currentId(), newId);
  assert.equal(existsSync(oldFile), true);
  assert.deepEqual(conversationHistory(store.manager(newId)), []);
  assert.equal((await store.list()).find((session) => session.id === newId)?.title, "新会话");
  const newManager = store.manager(newId);
  newManager.appendMessage(user("New conversation"));
  newManager.appendMessage(answer("New answer"));

  const restarted = open();
  assert.equal(restarted.currentId(), newId);
  assert.deepEqual(new Set((await restarted.list()).map((session) => session.id)), new Set([oldId, newId]));
  assert.deepEqual(conversationHistory(restarted.manager(oldId)), [
    { role: "user", text: "Old conversation" }, { role: "assistant", text: "Old answer" },
  ]);
  assert.deepEqual(conversationHistory(restarted.manager(newId)), [
    { role: "user", text: "New conversation" }, { role: "assistant", text: "New answer" },
  ]);
  assert.equal(restarted.select(oldId), true);
  const selected = open();
  assert.equal(selected.currentId(), oldId);
  assert.deepEqual(conversationHistory(selected.manager(selected.currentId())), conversationHistory(oldManager));
  assert.equal(existsSync(oldFile), true);
});

test("selecting an empty session survives restart before any Pi file exists", async (t) => {
  const { open } = fixture(t);
  const store = open();
  const populatedId = store.currentId();
  store.manager(populatedId).appendMessage(user("Existing conversation"));
  const selectedEmptyId = store.create();
  const otherEmptyId = store.create();
  assert.equal(store.select(selectedEmptyId), true);
  const emptyFile = store.manager(selectedEmptyId).getSessionFile();
  assert.ok(emptyFile);
  assert.equal(existsSync(emptyFile), false);

  const restarted = open();
  assert.equal(restarted.currentId(), selectedEmptyId);
  assert.deepEqual(conversationHistory(restarted.manager(selectedEmptyId)), []);
  const listed = await restarted.list();
  assert.deepEqual(new Set(listed.map((session) => session.id)), new Set([populatedId, selectedEmptyId, otherEmptyId]));
  assert.equal(listed.find((session) => session.id === selectedEmptyId)?.title, "新会话");
  assert.equal(listed.find((session) => session.id === otherEmptyId)?.title, "新会话");
  assert.equal(existsSync(emptyFile), false);
  assert.equal(open().currentId(), selectedEmptyId);

  restarted.manager(selectedEmptyId).appendMessage(user("First message after restart"));
  const reopened = open();
  assert.equal(reopened.currentId(), selectedEmptyId);
  assert.deepEqual(conversationHistory(reopened.manager(selectedEmptyId)), [
    { role: "user", text: "First message after restart" },
  ]);
  assert.deepEqual(conversationHistory(reopened.manager(otherEmptyId)), []);
  assert.deepEqual(conversationHistory(reopened.manager(populatedId)), [
    { role: "user", text: "Existing conversation" },
  ]);
});

test("browser owner, username, role and department each isolate session lookup and listing", async (t) => {
  const { open, root } = fixture(t);
  const owner = open();
  const ownerId = owner.currentId();
  owner.manager(ownerId).appendMessage(user("Owner's private conversation"));
  owner.manager(ownerId).appendMessage(answer("Owner's private answer"));
  assert.equal(dirname(owner.dir), root);
  assert.equal(basename(owner.dir), identityKey(IDENTITY));
  assert.match(identityKey(IDENTITY), /^[0-9a-f]{64}$/);
  assert.equal(identityKey({ ...IDENTITY }), identityKey(IDENTITY));
  assert.equal(identityKey({ user: "example", role: "bp", owner: IDENTITY.owner }), identityKey({ user: "example", role: "bp", dept: "", owner: IDENTITY.owner }));
  assert.throws(() => identityKey({ user: "example", role: "bp" } as SessionIdentity), /owner/);

  const alternatives: SessionIdentity[] = [
    { ...IDENTITY, owner: "2".repeat(64) },
    { ...IDENTITY, user: "bob-example" },
    { ...IDENTITY, role: "bp" },
    { ...IDENTITY, dept: "测试南区" },
    { user: IDENTITY.user, role: IDENTITY.role, owner: IDENTITY.owner },
    { ...IDENTITY, user: "../../another-user" },
  ];
  const keys = new Set([identityKey(IDENTITY)]);
  for (const identity of alternatives) {
    const key = identityKey(identity);
    assert.equal(keys.has(key), false);
    keys.add(key);
    const other = open(identity);
    const otherId = other.currentId();
    assert.equal(dirname(other.dir), root);
    assert.equal(basename(other.dir), key);
    assert.equal(other.has(ownerId), false);
    assert.equal(other.select(ownerId), false);
    assert.equal(other.currentId(), otherId);
    assert.throws(() => other.manager(ownerId), /会话不存在/);
    assert.equal(owner.has(otherId), false);
    assert.throws(() => owner.manager(otherId), /会话不存在/);
    other.manager(otherId).appendMessage(user(`Separate conversation for ${key}`));
    const otherList = await other.list();
    assert.deepEqual(otherList.map((session) => session.id), [otherId]);
    assert.ok(!JSON.stringify(otherList).includes("Owner's private conversation"));
    assert.deepEqual(conversationHistory(open(identity).manager(otherId)), [
      { role: "user", text: `Separate conversation for ${key}` },
    ]);
  }
  assert.deepEqual((await open().list()).map((session) => session.id), [ownerId]);
  assert.deepEqual(conversationHistory(open().manager(ownerId)), [
    { role: "user", text: "Owner's private conversation" },
    { role: "assistant", text: "Owner's private answer" },
  ]);
});

test("legacy unisolated directories are left untouched and never imported", async (t) => {
  const { open, root } = fixture(t);
  const oldKey = createHash("sha256").update(JSON.stringify([IDENTITY.user, IDENTITY.role, IDENTITY.dept])).digest("hex");
  const legacyDir = join(root, oldKey);
  mkdirSync(legacyDir, { recursive: true });
  const original = JSON.stringify({ version: 1, secret: "legacy private history" });
  writeFileSync(join(legacyDir, "index.json"), original);
  const isolated = open();
  assert.notEqual(isolated.dir, legacyDir);
  assert.deepEqual(conversationHistory(isolated.manager(isolated.currentId())), []);
  assert.ok(!(await isolated.list()).some((session) => session.title.includes("legacy private history")));
  assert.equal(readFileSync(join(legacyDir, "index.json"), "utf8"), original);
});

test("malformed, path-like and unknown IDs cannot be selected or opened", async (t) => {
  const { open } = fixture(t);
  const store = open();
  const id = store.currentId();
  store.manager(id).appendMessage(user("Valid conversation"));
  const indexPath = join(store.dir, "index.json");
  const indexBefore = readFileSync(indexPath, "utf8");
  const filesBefore = readdirSync(store.dir).sort();
  const invalidIds = ["", "..", "../index.json", `${id}/../index.json`, `${id}.jsonl`, id.slice(0, -1), ` ${id}`, randomUUID()];

  for (const invalidId of invalidIds) {
    assert.equal(store.has(invalidId), false, `has(${JSON.stringify(invalidId)})`);
    assert.equal(store.select(invalidId), false, `select(${JSON.stringify(invalidId)})`);
    assert.throws(() => store.manager(invalidId), /会话不存在/);
    assert.equal(store.currentId(), id);
  }
  assert.equal(readFileSync(indexPath, "utf8"), indexBefore);
  assert.deepEqual(readdirSync(store.dir).sort(), filesBefore);
  assert.equal(open().currentId(), id);
  assert.deepEqual(conversationHistory(open().manager(id)), [{ role: "user", text: "Valid conversation" }]);
  assert.deepEqual((await open().list()).map((session) => session.id), [id]);
});

test("invalid persisted indexes are rejected instead of silently replacing history", async (t) => {
  const cases = [
    { name: "path-like session ID", change: (id: string) => ({ currentId: "../escape", sessions: [{ id: "../escape", createdAt: new Date().toISOString() }] }) },
    { name: "current ID not in index", change: (id: string) => ({ currentId: randomUUID(), sessions: [{ id, createdAt: new Date().toISOString() }] }) },
    { name: "duplicate session IDs", change: (id: string) => ({ currentId: id, sessions: [{ id, createdAt: new Date().toISOString() }, { id, createdAt: new Date().toISOString() }] }) },
  ];
  for (const invalid of cases) {
    await t.test(invalid.name, (subtest) => {
      const { open } = fixture(subtest);
      const store = open();
      const id = store.currentId();
      const manager = store.manager(id);
      manager.appendMessage(user("History must remain on disk"));
      const transcript = manager.getSessionFile();
      assert.ok(transcript);
      const transcriptBefore = readFileSync(transcript, "utf8");
      const indexPath = join(store.dir, "index.json");
      const invalidIndex = JSON.stringify({ version: 1, ...invalid.change(id) });
      writeFileSync(indexPath, invalidIndex);
      const filesBefore = readdirSync(store.dir).sort();
      assert.throws(() => open(), /会话索引无效/);
      assert.equal(readFileSync(indexPath, "utf8"), invalidIndex);
      assert.equal(readFileSync(transcript, "utf8"), transcriptBefore);
      assert.deepEqual(readdirSync(store.dir).sort(), filesBefore);
    });
  }
});

test("full displayed history survives compaction and reload while model context is shortened", (t) => {
  const { open } = fixture(t);
  const store = open();
  const id = store.currentId();
  const manager = store.manager(id);
  manager.appendMessage(user("Early question before compaction"));
  manager.appendMessage(answer("Early answer before compaction"));
  const keptId = manager.appendMessage(user("Recent question to keep"));
  manager.appendMessage(answer("Recent answer to keep"));
  const compactionId = manager.appendCompaction("Offline summary of early discussion", keptId, 1234);
  manager.appendMessage(user("Question after compaction"));
  manager.appendMessage(answer("Answer after compaction"));

  const reloaded = open().manager(id);
  const compaction = reloaded.getBranch().find((entry) => entry.id === compactionId);
  assert.ok(compaction && compaction.type === "compaction");
  assert.equal(compaction.firstKeptEntryId, keptId);
  assert.equal(compaction.tokensBefore, 1234);
  assert.equal(compaction.summary, "Offline summary of early discussion");
  const context = JSON.stringify(reloaded.buildSessionContext().messages);
  assert.ok(context.includes("Offline summary of early discussion"));
  assert.ok(context.includes("Recent question to keep"));
  assert.ok(context.includes("Question after compaction"));
  assert.ok(!context.includes("Early question before compaction"));
  assert.ok(!context.includes("Early answer before compaction"));
  assert.deepEqual(conversationHistory(reloaded), [
    { role: "user", text: "Early question before compaction" },
    { role: "assistant", text: "Early answer before compaction" },
    { role: "user", text: "Recent question to keep" },
    { role: "assistant", text: "Recent answer to keep" },
    { role: "user", text: "Question after compaction" },
    { role: "assistant", text: "Answer after compaction" },
  ]);
});

test("a tool-calling turn restores only its last assistant text", (t) => {
  const { open } = fixture(t);
  const store = open();
  const id = store.currentId();
  const manager = store.manager(id);
  manager.appendMessage(user([
    { type: "text", text: "Check " },
    { type: "image", data: "dGVzdA==", mimeType: "image/png" },
    { type: "text", text: "sales" },
  ]));
  manager.appendMessage(assistant([
    { type: "thinking", thinking: "private reasoning" },
    { type: "text", text: "I will look this up." },
    { type: "toolCall", id: "call-1", name: "sales", arguments: {} },
  ], "toolUse"));
  manager.appendMessage(toolResult("call-1", "sales", "internal tool result 1"));
  manager.appendMessage(assistant([
    { type: "text", text: "I will check another source." },
    { type: "toolCall", id: "call-2", name: "forecast", arguments: {} },
  ], "toolUse"));
  manager.appendMessage(toolResult("call-2", "forecast", "internal tool result 2"));
  manager.appendMessage(assistant([
    { type: "toolCall", id: "call-3", name: "verify", arguments: {} },
  ], "toolUse"));
  manager.appendMessage(toolResult("call-3", "verify", "internal tool result 3"));
  manager.appendThinkingLevelChange("off");
  manager.appendCustomMessageEntry("test-metadata", "internal custom message", false);
  manager.appendMessage(assistant([
    { type: "text", text: "Final " },
    { type: "thinking", thinking: "private final reasoning" },
    { type: "text", text: "answer." },
  ]));
  manager.appendMessage(user("Follow-up"));
  manager.appendMessage(answer("Follow-up answer."));

  const reloaded = open().manager(id);
  assert.equal(reloaded.getBranch().filter((entry) => entry.type === "message" && entry.message.role === "assistant").length, 5);
  assert.equal(reloaded.getBranch().filter((entry) => entry.type === "message" && entry.message.role === "toolResult").length, 3);
  assert.deepEqual(conversationHistory(reloaded), [
    { role: "user", text: "Check sales" },
    { role: "assistant", text: "Final answer." },
    { role: "user", text: "Follow-up" },
    { role: "assistant", text: "Follow-up answer." },
  ]);
});

test("history follows the active branch instead of displaying abandoned messages", (t) => {
  const { open } = fixture(t);
  const store = open();
  const id = store.currentId();
  const manager = store.manager(id);
  manager.appendMessage(user("Original question"));
  const forkId = manager.appendMessage(answer("Original answer"));
  const abandonedId = manager.appendMessage(user("Abandoned question"));
  manager.appendMessage(answer("Abandoned answer"));
  manager.branch(forkId);
  manager.appendMessage(user("Replacement question"));
  manager.appendMessage(answer("Replacement answer"));

  const reloaded = open().manager(id);
  assert.ok(reloaded.getEntries().some((entry) => entry.id === abandonedId));
  assert.ok(!reloaded.getBranch().some((entry) => entry.id === abandonedId));
  assert.deepEqual(conversationHistory(reloaded), [
    { role: "user", text: "Original question" },
    { role: "assistant", text: "Original answer" },
    { role: "user", text: "Replacement question" },
    { role: "assistant", text: "Replacement answer" },
  ]);
});
