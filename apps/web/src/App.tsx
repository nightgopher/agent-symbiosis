import { useEffect, useState } from "react";
import { Button } from "antd";
import { ROLE_LABELS, type Identity, type MeResponse } from "@shared/index";
import { apiMe, apiReset } from "./api.ts";
import { Login } from "./components/Login.tsx";
import { Dashboard } from "./components/Dashboard.tsx";
import { ChatPage } from "./components/ChatPage.tsx";
import { AuditDrawer } from "./components/AuditDrawer.tsx";

const AUTH_KEY = "agent-symbiosis.auth";

// 必须在 loadAuth 清理 URL 之前捕获视图参数
const INITIAL_VIEW = new URLSearchParams(location.search).get("view") === "chat" ? "chat" : "overview";

function loadAuth(): { token: string; identity: Identity } | null {
  // 演示直登:?demo-token=<login 返回的 token> —— 给客户演示可直接分享带身份的链接
  const qs = new URLSearchParams(location.search);
  const t = qs.get("demo-token");
  if (t) {
    try {
      const b64 = t.split(".")[0]!.replace(/-/g, "+").replace(/_/g, "/");
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const identity = JSON.parse(new TextDecoder().decode(bytes)) as Identity;
      const a = { token: t, identity };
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
  const [view, setView] = useState<"overview" | "chat">(INITIAL_VIEW);
  const [auditOpen, setAuditOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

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
            <button className={`as-nav-link ${view === "overview" ? "active" : ""}`} onClick={() => setView("overview")}>
              总览
            </button>
            <button className={`as-nav-link ${view === "chat" ? "active" : ""}`} onClick={() => setView("chat")}>
              问一问
            </button>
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

      <main className={view === "overview" ? "content" : "chatpage-main"}>
        {view === "overview" ? (
          <Dashboard token={token} identity={identity} refreshKey={refreshKey} />
        ) : (
          <ChatPage token={token} identity={identity} />
        )}
      </main>

      <AuditDrawer open={auditOpen} onClose={() => setAuditOpen(false)} token={token} />
    </div>
  );
}
