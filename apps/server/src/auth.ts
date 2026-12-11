/**
 * demo 认证:登录即发 HMAC 签名 token,无密码(教学聚焦架构而非认证细节)。
 * 生产替换为真实 SSO/OAuth,identity 结构不变——鉴权架构不受影响。
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DEPTS, ROLES, type Identity, type LoginRequest } from "@agent-symbiosis/shared";
import { DEPT_LIST } from "./base/factbase.ts";

const b64u = (s: string) => Buffer.from(s).toString("base64url");
const KEY_PATTERN = /^[0-9a-f]{64}$/;

/** owner 是浏览器密钥的 SHA-256,只用于服务端会话隔离,不是认证。 */
export type SessionIdentity = Identity & { owner: string };
type TokenIdentity = SessionIdentity & { binding: "browser" | "legacy" };

export function ownerForBrowserKey(browserKey: unknown): string | { error: string } {
  if (browserKey !== undefined && (typeof browserKey !== "string" || !KEY_PATTERN.test(browserKey))) {
    return { error: "浏览器密钥无效,请刷新页面后重试" };
  }
  // 旧客户端每次登录分配新的随机空间,不会与任何其他登录共享。
  const key = browserKey === undefined ? randomBytes(32) : Buffer.from(browserKey, "hex");
  return createHash("sha256").update(key).digest("hex");
}

export function signToken(identity: Identity, owner: string, binding: "browser" | "legacy", secret: string): string {
  if (!KEY_PATTERN.test(owner)) throw new Error("无效的会话 owner");
  const payload = b64u(JSON.stringify({ user: identity.user, role: identity.role, dept: identity.dept, owner, binding, iat: Date.now() }));
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyToken(token: string, secret: string): TokenIdentity | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expected = createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!parsed || typeof parsed !== "object") return null;
    const claims = parsed as LoginRequest & { owner?: unknown; binding?: unknown };
    if (typeof claims.owner !== "string" || !KEY_PATTERN.test(claims.owner)) return null;
    if (claims.binding !== "browser" && claims.binding !== "legacy") return null;
    const identity = normalizeIdentity(claims);
    if ("error" in identity) return null;
    return { ...identity, owner: claims.owner, binding: claims.binding };
  } catch {
    return null;
  }
}

export function bearerIdentity(authHeader: string | undefined, secret: string, browserKey: string | undefined): SessionIdentity | null {
  if (!authHeader?.startsWith("Bearer ")) return null;
  const token = verifyToken(authHeader.slice(7), secret);
  if (!token) return null;
  if (token.binding === "browser") {
    if (typeof browserKey !== "string" || !KEY_PATTERN.test(browserKey)) return null;
    const owner = ownerForBrowserKey(browserKey);
    if (typeof owner !== "string" || !timingSafeEqual(Buffer.from(owner, "hex"), Buffer.from(token.owner, "hex"))) return null;
  } else if (browserKey !== undefined) {
    // 新客户端不接受复制而来的 legacy token,避免降级进入别人的临时空间。
    return null;
  }
  const { binding: _binding, ...identity } = token;
  return identity;
}

/** 校验登录请求,产出规范身份;部门长必须带部门(数据级过滤的边界) */
export function normalizeIdentity(req: LoginRequest): Identity | { error: string } {
  const user = typeof req.user === "string" ? req.user.trim() : "";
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
