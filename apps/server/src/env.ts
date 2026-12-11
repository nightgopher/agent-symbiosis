import { randomBytes } from "node:crypto";

/**
 * 服务端环境配置。
 * 密钥走环境变量注入(生产从 secret 管理器取),绝不落盘。
 */
export const env = {
  port: Number(process.env.PORT ?? 8800),
  /** 生产安全:默认只绑回环(经 nginx 反代对外);本地如需局域网访问设 HOST=0.0.0.0 */
  host: process.env.HOST ?? "127.0.0.1",
  /** demo 签名密钥;未设置则进程内随机生成(重启即失效,演示够用) */
  tokenSecret: process.env.DEMO_TOKEN_SECRET ?? randomBytes(32).toString("hex"),
  /** 显式指定模型,如 "anthropic/claude-sonnet-4-5";不设则按 modelPreference 自动挑 */
  model: process.env.MODEL,
  /** 偏好的 provider 顺序 */
  modelPreference: (process.env.MODEL_PREFERENCE ?? "anthropic,openai,zhipu,google")
    .split(",")
    .map((s) => s.trim()),
  /** off | low | medium | high */
  thinkingLevel: (process.env.THINKING_LEVEL ?? "low") as "off" | "low" | "medium" | "high",
  /** 生产模式下 web 构建产物目录(相对 apps/server 运行目录) */
  webDist: process.env.WEB_DIST ?? "../web/dist",
};
