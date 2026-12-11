/**
 * 服务入口:Hono 提供 REST + SSE;生产模式下静态托管 web 构建产物。
 *
 *   POST /api/login  登录(选角色)→ HMAC token
 *   GET  /api/me     身份 + 该角色可见的能力块
 *   POST /api/chat   对话(SSE 流:delta / tool_start / tool_end / done)
 *   POST /api/reset  重置当前用户会话
 *   GET  /api/audit  当前用户的工具调用审计
 *   GET  /api/health 健康检查(含当前模型)
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { ROLE_LABELS, ROLES, TOOL_LABELS, type AuditRecord, type ChatEvent, type Identity, type LoginRequest, type Role, type ToolId } from "@agent-symbiosis/shared";
import { bearerIdentity, normalizeIdentity, ownerForBrowserKey, signToken, type SessionIdentity } from "./auth.ts";
import { AuditLog } from "./audit.ts";
import { toolConfig } from "./config.ts";
import { skillConfig } from "./skills.ts";
import { env } from "./env.ts";
import { createCenterSession, currentModel, getModelRuntime, pickModelAtBoot, type SessionHolder } from "./agent/session.ts";
import { conversationHistory, identityKey, SessionStore } from "./agent/session-store.ts";
import {
  MACRO_INDICATORS,
  dayTotals,
  dailyAnalysis,
  dailySignals,
  last7Series,
  latestDates,
  ledgerStore,
  macroAnalysis,
  monthlyAnalysis,
  monthlyFourSteps,
  monthTotals,
  plgpAnalysis,
  plgpRows,
  todayStr,
} from "./base/factbase.ts";

type ScopedAuditRecord = AuditRecord & { owner?: string; dept?: string };

// AuditLog 的文件保持追加式;旧记录原样保留,接口只返回当前浏览器和身份的新记录。
class ScopedAuditLog extends AuditLog {
  override record(identity: Identity, entry: Omit<AuditRecord, "ts" | "user" | "role">): void {
    const scoped = identity as SessionIdentity;
    identityKey(scoped); // 缺 owner 时拒绝写入无法隔离的记录。
    const withScope = { ...entry, owner: scoped.owner, dept: scoped.dept };
    super.record(identity, withScope);
  }

  forIdentity(identity: SessionIdentity): AuditRecord[] {
    return (this.list(identity.user) as ScopedAuditRecord[])
      .filter((record) => record.owner === identity.owner && record.role === identity.role && record.dept === identity.dept)
      .map(({ owner: _owner, dept: _dept, ...record }) => record);
  }
}

const audit = new ScopedAuditLog();
const holders = new Map<string, SessionHolder>();
const creating = new Map<string, Promise<SessionHolder>>();
const stores = new Map<string, SessionStore>();
const busySessions = new Set<string>();
const roleRevision: Record<Role, number> = { bp: 0, manager: 0, gm: 0 };

function storeFor(identity: SessionIdentity): SessionStore {
  const key = identityKey(identity);
  let store = stores.get(key);
  if (!store) {
    store = new SessionStore(identity);
    stores.set(key, store);
  }
  return store;
}

function holderKey(identity: SessionIdentity, id: string): string {
  return `${identityKey(identity)}:${id}`;
}

function identityBusy(identity: SessionIdentity): boolean {
  const prefix = `${identityKey(identity)}:`;
  return [...busySessions].some((key) => key.startsWith(prefix));
}

function invalidateRoles(roles: Role[]): void {
  const changed = new Set(roles);
  for (const role of changed) roleRevision[role] += 1;
  for (const [key, holder] of holders) {
    if (!changed.has(holder.identity.role)) continue;
    if (holder.busy || busySessions.has(key)) holder.stale = true;
    else {
      holder.dispose();
      holders.delete(key);
    }
  }
}

const app = new Hono();

/** 面板数据边界:部门长永远锁本部门;其他角色可看全部(与工具层同一规则) */
function panelDept(identity: Identity): string | undefined {
  return identity.role === "manager" ? identity.dept : undefined;
}

function auth(c: Context): SessionIdentity | null {
  return bearerIdentity(c.req.header("Authorization"), env.tokenSecret, c.req.header("X-Browser-Key"));
}

function publicIdentity(identity: Identity): Identity {
  return identity.dept === undefined
    ? { user: identity.user, role: identity.role }
    : { user: identity.user, role: identity.role, dept: identity.dept };
}

