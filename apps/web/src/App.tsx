import { useEffect, useRef, useState } from "react";
import {
  DEPTS,
  ROLE_LABELS,
  ROLES,
  TOOL_LABELS,
  type ChatEvent,
  type Identity,
  type LoginRequest,
  type MeResponse,
  type Role,
} from "@shared/index";
import { apiAudit, apiChatStream, apiLogin, apiMe, apiReset, type AuditRow } from "./api.ts";

type Msg =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | { kind: "tool"; tool: string; label: string; args: string; state: "running" | "ok" | "fail"; summary?: string; durationMs?: number };

const AUTH_KEY = "agent-symbiosis.auth";

export default function App() {
  const [auth, setAuth] = useState<{ token: string; identity: Identity } | null>(
    () => JSON.parse(localStorage.getItem(AUTH_KEY) ?? "null"),
  );
  const [me, setMe] = useState<MeResponse | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [auditRows, setAuditRows] = useState<AuditRow[] | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs, auditRows]);

  useEffect(() => {
    if (!auth) return;
    apiMe(auth.token)
      .then(setMe)
      .catch(() => {
        localStorage.removeItem(AUTH_KEY);
        setAuth(null);
        setMe(null);
      });
  }, [auth]);

  if (!auth) return <LoginView onLogin={(a) => { localStorage.setItem(AUTH_KEY, JSON.stringify(a)); setAuth(a); }} />;
  const token = auth.token;
  const tools = me?.tools ?? [];

  async function send() {
    const message = input.trim();
    if (!message || busy) return;
    setError("");
    setBusy(true);
    setInput("");
    const assistantIdx = msgs.length + 1;
    setMsgs((m) => [...m, { kind: "user", text: message }, { kind: "assistant", text: "" }]);
    try {
      await apiChatStream(token, message, (e: ChatEvent) => {
        setMsgs((m) => {
          const next = [...m];
          if (e.type === "delta") {
            const target = next[assistantIdx];
            if (target?.kind === "assistant") next[assistantIdx] = { ...target, text: target.text + e.text };
          } else if (e.type === "tool_start") {
            next.push({ kind: "tool", tool: e.tool, label: e.label, args: JSON.stringify(e.args), state: "running" });
          } else if (e.type === "tool_end") {
            const idx = next.findLastIndex((x) => x.kind === "tool" && x.tool === e.tool && x.state === "running");
            if (idx >= 0) next[idx] = { ...next[idx], kind: "tool", tool: e.tool, label: (next[idx] as Extract<Msg, { kind: "tool" }>).label, args: (next[idx] as Extract<Msg, { kind: "tool" }>).args, state: e.ok ? "ok" : "fail", summary: e.summary, durationMs: e.durationMs };
          } else if (e.type === "done") {
            next[assistantIdx] = { kind: "assistant", text: e.text };
          } else if (e.type === "error") {
            setError(e.message);
          }
          return next;
        });
      });
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  }

  async function toggleAudit() {
    if (auditRows) {
      setAuditRows(null);
      return;
    }
    try {
      const { records } = await apiAudit(token);
      setAuditRows(records.reverse());
    } catch (err) {
      setError(String(err));
    }
  }

  async function reset() {
    await apiReset(token).catch(() => {});
    setMsgs([]);
    setAuditRows(null);
  }

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="logo">⊕</span>
          <div>
            <div className="title">中央智能体</div>
            <div className="sub">Agent Symbiosis · 人机共生演示</div>
          </div>
        </div>
        <div className="who">
          <span className="badge">{ROLE_LABELS[auth.identity.role]}</span>
          <span className="name">{auth.identity.user}{auth.identity.dept ? ` · ${auth.identity.dept}` : ""}</span>
        </div>
      </header>

      <div className="toolsbar">
        <span className="dim">我的能力块:</span>
        {tools.map((t) => (
          <span key={t} className="chip">{TOOL_LABELS[t]}</span>
        ))}
        <span className="spacer" />
        <button className="ghost" onClick={toggleAudit}>{auditRows ? "收起审计" : "审计日志"}</button>
        <button className="ghost" onClick={reset}>重置会话</button>
        <button className="ghost" onClick={() => { localStorage.removeItem(AUTH_KEY); location.reload(); }}>退出</button>
      </div>

      {auditRows && (
        <div className="audit">
          {auditRows.length === 0 ? (
            <div className="dim">暂无调用记录</div>
          ) : (
            auditRows.map((r, i) => (
              <div key={i} className="audit-row">
                <span className="dim">{new Date(r.ts).toLocaleTimeString()}</span>
                <span className={r.ok ? "ok" : "err"}>{r.ok ? "✓" : "✗"}</span>
                <span className="mono">{r.tool}</span>
                <span className="dim">{r.durationMs}ms</span>
                <span>{r.summary}</span>
              </div>
            ))
          )}
        </div>
      )}

      <main className="chat">
        {msgs.length === 0 && (
          <div className="empty">
            <p>人只跟中央对话;中央按需调度下面的块。</p>
            <p className="dim">试试:「这个月差多少,为什么?」「华东日销赶得上节奏线吗?」「把我们答应华南的直播专场记到台账」</p>
          </div>
        )}
        {msgs.map((m, i) =>
          m.kind === "user" ? (
            <div key={i} className="row user"><div className="bubble user">{m.text}</div></div>
          ) : m.kind === "assistant" ? (
            m.text ? <div key={i} className="row"><div className="bubble ai">{m.text}</div></div> : null
          ) : (
            <div key={i} className={`toolcard ${m.state}`}>
              <div className="toolhead">
                <span className="toolstate">{m.state === "running" ? "⟳" : m.state === "ok" ? "✓" : "✗"}</span>
                <b>{m.label}</b>
                <span className="dim mono">{m.tool}</span>
                {m.durationMs != null && <span className="dim">{m.durationMs}ms</span>}
              </div>
              <div className="mono dim small">{m.args}</div>
              {m.summary && <div className={m.state === "fail" ? "err" : ""}>{m.summary}</div>}
            </div>
          ),
        )}
        {busy && <div className="dim thinking">中央调度中…</div>}
        <div ref={bottomRef} />
      </main>

      {error && <div className="errorbar">{error}</div>}

      <footer className="composer">
        <input
          value={input}
          placeholder={busy ? "调度中…" : "问点什么…"}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && send()}
          disabled={busy}
        />
        <button onClick={send} disabled={busy || !input.trim()}>发送</button>
      </footer>
    </div>
  );
}

