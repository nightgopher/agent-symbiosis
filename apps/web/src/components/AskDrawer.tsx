import { useState } from "react";
import { Drawer, Input, Button } from "antd";
import type { ChatEvent } from "@shared/index";
import { apiChatStream } from "../api.ts";

type Msg =
  | { kind: "user"; text: string }
  | { kind: "assistant"; text: string }
  | {
      kind: "tool";
      tool: string;
      label: string;
      args: string;
      state: "running" | "ok" | "fail";
      summary?: string;
      durationMs?: number;
    };

const SUGGESTIONS = {
  common: ["这个月差多少,为什么?", "近 7 日趋势怎么样?", "上次答应的补齐了吗?"],
  bp: ["华东和华北哪个风险大?", "把华南直播专场记到台账", "宏观对兑现率什么影响?"],
  manager: ["我今天赶得上节奏线吗?", "哪个品类拖后腿?"],
  gm: ["给一句本月结论", "谁该被表扬,谁该补位?"],
} satisfies Record<string, string[]>;

const FOLLOWUPS = ["展开讲讲依据", "给一个具体行动建议", "这个判断的风险点在哪?", "记到对策台账"];

export function AskDrawer({
  open,
  onClose,
  token,
  role,
  onSettled,
}: {
  open: boolean;
  onClose: () => void;
  token: string;
  role: string;
  onSettled: () => void;
}) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send(text?: string) {
    const message = (text ?? input).trim();
    if (!message || busy) return;
    setError("");
    setBusy(true);
    setInput("");
    setMsgs((m) => [...m, { kind: "user", text: message }, { kind: "assistant", text: "" }]);
    const assistantIdxBase = msgs.length + 1;
    try {
      await apiChatStream(token, message, (e: ChatEvent) => {
        setMsgs((m) => {
          const next = [...m];
          const aiIdx = assistantIdxBase;
          if (e.type === "delta") {
            const t = next[aiIdx];
            if (t?.kind === "assistant") next[aiIdx] = { ...t, text: t.text + e.text };
          } else if (e.type === "tool_start") {
            next.push({ kind: "tool", tool: e.tool, label: e.label, args: JSON.stringify(e.args), state: "running" });
          } else if (e.type === "tool_end") {
            const idx = next.findLastIndex((x) => x.kind === "tool" && x.tool === e.tool && x.state === "running");
            if (idx >= 0) {
              const cur = next[idx] as Extract<Msg, { kind: "tool" }>;
              next[idx] = { ...cur, state: e.ok ? "ok" : "fail", summary: e.summary, durationMs: e.durationMs };
            }
          } else if (e.type === "done") {
            next[aiIdx] = { kind: "assistant", text: e.text };
          } else if (e.type === "error") {
            setError(e.message);
          }
          return next;
        });
      });
      onSettled(); // 对话可能改了台账等状态 → 驾驶舱面板刷新
    } catch (err) {
      setError(String(err instanceof Error ? err.message : err));
    } finally {
      setBusy(false);
    }
  }

  const roleSugs = (SUGGESTIONS as Record<string, string[]>)[role] ?? [];
  const suggestions: string[] = [...roleSugs, ...SUGGESTIONS.common];

  return (
    <Drawer
      title={<span>问一问 · 中央智能体</span>}
      placement="right"
      width={480}
      open={open}
      onClose={onClose}
      styles={{ body: { display: "flex", flexDirection: "column", padding: 0 } }}
      footer={
        <div className="ask-composer">
          <Input
            value={input}
            placeholder={busy ? "调度中…" : "问点什么…"}
            onChange={(e) => setInput(e.target.value)}
            onPressEnter={() => send()}
            disabled={busy}
          />
          <Button type="primary" onClick={() => send()} disabled={busy || !input.trim()}>
            发送
          </Button>
        </div>
      }
    >
      <div className="ask-body">
        {msgs.length === 0 && (
          <div className="ask-empty">
            <p className="dim">人只跟中央对话,中央按需调度能力块。块调用会以卡片形式实时可见。</p>
            {suggestions.map((s) => (
              <button key={s} className="suggestion" onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {msgs.map((m, i) =>
          m.kind === "user" ? (
            <div key={i} className="ask-row user">
              <div className="ask-bubble user">{m.text}</div>
            </div>
          ) : m.kind === "assistant" ? (
            m.text ? (
              <div key={i} className="ask-row">
                <div className="ask-bubble ai">{m.text}</div>
              </div>
            ) : null
          ) : (
            <div key={i} className={`ask-tool ${m.state}`}>
              <div className="ask-tool-head">
                <span>{m.state === "running" ? "⟳" : m.state === "ok" ? "✓" : "✗"}</span>
                <b>{m.label}</b>
                <span className="mono dim small">{m.tool}</span>
                {m.durationMs != null && <span className="dim small">{m.durationMs}ms</span>}
              </div>
              {m.summary && <div className={m.state === "fail" ? "err" : ""}>{m.summary}</div>}
            </div>
          ),
        )}
        {busy && <div className="dim small ask-thinking">中央调度中…</div>}
        {!busy && msgs.length > 0 && msgs[msgs.length - 1]?.kind === "assistant" && (
          <div className="ask-empty">
            <span className="dim small">追问:</span>
            {FOLLOWUPS.map((s) => (
              <button key={s} className="suggestion" onClick={() => void send(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        {error && <div className="ask-error">{error}</div>}
      </div>
    </Drawer>
  );
}
