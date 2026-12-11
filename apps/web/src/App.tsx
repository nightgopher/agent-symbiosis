import { useEffect, useState } from "react";
import { Button } from "antd";
import { ROLE_LABELS, ROLE_TOOLS, type Identity, type MeResponse, type RoleToolMatrix, type ToolId } from "@shared/index";
import { apiConfigTools, apiMe, apiReset } from "./api.ts";
import { ConfigPage } from "./components/ConfigPage.tsx";
import { Login } from "./components/Login.tsx";
import { Dashboard } from "./components/Dashboard.tsx";
import { ChatPage } from "./components/ChatPage.tsx";
import { AuditDrawer } from "./components/AuditDrawer.tsx";
import { DailyBlock } from "./components/blocks/DailyBlock.tsx";
import { MonthlyBlock } from "./components/blocks/MonthlyBlock.tsx";
import { PlgpBlock } from "./components/blocks/PlgpBlock.tsx";
import { MacroBlock } from "./components/blocks/MacroBlock.tsx";
import { LedgerBlock } from "./components/blocks/LedgerBlock.tsx";

const AUTH_KEY = "agent-symbiosis.auth";

type View = "overview" | "daily" | "monthly" | "plgp" | "macro" | "ledger" | "ledger_write" | "chat" | "config";

// 必须在 loadAuth 清理 URL 之前捕获视图参数
const INITIAL_VIEW_RAW = new URLSearchParams(location.search).get("view") ?? "";
const INITIAL_VIEW: View = (["daily", "monthly", "plgp", "macro", "ledger", "chat", "config"].includes(INITIAL_VIEW_RAW)
  ? INITIAL_VIEW_RAW
  : "overview") as View;

/** 块导航:按角色矩阵过滤——部门长天然看不到 PL/GP 与宏观 */
const NAV: { id: View; label: string; tool?: ToolId }[] = [
  { id: "overview", label: "总览" },
  { id: "daily", label: "日销售分析", tool: "daily_sales" },
  { id: "monthly", label: "月销售分析", tool: "monthly_sales" },
  { id: "plgp", label: "PL / GP", tool: "plgp" },
  { id: "macro", label: "宏观·外部", tool: "macro" },
  { id: "ledger", label: "对策台账", tool: "ledger_read" },
  { id: "chat", label: "问一问" },
  { id: "config", label: "配置" },
];

function loadAuth(): { token: string; identity: Identity } | null {
  // 演示直登:?demo-token=<login 返回的 token> —— 给客户演示可直接分享带身份的链接
  const qs = new URLSearchParams(location.search);
  const demo = qs.get("demo-token");
  if (demo) {
    try {
      const b64 = demo.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/");
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const identity = JSON.parse(new TextDecoder().decode(bytes)) as Identity;
      const a = { token: demo, identity };
      localStorage.setItem(AUTH_KEY, JSON.stringify(a));
      history.replaceState(null, "", location.pathname);
      return a;
    } catch {
      // 无效 token 走正常流程
    }
  }
  return JSON.parse(localStorage.getItem(AUTH_KEY) ?? "null");
}

export default function App() {
  const [auth, setAuth] = useState<{ token: string; identity: Identity } | null>(loadAuth);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [view, setView] = useState<View>(INITIAL_VIEW);
  const [auditOpen, setAuditOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [matrix, setMatrix] = useState<RoleToolMatrix | null>(null);

  useEffect(() => {
    if (!auth) return;
    apiMe(auth.token)
      .then(setMe)
      .catch(() => {
        localStorage.removeItem(AUTH_KEY);
        setAuth(null);
        setMe(null);
      });
    apiConfigTools(auth.token)
      .then((d) => setMatrix(d.matrix))
      .catch(() => {});
  }, [auth]);

  if (!auth) {
    return (
      <Login
        onLogin={(a) => {
          localStorage.setItem(AUTH_KEY, JSON.stringify(a));
          setAuth(a);
        }}
      />
    );
  }

  const token = auth.token;
  const identity = auth.identity;
  // 运行时矩阵(配置页可改);未拉取前用 shared 默认值兜底
  const tools: ToolId[] = matrix?.[identity.role] ?? ROLE_TOOLS[identity.role];
  const navItems = NAV.filter(
    (n) => (!n.tool || tools.includes(n.tool)) && (n.id !== "config" || identity.role === "bp"),
  );

  return (
    <div className="shell">
      <header className="as-nav">
        <div className="as-nav-inner">
          <div className="as-nav-brand">
            <span className="as-nav-brand-icon">⊕</span>
            <div>
              <div className="as-nav-brand-text">中央智能体</div>
              <div className="as-nav-brand-sub">Agent Symbiosis · 经营分析</div>
            </div>
          </div>
          <div className="as-nav-divider" />
          <nav className="as-nav-links">
            {navItems.map((n) => (
              <button key={n.id} className={`as-nav-link ${view === n.id ? "active" : ""}`} onClick={() => setView(n.id)}>
                {n.label}
              </button>
            ))}
            <button className="as-nav-link" onClick={() => setAuditOpen(true)}>
              审计日志
            </button>
          </nav>
          <div className="as-nav-actions">
            <span className="as-nav-tag">
              {ROLE_LABELS[identity.role]}
              {identity.dept ? ` · ${identity.dept}` : ""} · {identity.user}
            </span>
            <Button
              onClick={() => {
                void apiReset(token);
                setRefreshKey((k) => k + 1);
              }}
            >
              重置会话
            </Button>
            <Button
              onClick={() => {
                localStorage.removeItem(AUTH_KEY);
                location.reload();
              }}
            >
              退出
            </Button>
          </div>
        </div>
      </header>

      <main className={view === "chat" ? "chatpage-main" : "content"}>
        {view === "overview" && <Dashboard token={token} identity={identity} tools={tools} refreshKey={refreshKey} />}
        {/* ChatPage 常驻挂载(切走仅隐藏):流式回答不因切 tab 中断 */}
        <div className={view === "chat" ? "chatpage-main" : "chatpage-main view-hidden"}>
          <ChatPage token={token} identity={identity} />
        </div>
        {view === "config" && (
          <ConfigPage token={token} matrix={matrix ?? ROLE_TOOLS} onMatrixChange={setMatrix} />
        )}
        {view === "daily" && <DailyBlock token={token} />}
        {view === "monthly" && <MonthlyBlock token={token} />}
        {view === "plgp" && <PlgpBlock token={token} />}
        {view === "macro" && <MacroBlock token={token} />}
        {view === "ledger" && <LedgerBlock token={token} />}
      </main>

      <AuditDrawer open={auditOpen} onClose={() => setAuditOpen(false)} token={token} />
    </div>
  );
}
