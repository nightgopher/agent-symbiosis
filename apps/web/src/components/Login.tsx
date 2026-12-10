import { useState } from "react";
import { Button, Input } from "antd";
import { DEPTS, ROLE_LABELS, ROLES, type Identity, type LoginRequest, type Role } from "@shared/index";
import { apiLogin } from "../api.ts";

const ROLE_DESC: Record<Role, string> = {
  bp: "参谋部 · 看全貌,管台账",
  manager: "部门长 · 只看本部门",
  gm: "总经理 · 全局结论",
};

export function Login({ onLogin }: { onLogin: (a: { token: string; identity: Identity }) => void }) {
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
    <div className="login-wrap">
      <div className="login-card">
        <div className="login-brand">
          <span className="logo">⊕</span>
          <div>
            <h1>中央智能体</h1>
            <p className="dim">Agent Symbiosis · 人机共生经营系统</p>
          </div>
        </div>
        <p className="dim login-lead">选择身份登录——不同角色,不同的面板与数据边界。</p>
        <Input size="large" value={user} placeholder="你的名字" onChange={(e) => setUser(e.target.value)} />
        <div className="role-cards">
          {ROLES.map((r) => (
            <button key={r} className={`role-card ${role === r ? "on" : ""}`} onClick={() => setRole(r)}>
              <b>{ROLE_LABELS[r]}</b>
              <span className="dim">{ROLE_DESC[r]}</span>
            </button>
          ))}
        </div>
        {role === "manager" && (
          <div className="dept-row">
            <span className="dim">管辖部门:</span>
            {DEPTS.map((d) => (
              <button key={d} className={`dept-chip ${dept === d ? "on" : ""}`} onClick={() => setDept(d)}>
                {d}
              </button>
            ))}
          </div>
        )}
        {err && <div className="login-error">{err}</div>}
        <Button type="primary" size="large" block disabled={!user.trim() || loading} onClick={submit}>
          {loading ? "登录中…" : "进入系统"}
        </Button>
      </div>
    </div>
  );
}