async function ensureHolder(identity: SessionIdentity, id: string): Promise<SessionHolder> {
  const key = holderKey(identity, id);
  const existing = holders.get(key);
  if (existing && !existing.stale) return existing;
  if (existing) {
    existing.dispose();
    holders.delete(key);
  }
  const pending = creating.get(key);
  if (pending) return pending;
  const task = (async () => {
    for (;;) {
      const revision = roleRevision[identity.role];
      const holder = await createCenterSession(identity, audit, storeFor(identity).manager(id));
      if (revision !== roleRevision[identity.role]) {
        holder.dispose();
        continue;
      }
      holders.set(key, holder);
      return holder;
    }
  })();
  creating.set(key, task);
  try {
    return await task;
  } finally {
    creating.delete(key);
  }
}

// ---------- 登录 ----------

app.post("/api/login", async (c) => {
  const req = (await c.req.json<LoginRequest>().catch(() => null)) as LoginRequest | null;
  if (!req) return c.json({ error: "请求体需为 JSON" }, 400);
  const identity = normalizeIdentity(req);
  if ("error" in identity) return c.json({ error: identity.error }, 400);
  const owner = ownerForBrowserKey(req.browserKey);
  if (typeof owner !== "string") return c.json(owner, 400);
  const binding = req.browserKey === undefined ? "legacy" : "browser";
  return c.json({ token: signToken(identity, owner, binding, env.tokenSecret), identity });
});

// ---------- 身份与能力 ----------

app.get("/api/me", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  return c.json({
    identity: publicIdentity(identity),
    tools: toolConfig.matrix()[identity.role],
    skills: skillConfig.matrix()[identity.role],
  });
});

// ---------- 驾驶舱面板(直读底座,不过 LLM;与块工具同一事实库、同一边界) ----------

app.get("/api/panel/summary", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  const dept = panelDept(identity);
  const today = todayStr();
  const month = today.slice(0, 7);

  const day = dayTotals(today, dept);
  const dayAch = day ? Math.round((day.revenue / day.target) * 1000) / 10 : null;

  const mrows = monthTotals(dept).filter((m) => m.month === month);
  const mRev = mrows.reduce((s, r) => s + r.revenue, 0);
  const mTar = mrows.reduce((s, r) => s + r.target, 0);
  const mAch = mTar ? Math.round((mRev / mTar) * 1000) / 10 : null;

  let gpRateTp: number | null = null;
  let gpRateCp3: number | null = null;
  if (identity.role !== "manager") {
    const rows = plgpRows(month, dept);
    const rev = rows.reduce((s, r) => s + r.revenue, 0);
    const gpTp = rows.reduce((s, r) => s + r.gp, 0);
    const gpCp3 = rows.reduce((s, r) => s + Math.round(r.revenue * (r.gpRateCp3 / 100)), 0);
    gpRateTp = rev ? Math.round((gpTp / rev) * 1000) / 10 : null;
    gpRateCp3 = rev ? Math.round((gpCp3 / rev) * 1000) / 10 : null;
  }

  const openLedger = ledgerStore.list(dept).filter((e) => e.status === "open").length;

  return c.json({
    scope: dept ?? "全公司",
    today: day ? { revenue: day.revenue, target: day.target, achPct: dayAch } : null,
    month: { revenue: mRev, target: mTar, gap: mRev - mTar, achPct: mAch },
    gpRateTp,
    gpRateCp3,
    openLedger,
  });
});

app.get("/api/panel/daily", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  const dept = panelDept(identity);
  const dates = latestDates();
  const day = dayTotals(dates[dates.length - 1]!, dept);
  return c.json({ series: last7Series(dept), byCategory: day?.byCategory ?? [], scope: dept ?? "全公司" });
});

app.get("/api/panel/monthly", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  const dept = panelDept(identity);
  const month = todayStr().slice(0, 7);
  const rows = monthTotals(dept).filter((m) => m.month === month);
  return c.json({ month, rows, scope: dept ?? "全公司" });
});

app.get("/api/panel/plgp", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  if (identity.role === "manager") return c.json({ error: "部门长无 PL/GP 视图" }, 403);
  const dept = panelDept(identity);
  const month = todayStr().slice(0, 7);
  return c.json({ month, rows: plgpRows(month, dept), scope: dept ?? "全公司" });
});