function LoginView({ onLogin }: { onLogin: (a: { token: string; identity: Identity }) => void }) {
  const [user, setUser] = useState("");
  const [role, setRole] = useState<Role>("bp");
  const [dept, setDept] = useState<string>(DEPTS[0]);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit() {
    setLoading(true);
    setErr("");
    try {
      const req: LoginRequest = { user, role, dept: role === "manager" ? dept : undefined };
      onLogin(await apiLogin(req));
    } catch (e) {
      setErr(String(e instanceof Error ? e.message : e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login">
      <h1>⊕ Agent Symbiosis</h1>
      <p className="dim">选择你的身份登录——不同角色,不同的能力块与数据边界。</p>
      <input value={user} placeholder="你的名字" onChange={(e) => setUser(e.target.value)} />
      <div className="roles">
        {ROLES.map((r) => (
          <button key={r} className={`rolecard ${role === r ? "on" : ""}`} onClick={() => setRole(r)}>
            <b>{ROLE_LABELS[r]}</b>
            <span className="dim">
              {r === "bp" && "参谋部 · 看全貌,管台账"}
              {r === "manager" && "部门长 · 只看本部门"}
              {r === "gm" && "总经理 · 全局结论"}
            </span>
          </button>
        ))}
      </div>
      {role === "manager" && (
        <div className="deptrow">
          <span className="dim">管辖部门:</span>
          {DEPTS.map((d) => (
            <button key={d} className={`chip ${dept === d ? "on" : ""}`} onClick={() => setDept(d)}>{d}</button>
          ))}
        </div>
      )}
      {err && <div className="errorbar">{err}</div>}
      <button className="primary" disabled={!user.trim() || loading} onClick={submit}>
        {loading ? "登录中…" : "进入中央对话"}
      </button>
    </div>
  );
}
