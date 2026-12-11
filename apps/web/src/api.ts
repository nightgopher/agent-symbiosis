import type { ChatEvent, Identity, LoginRequest, LoginResponse, MeResponse, Role, RoleToolMatrix, ToolId } from "@shared/index";

async function json<T>(resPromise: Promise<Response>): Promise<T> {
  const res = await resPromise;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `请求失败(${res.status})`);
  return body as T;
}

const BROWSER_KEY_STORAGE = "agent-symbiosis.browser-key";

function browserKey(): string {
  const saved = localStorage.getItem(BROWSER_KEY_STORAGE);
  if (saved && /^[0-9a-f]{64}$/.test(saved)) return saved;
  // 不使用 Math.random 或临时内存回退:密钥必须不可预测且能跨登录恢复。
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  localStorage.setItem(BROWSER_KEY_STORAGE, key);
  if (localStorage.getItem(BROWSER_KEY_STORAGE) !== key) throw new Error("无法保存浏览器密钥,请检查浏览器存储设置");
  return key;
}

const authHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, "X-Browser-Key": browserKey() });

export function apiLogin(req: LoginRequest): Promise<LoginResponse> {
  return json(fetch("/api/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...req, browserKey: browserKey() }),
  }));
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

// ---------- 块的专属界面与分析(/api/block/*,确定性产出) ----------

export type SignalDTO = { name: string; status: "good" | "warn" | "risk"; headline: string; detail: string };
export type LedgerEntryDTO2 = LedgerEntryDTO;

export type DailyBlockData = {
  scope: string;
  today: { revenue: number; target: number; byCategory: { category: string; revenue: number; target: number }[] } | null;
  series: { date: string; revenue: number; target: number; achPct: number }[];
  signals: SignalDTO[];
  analysis: string[];
};

export type FourSteps = {
  total: { revenue: number; target: number; gap: number; achPct: number };
  byDept: { dept: string; revenue: number; target: number; gap: number; achPct: number }[];
  byCategory: { category: string; revenue: number; target: number; gap: number }[];
  why: { worstCategory: string; worstDept: string };
  who: LedgerEntryDTO[];
  doneCount: number;
};

export type MonthlyBlockData = { month: string; scope: string; steps: FourSteps; analysis: string[] };
export type PlgpBlockData = { month: string; scope: string; rows: PlgpRow[]; analysis: string[] };
export type MacroBlockData = { indicators: MacroIndicator[]; analysis: string[] };
export type LedgerBlockData = { entries: LedgerEntryDTO[]; scope: string };

export function apiBlock<T>(token: string, path: string): Promise<T> {
  return json(fetch(`/api/block/${path}`, { headers: authHeaders(token) }));
}

// ---------- 配置:角色 × 工具矩阵 ----------

export type ToolConfigChange = { role: Role; tools: ToolId[] };

export function apiConfigTools(token: string): Promise<{ matrix: RoleToolMatrix; defaults: RoleToolMatrix }> {
  return json(fetch("/api/config/tools", { headers: authHeaders(token) }));
}

export function apiPutConfigTools(
  token: string,
  changes: ToolConfigChange[],
): Promise<{ ok: boolean; matrix: RoleToolMatrix }> {
  return json(
    fetch("/api/config/tools", {
      method: "PUT",
      headers: { ...authHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({ changes }),
    }),
  );
}

// ---------- 配置:角色 × 技能矩阵 ----------

export type SkillDefDTO = { name: string; description: string; body: string };

export function apiConfigSkills(
  token: string,
): Promise<{ matrix: Record<Role, string[]>; defaults: Record<Role, string[]>; skills: SkillDefDTO[] }> {
  return json(fetch("/api/config/skills", { headers: authHeaders(token) }));
}

export function apiPutConfigSkills(
  token: string,
  changes: { role: Role; skills: string[] }[],
): Promise<{ ok: boolean; matrix: Record<Role, string[]> }> {
  return json(
    fetch("/api/config/skills", {
      method: "PUT",
      headers: { ...authHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({ changes }),
    }),
  );
}

// ---------- 问一问 / 智能简报(SSE) ----------

export type ChatSessionDTO = { id: string; title: string; updatedAt: string };
export type ChatHistoryDTO = {
  sessionId: string;
  messages: { role: "user" | "assistant"; text: string }[];
  busy: boolean;
};

export async function apiChatSessions(token: string): Promise<{ sessions: ChatSessionDTO[]; currentId: string }> {
  const data = await json<{ sessions: ChatSessionDTO[]; currentId: string }>(
    fetch("/api/chat/sessions", { headers: authHeaders(token) }),
  );
  if (!Array.isArray(data.sessions) || typeof data.currentId !== "string" || !data.currentId ||
      data.sessions.some((s) => !s || typeof s.id !== "string" || typeof s.title !== "string" || typeof s.updatedAt !== "string")) {
    throw new Error("服务端返回的会话列表格式不正确");
  }
  return data;
}

async function chatSessionId(res: Promise<Response>): Promise<{ id: string }> {
  const data = await json<{ id: string }>(res);
  if (typeof data.id !== "string" || !data.id) throw new Error("服务端未返回有效的会话 ID");
  return data;
}

export function apiCreateChatSession(token: string): Promise<{ id: string }> {
  return chatSessionId(fetch("/api/chat/sessions", { method: "POST", headers: authHeaders(token) }));
}

export function apiSelectChatSession(token: string, id: string): Promise<{ id: string }> {
  return chatSessionId(fetch(`/api/chat/sessions/${encodeURIComponent(id)}/select`, {
    method: "POST",
    headers: authHeaders(token),
  }));
}

export async function apiChatHistory(token: string, sessionId: string): Promise<ChatHistoryDTO> {
  const data = await json<ChatHistoryDTO>(fetch(`/api/chat/history?${new URLSearchParams({ sessionId })}`, {
    headers: authHeaders(token),
  }));
  if (data.sessionId !== sessionId || typeof data.busy !== "boolean" || !Array.isArray(data.messages) ||
      data.messages.some((m) => !m || (m.role !== "user" && m.role !== "assistant") || typeof m.text !== "string")) {
    throw new Error("服务端返回的会话历史格式不正确或会话不匹配");
  }
  return data;
}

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

/** 对话 SSE:服务端事件 delta / tool_start / tool_end / done / error */
export async function apiChatStream(
  token: string,
  message: string,
  sessionId: string,
  onEvent: (e: ChatEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/chat?${new URLSearchParams({ sessionId })}`, {
    method: "POST",
    headers: { ...authHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
    signal,
  });
  await consumeSse(res, onEvent);
}