app.get("/api/panel/macro", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  if (identity.role === "manager") return c.json({ error: "部门长无宏观视图" }, 403);
  return c.json({ indicators: MACRO_INDICATORS });
});

app.get("/api/panel/ledger", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  const dept = panelDept(identity);
  return c.json({ entries: ledgerStore.list(dept), scope: dept ?? "全公司" });
});

// ---------- 对话(SSE) ----------

app.post("/api/chat", async (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  // 在任何异步操作前创建 signal,才能观察响应头发送前的断线。
  const signal = c.req.raw.signal;
  if (!currentModel()) {
    return c.json(
      { error: "未配置模型凭据:请为服务进程注入 API key 环境变量(如 ANTHROPIC_API_KEY)后重启" },
      500,
    );
  }
  const body = await c.req.json<{ message?: string }>().catch(() => null);
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) return c.json({ error: "message 不能为空" }, 400);

  const store = storeFor(identity);
  const id = c.req.query("sessionId") ?? store.currentId();
  if (!store.has(id)) return c.json({ error: "会话不存在" }, 404);
  const key = holderKey(identity, id);
  if (busySessions.has(key)) return c.json({ error: "上一条还在回答,请稍候" }, 409);
  // 在异步创建会话前占位,避免并发请求同时操作同一 JSONL。
  busySessions.add(key);
  let disconnected = signal.aborted;
  let abortStream: (() => void) | undefined;
  const onDisconnect = () => { disconnected = true; abortStream?.(); };
  signal.addEventListener("abort", onDisconnect, { once: true });
  if (signal.aborted) onDisconnect();
  let holder: SessionHolder;
  try {
    holder = await ensureHolder(identity, id);
    holder.busy = true;
  } catch (err) {
    signal.removeEventListener("abort", onDisconnect);
    busySessions.delete(key);
    console.error("[session] 创建失败", err);
    return c.json({ error: "会话创建失败,请稍后重试" }, 500);
  }

  const release = () => {
    holder.busy = false;
    busySessions.delete(key);
    if (holder.stale && holders.get(key) === holder) {
      holder.dispose();
      holders.delete(key);
    }
  };
  if (disconnected || signal.aborted) {
    signal.removeEventListener("abort", onDisconnect);
    release();
    return new Response(null, { status: 499 });
  }

  return streamSSE(c, async (stream) => {
    abortStream = () => stream.abort();
    stream.onAbort(() => { disconnected = true; });
    if (signal.aborted) onDisconnect();
    let closed = false;
    const unsub = holder.subscribe((e) => {
      if (closed || disconnected) return;
      void stream.writeSSE({ data: JSON.stringify(e) }).catch(() => {});
    });
    let terminal: ChatEvent | undefined;
    try {
      if (!disconnected) {
        const priorUsers = holder.sessionManager.getBranch().filter((entry) => entry.type === "message" && entry.message.role === "user").length;
        // 模型运行及压缩期间必须保持锁,即使客户端已经断线。
        await holder.session.prompt(message, { expandPromptTemplates: false });
        const branch = holder.sessionManager.getBranch();
        const userCount = branch.filter((entry) => entry.type === "message" && entry.message.role === "user").length;
        const last = conversationHistory(holder.sessionManager).at(-1);
        // Pi 的 getLastAssistantText 会跨轮寻找旧回答;本轮没有完成时不能把旧回答当成新结果。
        terminal = userCount > priorUsers && last?.role === "assistant"
          ? { type: "done", text: last.text }
          : { type: "error", message: "本次回答未完成,请重试。" };
      }
    } catch (err) {
      terminal = { type: "error", message: String(err) };
    } finally {
      closed = true;
      unsub();
      // 清理不能等待断线后可能永不返回的 SSE 写入。
      release();
    }
    try {
      if (terminal && !disconnected && !signal.aborted) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const completed = await Promise.race([
            stream.writeSSE({ data: JSON.stringify(terminal) }).then(() => true, () => false),
            new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), 2_000); }),
          ]);
          if (!completed) stream.abort();
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
    } finally {
      signal.removeEventListener("abort", onDisconnect);
      abortStream = undefined;
    }
  });
});


// ---------- 块的专属界面与分析(图右两栏:界面生成 + 分析;确定性产出,非 LLM) ----------

/** 块级权限:manager 不可见 plgp/macro;越权 403 */
function blockGuard(c: Context, toolId: "plgp" | "macro"): Identity | null {
  const identity = auth(c);
  if (!identity) return null;
  if (identity.role === "manager") {
    c.json({ error: "部门长无此块视图" }, 403);
    return null;
  }
  return identity;
}

