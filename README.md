# Agent Symbiosis · 人机共生的友好系统

> 一套「中央智能体 + 可插拔能力块」的组织级 Agent 方法论。
> 让 Agent 成为组织里"听得懂、靠得住、记得住"的同事,而不是一个聊天框。

## 一图看懂

组织里不同角色的人,只跟一个**中央智能体**对话;中央智能体按需调度下方可插拔的**能力块**;所有块共用同一个**底座**。

```mermaid
graph TD
    U1[角色 · 经营者] --> C
    U2[角色 · 管理者] --> C
    U3[角色 · 参谋] --> C

    C["中央智能体<br/>唯一的对话入口 · 调度中枢<br/>听懂在问什么 · 决定调哪几块 · 汇总成一个答案 · 记住历史承诺"]

    C -->|按需调用 · 可同时调多个| B1[能力块 1<br/>销售分析]
    C --> B2[能力块 2<br/>财务分析]
    C --> B3[能力块 N<br/>随时增删]

    B1 --> D[(共用底座<br/>事实库 · 公共坐标系 · 对策台账)]
    B2 --> D
    B3 --> D
```

## 三条铁律

1. **块与块不直接通信,全部经中央汇总** —— 这样"差多少"和"为什么"才能对得上同一份数。
2. **块可增删,中央不改** —— 新增一个能力块 = 注册一个新工具,中央的调度逻辑不动。
3. **模型只做调度,不做安全边界** —— 身份在入口层认证,权限在工具层强制校验,LLM 全程碰不到"我是谁"这个字段。

## 设计原则

| # | 原则 | 一句话说明 |
| --- | --- | --- |
| 1 | 唯一对话入口 | 人不挑系统,只说话;入口层完成登录认证 |
| 2 | 身份不经过模型 | 登录后身份由服务端注入会话,模型无法伪造"我是总经理" |
| 3 | 鉴权在工具层 | 工具从服务端可信上下文取身份,决定能不能调、能看哪些数;每次调用留审计 |
| 4 | 数与观点分离 | 数字一律用工具查事实库,不许模型凭记忆编;"赶得上吗"这类判断才交给模型推理 |
| 5 | 记忆外置 | 承诺、结论、跟进落在台账存储里,不依赖会话历史——换人会话,承诺还在 |
| 6 | 能力块可插拔 | 块对外是统一契约(结构化工具 + schema),内部爱是什么系统都行 |

## 教学案例:经营分析

本仓库用「经营分析」作为贯穿教学场景(零售/制造行业通用):

- **能力块示例**:日销售分析、月销售分析、PL/GP 分析、宏观经济·外部
- **角色示例**:参谋(看全貌)、管理者(看本域)、经营者(看全局结论)
- **底座示例**:Source 原始数据 → 公共坐标系(统一维度与口径)→ 事实库(已核对的事实条目)→ 对策台账(承诺与兑现)

同一句"这个月差多少",三个角色得到的数字一致、但可见范围和解读深度不同——这就是方法论要教的东西。

## 技术路线

参考实现基于 [pi](https://pi.dev) 的 TypeScript SDK(`@earendil-works/pi-coding-agent`,MIT 协议):

| 架构角色 | pi 对应实现 |
| --- | --- |
| 中央智能体 | 服务端为每个用户 `createAgentSession()`,挂调度员系统提示词 |
| 角色差异化 | per-session `customTools` / `setActiveTools()`,不同角色激活不同工具集 |
| 能力块 | 每块一个 `pi.registerTool()` 或 MCP server,块即工具 |
| 底座 | context files + 查询工具化(模型必须用工具查数) |
| 对策台账 | 外部持久存储 + 带权限的读写工具,配合 session 持久化 |
| 审计 | `tool_execution_start/end` 事件钩子记录 who/when/what |

详见 [docs/architecture.md](docs/architecture.md)。

## 仓库结构

```
agent-symbiosis/
├── apps/
│   ├── server/            # 中央智能体服务(Node + pi SDK + Hono)
│   │   └── src/
│   │       ├── agent/session.ts    # 每用户一个 pi 会话(noTools:builtin,只有块工具)
│   │       ├── blocks/             # 能力块 = pi 自定义工具(鉴权→审计→SSE 统一包装)
│   │       ├── base/factbase.ts    # 共用底座 mock(种子数据,跨块同数)
│   │       ├── auth.ts             # demo 认证(HMAC token;生产换 SSO,identity 结构不变)
│   │       ├── audit.ts            # 审计日志(内存 + jsonl)
│   │       └── index.ts            # REST + SSE 入口
│   └── web/               # 前端(Vite + React + TS)
│       └── src/App.tsx    # 登录(选角色)→ 对话(块调用卡片实时可见)
├── packages/
│   └── shared/            # 角色、块契约 v0、错误语义、API DTO(前后端单一真相源)
└── docs/architecture.md   # 方法论主体文档
```

## 快速开始

```bash
pnpm install
pnpm dev:server     # http://localhost:8800(需已配置模型凭据,如 ANTHROPIC_API_KEY 或 pi login)
pnpm dev:web        # http://localhost:5800(开发模式,代理 /api)
```

生产模式:`pnpm --filter @agent-symbiosis/web build` 后直接起 server,同一端口托管前端静态产物。

**演示要点**:分别以参谋 / 部门长(华东)/ 总经理 登录,问同一句"这个月差多少,为什么"——
看到的能力块数量不同、部门长越权查别的部门会被 `PERMISSION_DENIED` 拦截,而数字对得上同一份底座。

## Roadmap

- [x] 方法论 v0(README + 架构文档)
- [x] 能力块契约规范 v0(shared 类型 + docs)
- [x] POC 骨架:中央会话 + 6 个示例块工具 + 三角色鉴权 + 审计
- [x] 前端打磨(驾驶舱 + 问一问抽屉,meter 风格)
- [x] 生产部署:https://symbiosis.hwj123hwj.asia(CI/CD 自动上线)
- [ ] 教学工作坊材料(课件 / 演练脚本)

## 部署

- **线上地址**:https://symbiosis.hwj123hwj.asia(HTTPS,Let's Encrypt 自动续期)
- **运维手册**:[deploy/DEPLOY.md](deploy/DEPLOY.md)(完整链路、一次性初始化、密钥清单、日常运维、填坑实录——部署相关先看这里)
- **CI/CD**:push `main` → GitHub Actions(typecheck → 构建 → rsync → systemd 重启 → 健康检查)
- **服务器**:<SERVER_IP>(ai-video-studio,HK),systemd 服务 `agent-symbiosis`,Node 22 旁挂 `/opt/node22`
- **nginx**:见 [deploy/nginx-symbiosis.conf](deploy/nginx-symbiosis.conf)(TLS 终结 → 反代 127.0.0.1:8000,SSE 直通)
- **密钥**:模型 key 走 GitHub Secrets(`BIGMODEL_API_KEY`)→ 部署时写服务器,不进仓库

## License

[MIT](LICENSE)
