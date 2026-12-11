/**
 * 问一问 · 全页对话工作台(对标 MevoAgent ChatView 的形态)
 *
 * - Claude 式排版:助手消息全宽 + 左边框,完整 Markdown 渲染
 * - 流式光标 + 已耗时计时 + 模型徽章
 * - 工具调用链内联可见(调用块 → 结果摘要),答毕给追问建议
 * - 会话按用户存 sessionStorage(切视图/刷新不丢),可重置
 */

import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { EChartsOption } from "echarts";
import { ROLE_LABELS, TOOL_LABELS, type ChartSpec, type ChatEvent, type Identity, type ToolId } from "@shared/index";
import { apiChatLast, apiChatStream, apiReset } from "../api.ts";
import { Chart } from "./Chart.tsx";

type ToolRow = { tool: ToolId | string; label: string; state: "running" | "ok" | "fail"; summary?: string; durationMs?: number };
type Msg = { role: "user" | "assistant"; text: string; tools: ToolRow[]; charts: ChartSpec[]; streaming?: boolean; error?: string };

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

export function ChatPage({ token, identity }: { token: string; identity: Identity }) {
  const storeKey = `as-chat-${identity.user}`;
  const [msgs, setMsgs] = useState<Msg[]>(() => {
    try {
      const raw = sessionStorage.getItem(storeKey);
      const arr = raw ? (JSON.parse(raw) as Msg[]) : [];
      return Array.isArray(arr) ? arr.slice(-60).map((m) => ({ ...m, charts: m.charts ?? [], streaming: false })) : [];
    } catch {
      return [];
    }
  });
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [model, setModel] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  // 计时器
  useEffect(() => {
    if (!streaming) return;
    setElapsed(0);
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [streaming]);

  // 持久化 + 自动滚动
  useEffect(() => {
    try {
      sessionStorage.setItem(storeKey, JSON.stringify(msgs.slice(-60).map(({ streaming: _s, ...m }) => m)));
    } catch { /* 配额满忽略 */ }
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [msgs, storeKey]);

  // 断线自愈:恢复会话时若上一条是流中断留下的空回答,从服务端轮询补齐
  const healedRef = useRef(false);
  useEffect(() => {
    if (healedRef.current) return;
    healedRef.current = true;
    const last = msgs[msgs.length - 1];
    if (!last || last.role !== "assistant" || last.text.trim()) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (tries > 30) {
        clearInterval(timer);
        setMsgs((m) => {
          const next = [...m];
          const cur = next[next.length - 1];
          if (cur?.role === "assistant" && !cur.text.trim()) {
            next[next.length - 1] = { ...cur, error: "回答未能恢复,请重置会话后重试", streaming: false };
          }
          return next;
        });
        return;
      }
      apiChatLast(token)
        .then((d) => {
          setMsgs((m) => {
            const next = [...m];
            const cur = next[next.length - 1];
            if (cur?.role === "assistant" && !cur.text.trim() && d.text) {
              next[next.length - 1] = { ...cur, text: d.text, streaming: false };
            }
            return next;
          });
          if (d.text && !d.busy) clearInterval(timer);
        })
        .catch(() => clearInterval(timer));
    }, 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 模型徽章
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

  async function send(text?: string) {
    const message = (text ?? input).trim();
    if (!message || streaming) return;
    setInput("");
    setStreaming(true);
    setMsgs((m) => [...m, { role: "user", text: message, tools: [], charts: [] }, { role: "assistant", text: "", tools: [], charts: [], streaming: true }]);
    try {
      await apiChatStream(token, message, (e: ChatEvent) => {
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
          } else if (e.type === "done") {
            next[ai] = { ...cur, text: e.text, streaming: false };
          } else if (e.type === "error") {
            next[ai] = { ...cur, error: e.message, streaming: false };
          }
          return next;
        });
      });
    } catch (err) {
      setMsgs((m) => {
        const next = [...m];
        const cur = next[next.length - 1];
        if (cur?.role === "assistant") next[next.length - 1] = { ...cur, error: String(err instanceof Error ? err.message : err), streaming: false };
        return next;
      });
    } finally {
      setStreaming(false);
    }
  }

  async function reset() {
    await apiReset(token).catch(() => {});
    setMsgs([]);
    try {
      sessionStorage.removeItem(storeKey);
    } catch { /* 忽略 */ }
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
      <div className="chatpage-scroll" ref={scrollRef}>
        <div className="chatpage-inner">
          {msgs.length === 0 && (
            <div className="chat-welcome">
              <div className="chat-welcome-logo">⊕</div>
              <h2>我是中央智能体</h2>
              <p className="dim">
                企业经营分析的调度中枢——你只管提问,我来调用{" "}
                {Object.values(TOOL_LABELS).slice(0, 4).join("、")} 等能力块查数、汇总、给判断。
              </p>
              <div className="chat-welcome-grid">
                {suggestions.map((s) => (
                  <button key={s} className="chat-suggestion" onClick={() => void send(s)}>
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
                      <span className="chat-tool-icon">{t.state === "running" ? "⟳" : t.state === "ok" ? "✓" : "✗"}</span>
                      <b>{t.label}</b>
                      {t.durationMs != null && <span className="mono dim">{t.durationMs}ms</span>}
                      {t.summary && <span className="chat-tool-summary">{t.summary}</span>}
                    </div>
                  ))}
                </div>
              )}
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

          {!streaming && lastIsAssistant && (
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
            <button className="ghost" onClick={() => void reset()} disabled={streaming}>
              ⟳ 重置会话
            </button>
            <span className="dim small">Enter 发送 · Shift+Enter 换行 · 数字一律来自能力块查数</span>
          </div>
          <div className="chat-inputbox">
            <textarea
              ref={taRef}
              rows={1}
              value={input}
              placeholder={streaming ? "调度中…" : `向中央智能体提问(${ROLE_LABELS[identity.role]}视角)…`}
              onChange={(e) => {
                setInput(e.target.value);
                autoGrow();
              }}
              onKeyDown={onTextareaKeyDown}
              disabled={streaming}
            />
            <button className="chat-send" onClick={() => void send()} disabled={streaming || !input.trim()}>
              发送
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
