import type { ChatEvent, LoginRequest, LoginResponse, MeResponse } from "@shared/index";

async function json<T>(resPromise: Promise<Response>): Promise<T> {
  const res = await resPromise;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `请求失败(${res.status})`);
  return body as T;
}

const authHeaders = (token: string) => ({ Authorization: `Bearer ${token}` });

export function apiLogin(req: LoginRequest): Promise<LoginResponse> {
  return json(fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) }));
}

export function apiMe(token: string): Promise<MeResponse> {
  return json(fetch("/api/me", { headers: authHeaders(token) }));
}

export function apiReset(token: string): Promise<{ ok: boolean }> {
  return json(fetch("/api/reset", { method: "POST", headers: authHeaders(token) }));
}

export type AuditRow = { ts: string; tool: string; ok: boolean; durationMs: number; summary: string };

export function apiAudit(token: string): Promise<{ records: AuditRow[] }> {
  return json(fetch("/api/audit", { headers: authHeaders(token) }));
}

// ---------- 驾驶舱面板(直读底座,角色过滤在服务端) ----------

export type PanelSummary = {
  scope: string;
  today: { revenue: number; target: number; achPct: number | null } | null;
  month: { revenue: number; target: number; gap: number; achPct: number | null };
  gpRateTp: number | null;
  gpRateCp3: number | null;
  openLedger: number;
};

export type DailyPanel = {
  series: { date: string; revenue: number; target: number; achPct: number }[];
  byCategory: { category: string; revenue: number; target: number }[];
  scope: string;
};

export type MonthlyPanel = {
  month: string;
  rows: { month: string; dept: string; revenue: number; target: number; gap: number; achPct: number }[];
  scope: string;
};

export type PlgpRow = {
  month: string;
  dept: string;
  revenue: number;
  cost: number;
  gp: number;
  gpRateTp: number;
  gpRateCp3: number;
  priceEffectWan: number;
  costDeviationWan: number;
};

export type MacroIndicator = { indicator: string; region: string; value: number; yoy: string; trend: string };

export type LedgerEntryDTO = {
  id: string;
  dept: string;
  owner: string;
  commitment: string;
  due: string;
  status: "open" | "done";
  createdAt: string;
};

export function apiPanel<T>(token: string, path: string): Promise<T> {
  return json(fetch(`/api/panel/${path}`, { headers: authHeaders(token) }));
}

// ---------- 问一问 / 智能简报(SSE) ----------

async function consumeSse(res: Response, onEvent: (e: ChatEvent) => void): Promise<void> {
  if (!res.ok || !res.body) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? `请求失败(${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop() ?? "";
    for (const part of parts) {
      const line = part.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      try {
        onEvent(JSON.parse(line.slice(5).trim()) as ChatEvent);
      } catch {
        // 忽略解析失败的残帧
      }
    }
  }
}

export async function apiChatStream(
  token: string,
  message: string,
  onEvent: (e: ChatEvent) => void,
): Promise<void> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  await consumeSse(res, onEvent);
}

/** 智能简报:scope=undefined 生成首屏总简报;传 ToolId 生成单面板解读 */
export async function apiBriefingStream(
  token: string,
  scope: string | undefined,
  onEvent: (e: ChatEvent) => void,
): Promise<void> {
  const res = await fetch("/api/briefing", {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ scope }),
  });
  await consumeSse(res, onEvent);
}
