/**
 * 问一问 · 全页对话工作台(对标 MevoAgent ChatView 的形态)
 *
 * - Claude 式排版:助手消息全宽 + 左边框,完整 Markdown 渲染
 * - 流式光标 + 已耗时计时 + 模型徽章
 * - 工具调用链内联可见(调用块 → 结果摘要),答毕给追问建议
 * - 服务端保存对话文字;本标签页按身份和会话缓存图表、工具轨迹
 */

import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { EChartsOption } from "echarts";
import { ROLE_LABELS, TOOL_LABELS, type ChartSpec, type ChatEvent, type Identity, type ToolId } from "@shared/index";
import {
  apiChatHistory,
  apiChatSessions,
  apiChatStream,
  apiCreateChatSession,
  apiSelectChatSession,
  type ChatHistoryDTO,
  type ChatSessionDTO,
} from "../api.ts";
import { Chart } from "./Chart.tsx";

type ToolRow = { tool: ToolId | string; label: string; state: "running" | "ok" | "fail" | "unknown"; summary?: string; durationMs?: number };
type Msg = { role: "user" | "assistant"; text: string; tools: ToolRow[]; charts: ChartSpec[]; notices?: string[]; streaming?: boolean; error?: string };

/** ChartSpec → ECharts 配置(趋势/对比/占比三种) */
function chartOption(c: ChartSpec): EChartsOption {
  const unit = c.unit ?? "";
  if (c.chart_type === "pie") {
    return {
      tooltip: { trigger: "item" },
      legend: { bottom: 0, textStyle: { color: "#5a5d63" } },
      series: [
        {
          type: "pie",
          radius: ["38%", "66%"],
          data: c.x_labels.map((name, i) => ({ name, value: c.series[0]?.data[i] ?? 0 })),
          label: { formatter: "{b}: {d}%", color: "#5a5d63" },
        },
      ],
    };
  }
  return {
    grid: { left: 8, right: 16, top: 32, bottom: 0, containLabel: true },
    tooltip: { trigger: "axis", backgroundColor: "#ffffff", borderColor: "#e2e2e2", textStyle: { color: "#262626", fontSize: 12 } },
    legend: { top: 0, right: 0, itemWidth: 14, textStyle: { color: "#5a5d63" } },
    xAxis: { type: "category", data: c.x_labels, axisLine: { lineStyle: { color: "#e1e2e5" } }, axisLabel: { color: "#5a5d63" } },
    yAxis: {
      type: "value",
      axisLabel: { color: "#5a5d63", formatter: unit ? `{value} ${unit}` : "{value}" },
      splitLine: { lineStyle: { color: "#eeeff1" } },
    },
    series: c.series.map((s, i) => ({
      name: s.name,
      type: c.chart_type === "line" ? "line" : "bar",
      data: s.data,
      smooth: c.chart_type === "line",
      itemStyle: { color: i === 0 ? "#1d4ed8" : i === 1 ? "#b9c0cc" : i === 2 ? "#92400e" : "#6f7278" },
      ...(c.chart_type === "line" && i === 0 ? { areaStyle: { color: "rgba(29,78,216,0.08)" } } : {}),
      ...(c.chart_type === "bar" ? { barMaxWidth: 24 } : {}),
    })),
  };
}

const SUGGESTIONS: Record<string, string[]> = {
  bp: ["这个月差多少,为什么?", "华东和华北哪个风险更大?", "宏观对兑现率有什么影响?", "把华南直播专场记到台账"],
  manager: ["我今天赶得上节奏线吗?", "哪个品类拖了后腿?", "上月欠的缺口补上了吗?"],
  gm: ["给一句本月总体判断", "谁该被表扬,谁该补位?", "华北的量价背离有多严重?"],
};
const FALLBACK: string[] = ["这个月差多少,为什么?", "近 7 日趋势怎么样?", "上次答应的补齐了吗?"];

function cacheKey(identityKey: string, sessionId: string): string {
  return JSON.stringify(["as-chat-v2", identityKey, sessionId]);
}

