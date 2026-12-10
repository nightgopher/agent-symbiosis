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
import { ROLE_LABELS, ROLE_TOOLS, type ChatEvent, type Identity, type LoginRequest } from "@agent-symbiosis/shared";
import { bearerIdentity, normalizeIdentity, signToken } from "./auth.ts";
import { AuditLog } from "./audit.ts";
import { env } from "./env.ts";
import { createCenterSession, currentModel, getModelRuntime, pickModelAtBoot, runBriefing, type SessionHolder } from "./agent/session.ts";
import {
  MACRO_INDICATORS,
  dayTotals,
  last7Series,
  latestDates,
  ledgerStore,
  monthTotals,
  plgpRows,
  todayStr,
} from "./base/factbase.ts";

const audit = new AuditLog();
const holders = new Map<string, SessionHolder>();
/** 简报并发保护:同一用户同时只跑一个简报 */
const briefingBusy = new Set<string>();

const app = new Hono();

/** 面板数据边界:部门长永远锁本部门;其他角色可看全部(与工具层同一规则) */
function panelDept(identity: Identity): string | undefined {
  return identity.role === "manager" ? identity.dept : undefined;
}

function auth(c: Context): Identity | null {
  return bearerIdentity(c.req.header("Authorization"), env.tokenSecret);
}

async function ensureHolder(identity: Identity): Promise<SessionHolder> {
  const existing = holders.get(identity.user);
  if (existing) return existing;
  const holder = await createCenterSession(identity, audit);
  holders.set(identity.user, holder);
  console.log(`[session] 为 ${identity.user}(${ROLE_LABELS[identity.role]})创建中央会话,工具: ${ROLE_TOOLS[identity.role].join(", ")}`);
  return holder;
}

// ---------- 登录 ----------

app.post("/api/login", async (c) => {
  const req = (await c.req.json<LoginRequest>().catch(() => null)) as LoginRequest | null;
  if (!req) return c.json({ error: "请求体需为 JSON" }, 400);
  const identity = normalizeIdentity(req);
  if ("error" in identity) return c.json({ error: identity.error }, 400);
  return c.json({ token: signToken(identity, env.tokenSecret), identity });
});

// ---------- 身份与能力 ----------

app.get("/api/me", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  return c.json({ identity, tools: ROLE_TOOLS[identity.role] });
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
  if (!currentModel()) {
    return c.json(
      { error: "未配置模型凭据:请为服务进程注入 API key 环境变量(如 ANTHROPIC_API_KEY)后重启" },
      500,
    );
  }
  const body = await c.req.json<{ message?: string }>().catch(() => null);
  const message = body?.message?.trim();
  if (!message) return c.json({ error: "message 不能为空" }, 400);

  const holder = await ensureHolder(identity);
  if (holder.busy) {
    // pi 语义:并发 prompt 必须显式选 steer/followUp;demo 从简,直接拒绝并提示
    return c.json({ error: "上一条还在回答,请稍候(生产可升级为 steer/followUp 队列)" }, 409);
  }

  return streamSSE(c, async (stream) => {
    let closed = false;
    const unsub = holder.subscribe((e) => {
      if (closed) return;
      void stream.writeSSE({ data: JSON.stringify(e) }).catch(() => {});
    });
    try {
      holder.busy = true;
      await holder.session.prompt(message);
      closed = true;
      await stream.writeSSE({
        data: JSON.stringify({
          type: "done",
          text: holder.session.getLastAssistantText() ?? "",
        } satisfies ChatEvent),
      });
    } catch (err) {
      await stream.writeSSE({
        data: JSON.stringify({ type: "error", message: String(err) } satisfies ChatEvent),
      });
    } finally {
      unsub();
      closed = true;
      holder.busy = false;
    }
  });
});

// ---------- 智能简报(一次性 agent 任务:首屏简报 / 面板解读) ----------

app.post("/api/briefing", async (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  if (!currentModel()) return c.json({ error: "未配置模型凭据" }, 500);
  const body = await c.req.json<{ scope?: string }>().catch(() => ({}) as { scope?: string });
  const rawScope = body?.scope;
  const scope =
    rawScope && ROLE_TOOLS[identity.role].includes(rawScope as never) ? (rawScope as import("@agent-symbiosis/shared").ToolId) : undefined;
  if (briefingBusy.has(identity.user)) {
    return c.json({ error: "已有一个简报在生成中" }, 409);
  }

  return streamSSE(c, async (stream) => {
    let closed = false;
    const emit = (e: import("@agent-symbiosis/shared").ChatEvent) => {
      if (closed) return;
      void stream.writeSSE({ data: JSON.stringify(e) }).catch(() => {});
    };
    briefingBusy.add(identity.user);
    try {
      const { text, dispose } = await runBriefing(identity, audit, emit, scope);
      closed = true;
      await stream.writeSSE({
        data: JSON.stringify({ type: "done", text } satisfies import("@agent-symbiosis/shared").ChatEvent),
      });
      dispose();
    } catch (err) {
      await stream.writeSSE({
        data: JSON.stringify({ type: "error", message: String(err) } satisfies import("@agent-symbiosis/shared").ChatEvent),
      });
    } finally {
      briefingBusy.delete(identity.user);
      closed = true;
    }
  });
});

// ---------- 会话重置 / 审计 / 健康 ----------

app.post("/api/reset", async (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  holders.get(identity.user)?.dispose();
  holders.delete(identity.user);
  return c.json({ ok: true });
});

app.get("/api/audit", (c) => {
  const identity = auth(c);
  if (!identity) return c.json({ error: "未登录" }, 401);
  return c.json({ records: audit.list(identity.user) });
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

serve({ fetch: app.fetch, port: env.port }, (info) => {
  console.log(`[agent-symbiosis] 中央智能体服务已启动:http://localhost:${info.port}`);
});