app.get("/api/block/daily", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  const dept = panelDept(identity);
  const dates = latestDates();
  const day = dayTotals(dates[dates.length - 1]!, dept);
  return c.json({
    scope: dept ?? "全公司",
    today: day,
    series: last7Series(dept),
    signals: dailySignals(dept).signals,
    analysis: dailyAnalysis(dept),
  });
});

app.get("/api/block/monthly", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  const dept = panelDept(identity);
  const month = todayStr().slice(0, 7);
  return c.json({ month, scope: dept ?? "全公司", steps: monthlyFourSteps(month, dept), analysis: monthlyAnalysis(month, dept) });
});

app.get("/api/block/plgp", (c) => {
  const identity = blockGuard(c, "plgp");
  if (!identity) return c.json({ error: "未登录或无权限" }, identity ? 403 : 401);
  const dept = panelDept(identity);
  const month = todayStr().slice(0, 7);
  return c.json({ month, scope: dept ?? "全公司", rows: plgpRows(month, dept), analysis: plgpAnalysis(month, dept) });
});

app.get("/api/block/macro", (c) => {
  const identity = blockGuard(c, "macro");
  if (!identity) return c.json({ error: "未登录或无权限" }, identity ? 403 : 401);
  return c.json({ indicators: MACRO_INDICATORS, analysis: macroAnalysis() });
});

app.get("/api/block/ledger", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  const dept = panelDept(identity);
  return c.json({ entries: ledgerStore.list(dept), scope: dept ?? "全公司" });
});


// ---------- 配置:角色 × 工具矩阵(参谋部专属;变更即审计 + 受影响会话重建) ----------

app.get("/api/config/tools", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  return c.json({ matrix: toolConfig.matrix(), defaults: toolConfig.defaults() });
});

app.put("/api/config/tools", async (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  if (identity.role !== "bp") return c.json({ error: "仅参谋部可修改工具配置" }, 403);
  const body = await c.req.json<{ changes?: { role: Role; tools: ToolId[] }[] }>().catch(() => null);
  const changes = body?.changes;
  if (!Array.isArray(changes) || !changes.length) return c.json({ error: "缺少 changes" }, 400);
  const allIds = Object.keys(TOOL_LABELS) as ToolId[];
  for (const ch of changes) {
    if (!ch || !ROLES.includes(ch.role)) return c.json({ error: "包含未知角色" }, 400);
    if (!Array.isArray(ch.tools) || ch.tools.some((t) => !allIds.includes(t))) {
      return c.json({ error: "包含未知工具" }, 400);
    }
  }
  if (new Set(changes.map((ch) => ch.role)).size !== changes.length) return c.json({ error: "角色不能重复" }, 400);
  const old = toolConfig.matrix();
  const changed = changes.filter((ch) => JSON.stringify([...new Set(ch.tools)].sort()) !== JSON.stringify([...old[ch.role]].sort()));
  try {
    if (changed.length) toolConfig.setMany(changed);
  } catch (err) {
    console.error("[config] 工具配置保存失败", err);
    return c.json({ error: "工具配置保存失败,请检查服务日志" }, 500);
  }
  invalidateRoles(changed.map((ch) => ch.role));
  for (const ch of changed) {
    audit.record(identity, {
      tool: "config.tools",
      args: { role: ch.role, tools: ch.tools },
      ok: true,
      durationMs: 0,
      summary: `角色 ${ROLE_LABELS[ch.role]} 工具集更新为 ${ch.tools.length} 项`,
    });
  }
  return c.json({ ok: true, matrix: toolConfig.matrix() });
});


// ---------- 会话列表、选择和完整历史 ----------

app.get("/api/chat/sessions", async (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  const store = storeFor(identity);
  return c.json({ sessions: await store.list(), currentId: store.currentId() });
});

app.post("/api/chat/sessions", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  if (identityBusy(identity)) return c.json({ error: "回答进行中,请稍后新建会话" }, 409);
  return c.json({ id: storeFor(identity).create() });
});

app.post("/api/chat/sessions/:id/select", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  if (identityBusy(identity)) return c.json({ error: "回答进行中,请稍后切换会话" }, 409);
  const id = c.req.param("id");
  if (!storeFor(identity).select(id)) return c.json({ error: "会话不存在" }, 404);
  return c.json({ id });
});

