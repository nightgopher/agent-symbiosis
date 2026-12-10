/**
 * demo 认证:登录即发 HMAC 签名 token,无密码(教学聚焦架构而非认证细节)。
 * 生产替换为真实 SSO/OAuth,identity 结构不变——鉴权架构不受影响。
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { DEPTS, ROLES, type Identity, type LoginRequest, type Role } from "@agent-symbiosis/shared";
import { DEPT_LIST } from "./base/factbase.ts";

const b64u = (s: string) => Buffer.from(s).toString("base64url");

export function signToken(identity: Identity, secret: string): string {
  const payload = b64u(JSON.stringify({ ...identity, iat: Date.now() }));
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyToken(token: string, secret: string): Identity | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString()) as {
      user?: string;
      role?: Role;
      dept?: string;
    };
    if (!parsed.user || !parsed.role || !ROLES.includes(parsed.role)) return null;
    return { user: parsed.user, role: parsed.role, dept: parsed.dept };
  } catch {
    return null;
  }
}

export function bearerIdentity(authHeader: string | undefined, secret: string): Identity | null {
  if (!authHeader?.startsWith("Bearer ")) return null;
  return verifyToken(authHeader.slice(7), secret);
}

/** 校验登录请求,产出规范身份;部门长必须带部门(数据级过滤的边界) */
export function normalizeIdentity(req: LoginRequest): Identity | { error: string } {
  const user = (req.user ?? "").trim();
  if (user.length < 1 || user.length > 32) return { error: "用户名需为 1-32 个字符" };
  if (!ROLES.includes(req.role)) return { error: "未知角色" };
  if (req.role === "manager") {
    if (!req.dept || !DEPTS.includes(req.dept as (typeof DEPTS)[number])) {
      return { error: `部门长登录需选择部门:${DEPT_LIST.join("/")}` };
    }
    return { user, role: req.role, dept: req.dept };
  }
  return { user, role: req.role };
}
