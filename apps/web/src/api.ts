import type { ChatEvent, LoginRequest, LoginResponse, MeResponse } from "@shared/index";

async function json<T>(resPromise: Promise<Response>): Promise<T> {
  const res = await resPromise;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `请求失败(${res.status})`);
  return body as T;
}

export function apiLogin(req: LoginRequest): Promise<LoginResponse> {
  return json(fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) }));
}

export function apiMe(token: string): Promise<MeResponse> {
  return json(fetch("/api/me", { headers: { Authorization: `Bearer ${token}` } }));
}

export function apiReset(token: string): Promise<{ ok: boolean }> {
  return json(fetch("/api/reset", { method: "POST", headers: { Authorization: `Bearer ${token}` } }));
}

export type AuditRow = { ts: string; tool: string; ok: boolean; durationMs: number; summary: string };

export function apiAudit(token: string): Promise<{ records: AuditRow[] }> {
  return json(fetch("/api/audit", { headers: { Authorization: `Bearer ${token}` } }));
}

/** 消费服务端 SSE 聊天流 */
export async function apiChatStream(
  token: string,
  message: string,
  onEvent: (e: ChatEvent) => void,
): Promise<void> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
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
        // 忽略解析失败的心跳/残帧
      }
    }
  }
}