app.get("/api/chat/history", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  const store = storeFor(identity);
  const id = c.req.query("sessionId") ?? store.currentId();
  if (!store.has(id)) return c.json({ error: "会话不存在" }, 404);
  const key = holderKey(identity, id);
  const manager = holders.get(key)?.sessionManager ?? store.manager(id);
  return c.json({ sessionId: id, messages: conversationHistory(manager), busy: busySessions.has(key) });
});


// ---------- 配置:角色 × 技能矩阵 ----------

app.get("/api/config/skills", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  if (identity.role !== "bp") return c.json({ error: "仅参谋部可查看技能配置" }, 403);
  return c.json({ matrix: skillConfig.matrix(), defaults: skillConfig.defaults(), skills: skillConfig.list() });
});

app.put("/api/config/skills", async (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  if (identity.role !== "bp") return c.json({ error: "仅参谋部可修改技能配置" }, 403);
  const body = await c.req.json<{ changes?: { role: Role; skills: string[] }[] }>().catch(() => null);
  const changes = body?.changes;
  if (!Array.isArray(changes) || !changes.length) return c.json({ error: "缺少 changes" }, 400);
  const known = new Set(skillConfig.list().map((d) => d.name));
  for (const ch of changes) {
    if (!ch || !ROLES.includes(ch.role)) return c.json({ error: "包含未知角色" }, 400);
    if (!Array.isArray(ch.skills)) return c.json({ error: "skills 需为数组" }, 400);
    if (ch.skills.some((x) => !known.has(x))) return c.json({ error: "包含未知技能" }, 400);
    if (new Set(ch.skills).size !== ch.skills.length) return c.json({ error: "技能不能重复" }, 400);
  }
  if (new Set(changes.map((ch) => ch.role)).size !== changes.length) return c.json({ error: "角色不能重复" }, 400);
  const old = skillConfig.matrix();
  const changed = changes.filter((ch) => JSON.stringify([...new Set(ch.skills)].sort()) !== JSON.stringify([...old[ch.role]].sort()));
  try {
    if (changed.length) skillConfig.setMany(changed);
  } catch (err) {
    console.error("[config] 技能配置保存失败", err);
    return c.json({ error: "技能配置保存失败,请检查服务日志" }, 500);
  }
  invalidateRoles(changed.map((ch) => ch.role));
  for (const ch of changed) {
    audit.record(identity, {
      tool: "config.skills",
      args: { role: ch.role, skills: ch.skills },
      ok: true,
      durationMs: 0,
      summary: `角色 ${ROLE_LABELS[ch.role]} 技能更新为 ${ch.skills.length} 项`,
    });
  }
  return c.json({ ok: true, matrix: skillConfig.matrix() });
});

// ---------- 会话重置 / 审计 / 健康 ----------

// 兼容旧客户端:重置改为新建会话,保留历史记录。
app.post("/api/reset", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  if (identityBusy(identity)) return c.json({ error: "回答进行中,请稍后新建会话" }, 409);
  return c.json({ ok: true, id: storeFor(identity).create() });
});

app.get("/api/audit", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  return c.json({ records: audit.forIdentity(identity) });
});

app.get("/api/health", (c) => {
  const m = currentModel();
  return c.json({
    ok: true,
    model: m ? `${m.provider}/${m.id}` : null,
    thinkingLevel: env.thinkingLevel,
    sessions: holders.size,
  });
});

// ---------- 静态托管(web 构建产物存在时) ----------

if (existsSync(resolve(process.cwd(), env.webDist))) {
  app.use("*", serveStatic({ root: env.webDist }));
  app.get("*", serveStatic({ root: env.webDist, path: "/index.html" }));
  console.log(`[static] 托管 ${env.webDist}`);
}

// ---------- 启动 ----------

const rt = await getModelRuntime();
const model = await pickModelAtBoot();
if (!model) {
  console.warn("[model] ⚠️ 没有可用模型:请为服务进程注入 API key(如 ANTHROPIC_API_KEY)或运行 `pi` 完成登录后重启");
} else {
  console.log(`[model] 使用 ${model.provider}/${model.id}(thinking=${env.thinkingLevel})`);
}

serve({ fetch: app.fetch, port: env.port, hostname: env.host }, (info) => {
  console.log(`[agent-symbiosis] 中央智能体服务已启动:http://localhost:${info.port}`);
});