function readCachedMessages(key: string): Msg[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
    if (!Array.isArray(value) || value.some((m: Msg) => !m || (m.role !== "user" && m.role !== "assistant") ||
      typeof m.text !== "string" || !Array.isArray(m.tools) || !Array.isArray(m.charts))) return [];
    return value as Msg[];
  } catch {
    return [];
  }
}

// 只从缓存补充匹配消息的轨迹,从不将缓存文字作为历史展示。
function restoreHistory(history: ChatHistoryDTO, ...caches: Msg[][]): Msg[] {
  const matching = caches.map(() => true);
  return history.messages.map((message, index) => {
    const candidates: Msg[] = [];
    caches.forEach((cache, i) => {
      const cached = cache[index];
      const textMatches = cached && (cached.text === message.text ||
        (cached.streaming && message.role === "assistant" && message.text.startsWith(cached.text)));
      matching[i] = !!(matching[i] && cached?.role === message.role && textMatches);
      if (matching[i] && cached) candidates.push(cached);
    });
    const trace = candidates.find((m) => m.tools.length || m.charts.length || m.notices?.length || m.error);
    return {
      role: message.role,
      text: message.text,
      tools: (trace?.tools ?? []).map((tool) => !history.busy && tool.state === "running"
        ? { ...tool, state: "unknown", summary: "工具结果未能恢复" }
        : tool),
      charts: trace?.charts ?? [],
      notices: trace?.notices,
      error: trace?.error,
    };
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sessionLabel(session: ChatSessionDTO): string {
  const time = Date.parse(session.updatedAt);
  return `${session.title || "新会话"}${Number.isNaN(time) ? "" : ` · ${new Date(time).toLocaleString()}`}`;
}

export function ChatPage({ token, identity }: { token: string; identity: Identity }) {
  const identityKey = JSON.stringify([identity.user, identity.role, identity.dept ?? ""]);
  return <ChatWorkspace key={JSON.stringify([identityKey, token])} token={token} identity={identity} identityKey={identityKey} />;
}

function ChatWorkspace({ token, identity, identityKey }: { token: string; identity: Identity; identityKey: string }) {
  const [sessions, setSessions] = useState<ChatSessionDTO[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [working, setWorking] = useState(true);
  const [serverBusy, setServerBusy] = useState(false);
  const [localTurn, setLocalTurn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [model, setModel] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const operationRef = useRef(false);
  const streamRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const blocked = working || !historyLoaded || serverBusy || streaming;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      streamRef.current?.abort();
    };
  }, []);

  // 加载服务端当前会话。身份或 token 改变时外层 key 会重挂载整个工作台。
  useEffect(() => {
    let cancelled = false;
    setWorking(true);
    setHistoryLoaded(false);
    setError(null);
    setPollError(null);
    void (async () => {
      try {
        const list = await apiChatSessions(token);
        if (cancelled) return;
        setSessions(list.sessions);
        setSessionId(list.currentId);
        setMsgs([]);
        const history = await apiChatHistory(token, list.currentId);
        if (cancelled) return;
        setMsgs(restoreHistory(history, readCachedMessages(cacheKey(identityKey, list.currentId))));
        setServerBusy(history.busy);
        setHistoryLoaded(true);
        if (!history.busy && history.messages.at(-1)?.role === "user") {
          setError("上一条回答未能保存到历史，请重试。");
        }
      } catch (err) {
        if (!cancelled) setError(`加载会话失败：${errorMessage(err)}`);
      } finally {
        if (!cancelled) setWorking(false);
      }
    })();
    return () => { cancelled = true; };
  }, [token, identityKey, reloadKey]);

  useEffect(() => {
    if (!streaming) return;
    setElapsed(0);
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [streaming]);

  // 服务端文字为准;忙碌中恢复历史时不覆盖尚未完成的本地轨迹。
  useEffect(() => {
    if (sessionId && historyLoaded && (!serverBusy || localTurn)) {
      try {
        sessionStorage.setItem(cacheKey(identityKey, sessionId), JSON.stringify(msgs));
      } catch { /* 本地缓存不可用时仍可从服务端恢复文字 */ }
    }
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [msgs, sessionId, identityKey, historyLoaded, serverBusy, localTurn]);

  // 刷新或流中断后,只轮询当前会话的历史,直至服务端完成。
  useEffect(() => {
    if (!sessionId || !historyLoaded || !serverBusy || streaming || working) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const history = await apiChatHistory(token, sessionId);
        if (cancelled) return;
        setPollError(null);
        if (!localTurn || !history.busy) {
          const cached = readCachedMessages(cacheKey(identityKey, sessionId));
          setMsgs((current) => restoreHistory(history, current, cached));
        }
        if (history.busy) {
          timer = setTimeout(() => void poll(), 3000);
          return;
        }
        if (history.messages.at(-1)?.role === "user") {
          setError((previous) => previous ?? "本次回答未能保存到历史，请重试。");
        }
        setServerBusy(false);
        setLocalTurn(false);
        operationRef.current = false;
        void apiChatSessions(token).then((list) => {
          if (mountedRef.current) setSessions(list.sessions);
        }).catch((err: unknown) => {
          if (mountedRef.current) setError(`刷新会话列表失败：${errorMessage(err)}`);
        });
      } catch (err) {
        if (cancelled) return;
        setPollError(`恢复会话失败：${errorMessage(err)}，将自动重试。`);
        timer = setTimeout(() => void poll(), 3000);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [token, identityKey, sessionId, historyLoaded, serverBusy, streaming, working, localTurn]);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d: { model?: string | null }) => setModel(d.model ?? null))
      .catch(() => {});
  }, []);

  const suggestions = useMemo(
    () => SUGGESTIONS[identity.role] ?? FALLBACK,
    [identity.role],
  );

  async function changeSession(id?: string) {
    if (blocked || operationRef.current || (id && id === sessionId)) return;
    operationRef.current = true;
    setWorking(true);
    setError(null);
    setPollError(null);
    try {
      const selected = id ? await apiSelectChatSession(token, id) : await apiCreateChatSession(token);
      if (!mountedRef.current) return;
      if (id && selected.id !== id) throw new Error("服务端返回的会话 ID 不匹配");
      setSessionId(selected.id);
      setInput("");
      setMsgs([]);
      setHistoryLoaded(false);
      setServerBusy(false);
      setLocalTurn(false);
      setSessions((previous) => previous.some((s) => s.id === selected.id)
        ? previous
        : [{ id: selected.id, title: "新会话", updatedAt: "" }, ...previous]);
      const history = await apiChatHistory(token, selected.id);
      if (!mountedRef.current) return;
      setMsgs(restoreHistory(history, readCachedMessages(cacheKey(identityKey, selected.id))));
      setServerBusy(history.busy);
      setHistoryLoaded(true);
      if (!history.busy && history.messages.at(-1)?.role === "user") {
        setError("上一条回答未能保存到历史，请重试。");
      }
      try {
        const list = await apiChatSessions(token);
        if (mountedRef.current) setSessions(list.sessions);
      } catch (err) {
        if (mountedRef.current) setError(`刷新会话列表失败：${errorMessage(err)}`);
      }
    } catch (err) {
      if (mountedRef.current) {
        setHistoryLoaded(false);
        setError(`${id ? "切换" : "新建"}会话失败：${errorMessage(err)}。请重新加载会话。`);
      }
    } finally {
      operationRef.current = false;
      if (mountedRef.current) setWorking(false);
    }
  }

  async function send(text?: string) {
    const message = (text ?? input).trim();
    if (!message || blocked || !sessionId || operationRef.current) return;
    operationRef.current = true;
    const controller = new AbortController();
    streamRef.current = controller;
    let terminal = false;
    setError(null);
    setPollError(null);
    setInput("");
    setLocalTurn(true);
    setServerBusy(true);
    setStreaming(true);
    setMsgs((m) => [...m, { role: "user", text: message, tools: [], charts: [] }, { role: "assistant", text: "", tools: [], charts: [], streaming: true }]);
    try {
      await apiChatStream(token, message, sessionId, (e: ChatEvent) => {
        if (!mountedRef.current) return;
        if (e.type === "done" || e.type === "error") terminal = true;
        if (e.type === "error") setError(`回答失败：${e.message}`);
        setMsgs((m) => {
          const next = [...m];
          const ai = next.length - 1;
          const cur = next[ai];
          if (!cur || cur.role !== "assistant") return m;
          if (e.type === "delta") {
            next[ai] = { ...cur, text: cur.text + e.text };
          } else if (e.type === "tool_start") {
            next[ai] = { ...cur, tools: [...cur.tools, { tool: e.tool, label: TOOL_LABELS[e.tool] ?? e.tool, state: "running" }] };
          } else if (e.type === "tool_end") {
            const idx = cur.tools.findLastIndex((t) => t.tool === e.tool && t.state === "running");
            const tools = [...cur.tools];
            if (idx >= 0) tools[idx] = { ...tools[idx]!, state: e.ok ? "ok" : "fail", summary: e.summary, durationMs: e.durationMs };
            next[ai] = { ...cur, tools };
          } else if (e.type === "chart") {
            next[ai] = { ...cur, charts: [...cur.charts, e.chart] };
          } else if (e.type === "notice") {
            next[ai] = { ...cur, notices: [...(cur.notices ?? []), e.text] };
          } else if (e.type === "done") {
            next[ai] = { ...cur, text: e.text, streaming: false };
          } else if (e.type === "error") {
            next[ai] = { ...cur, error: e.message, streaming: false };
          }
          return next;
        });
      }, controller.signal);
      if (!terminal && mountedRef.current) setError("流式连接中断，正在从服务端恢复会话。");
    } catch (err) {
      if (mountedRef.current) {
        setError(`发送失败：${errorMessage(err)}。正在从服务端恢复会话。`);
        setMsgs((m) => {
          const next = [...m];
          const cur = next[next.length - 1];
          if (cur?.role === "assistant") next[next.length - 1] = { ...cur, error: errorMessage(err), streaming: false };
          return next;
        });
      }
    } finally {
      streamRef.current = null;
      if (mountedRef.current) setStreaming(false);
    }
  }

  function onTextareaKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  function autoGrow() {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`;
  }

  const lastIsAssistant = msgs[msgs.length - 1]?.role === "assistant" && !msgs[msgs.length - 1]?.streaming;

  return (
    <div className="chatpage">
      <div style={{ borderBottom: "1px solid var(--color-border)", padding: "10px 24px" }}>
        <div style={{ maxWidth: 820, margin: "0 auto", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <label htmlFor="chat-session" className="small">历史会话</label>
          <select
            id="chat-session"
            value={sessionId ?? ""}
            onChange={(e) => void changeSession(e.target.value)}
            disabled={blocked}
            aria-label="选择历史会话"
            style={{ flex: "1 1 220px", minWidth: 0, maxWidth: 400, padding: "6px 8px", border: "1px solid var(--color-border)", borderRadius: 8, background: "var(--color-bg-white)", color: "var(--color-text-dark)" }}
          >
            {!sessionId && <option value="">{working ? "正在加载会话…" : "无法加载会话"}</option>}
            {sessionId && !sessions.some((session) => session.id === sessionId) && <option value={sessionId}>当前会话</option>}
            {sessions.map((session) => <option key={session.id} value={session.id}>{sessionLabel(session)}</option>)}
          </select>
          <button className="ghost" onClick={() => void changeSession()} disabled={blocked}>＋ 新建会话</button>
          {serverBusy && !streaming && <span className="dim small" role="status">回答进行中，正在恢复历史…</span>}
        </div>
        <div className="dim small" style={{ maxWidth: 820, margin: "6px auto 0" }}>
          对话历史与当前浏览器绑定，清除浏览器数据后无法找回；图表和工具轨迹仅在当前标签页保留。
        </div>
        {(error || pollError) && (
          <div className="chat-error" role="alert" style={{ maxWidth: 820, margin: "8px auto 0" }}>
            {error && <div>{error}</div>}
            {pollError && <div>{pollError}</div>}
            {!historyLoaded && !working && (
              <button className="ghost" onClick={() => setReloadKey((key) => key + 1)}>重新加载会话</button>
            )}
          </div>
        )}
      </div>
      <div className="chatpage-scroll" ref={scrollRef}>
        <div className="chatpage-inner">
          {historyLoaded && msgs.length === 0 && (
            <div className="chat-welcome">
              <div className="chat-welcome-logo">⊕</div>
              <h2>我是中央智能体</h2>
              <p className="dim">
                企业经营分析的调度中枢——你只管提问,我来调用{" "}
                {Object.values(TOOL_LABELS).slice(0, 4).join("、")} 等能力块查数、汇总、给判断。
              </p>
              <div className="chat-welcome-grid">
                {suggestions.map((s) => (
                  <button key={s} className="chat-suggestion" onClick={() => void send(s)} disabled={blocked}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {msgs.map((m, i) => (
            <div key={i} className="chat-msg fade-in">
              <div className={`chat-msg-meta ${m.role === "user" ? "right" : ""}`}>
                <span className="chat-sender">{m.role === "user" ? "你" : "中央智能体"}</span>
                {m.role === "assistant" && model && (
                  <span className="chat-model">{model}</span>
                )}
              </div>
              {m.tools.length > 0 && (
                <div className="chat-tools">
                  {m.tools.map((t, k) => (
                    <div key={k} className={`chat-tool ${t.state}`} title={t.summary}>
                      <span className="chat-tool-icon">{t.state === "running" ? "⟳" : t.state === "ok" ? "✓" : t.state === "unknown" ? "?" : "✗"}</span>
                      <b>{t.label}</b>
                      {t.durationMs != null && <span className="mono dim">{t.durationMs}ms</span>}
                      {t.summary && <span className="chat-tool-summary">{t.summary}</span>}
                    </div>
                  ))}
                </div>
              )}
              {m.notices?.map((n, k) => (
                <div key={`n${k}`} className="chat-notice">ℹ {n}</div>
              ))}
              {m.charts.length > 0 && (
                <div className="chat-charts">
                  {m.charts.map((c, k) => (
                    <div key={k} className="chat-chart">
                      <div className="chat-chart-title">{c.title}</div>
                      <Chart option={chartOption(c)} height={260} />
                    </div>
                  ))}
                </div>
              )}
              <div className={`chat-body ${m.role === "user" ? "user" : "ai"}`}>
                {m.role === "assistant" ? (
                  <>
                    <div className="chat-md">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.text}</ReactMarkdown>
                    </div>
                    {m.streaming && (
                      <span className="chat-streaming">
                        <span className="caret" />
                        <span className="mono dim">{elapsed}s</span>
                      </span>
                    )}
                    {m.error && <div className="chat-error">{m.error}</div>}
                  </>
                ) : (
                  m.text
                )}
              </div>
            </div>
          ))}

          {!blocked && lastIsAssistant && (
            <div className="chat-followups">
              {["展开讲讲依据", "给一个具体行动建议", "记到对策台账"].map((s) => (
                <button key={s} className="chat-suggestion small" onClick={() => void send(s)}>
                  {s}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="chatpage-composer">
        <div className="chat-composer-inner">
          <div className="chat-composer-tools">
            <span className="dim small">Enter 发送 · Shift+Enter 换行 · 经营数字请结合工具结果核对</span>
          </div>
          <div className="chat-inputbox">
            <textarea
              ref={taRef}
              rows={1}
              value={input}
              placeholder={streaming ? "调度中…" : serverBusy ? "正在恢复会话…" : `向中央智能体提问(${ROLE_LABELS[identity.role]}视角)…`}
              onChange={(e) => {
                setInput(e.target.value);
                autoGrow();
              }}
              onKeyDown={onTextareaKeyDown}
              disabled={blocked}
            />
            <button className="chat-send" onClick={() => void send()} disabled={blocked || !input.trim()}>
              发送
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
