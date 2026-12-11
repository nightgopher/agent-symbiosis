# 部署运维手册

> 线上地址:**https://symbiosis.hwj123hwj.asia**(2026-12-11 上线)
> 本文档是部署与运维的唯一权威参考;改配置先改这里。

> ⚠️ **安全纪律(2026-12-11 起)**:源站 IP / 部署账号等基础设施标识**一律不进仓库**——
> 文档中用占位符;真实值存 GitHub Secrets(`DEPLOY_HOST`/`DEPLOY_USER`)与家族密钥库。
> 源站经 CF 橙云代理隐藏;服务只绑 127.0.0.1。

## 1. 线上形态

```
浏览器 ─HTTPS 443─▶ nginx(symbiosis.hwj123hwj.asia,LE 证书)
                     └─反代─▶ 127.0.0.1:8000 Node 服务(systemd: agent-symbiosis)
                                └─ pi SDK 会话 → bigmodel/glm-5.3-flash(智谱)
能力块工具 ─▶ 共用底座(内存 mock;生产换数仓)

CI/CD:push main ─▶ GitHub Actions(typecheck → 构建 → rsync → 重启 → 健康检查)
```

| 项 | 值 |
| --- | --- |
| 服务器 | 火山引擎 HK,Ubuntu 22.04(主机地址属部署凭据:GitHub Secrets `DEPLOY_HOST`/`DEPLOY_USER`,不进仓库) |
| 域名 | symbiosis.hwj123hwj.asia → A 源站IP(**CF 橙云代理**,隐藏源站;TLS 自管,Zone SSL=Full) |
| 部署目录 | `/opt/agent-symbiosis` |
| Node | `/opt/node22`(v22.21.1 旁挂;系统 node 20 未动,勿卸) |
| systemd | `agent-symbiosis.service`(unit 文件: `deploy/agent-symbiosis.service`) |
| nginx | `/etc/nginx/sites-available/symbiosis`(副本: `deploy/nginx-symbiosis.conf`) |
| 审计日志 | `/opt/agent-symbiosis/apps/server/logs/audit.jsonl` |
| 同机共存 | `easyagent-relay`(生产中继,nginx default_server 80/443 + 127.0.0.1:8787)——**一切变更不得影响它** |

## 2. 密钥清单与纪律

| 密钥 | 存放点 | 用途 | 轮换方式 |
| --- | --- | --- | --- |
| `DEPLOY_SSH_KEY` | GitHub Secrets | CI rsync/ssh 部署 | 服务器 pem 轮换时同步 `gh secret set` |
| `BIGMODEL_API_KEY` | GitHub Secrets | 部署时写服务器模型配置 | `secret get glm-api-key \| gh secret set BIGMODEL_API_KEY -R nightgopher/agent-symbiosis` 后重跑 workflow |
| `cloudflare-api-token` | 家族密钥库 | CF DNS 记录管理(DNS: Edit,仅 hwj123hwj.asia) | CF dashboard Roll 后 `secret set cloudflare-api-token` |

纪律:**密钥永不进仓库、永不进聊天记录**;流转一律管道(`secret get x | gh secret set y`)。服务器上的模型配置 `/root/.pi/agent/models.json` 由部署流水线生成,600 权限 root-only。

## 3. CI/CD 流水线

`.github/workflows/deploy.yml`,push main 或手动 `gh workflow run deploy.yml` 触发:

1. pnpm install → `pnpm -r typecheck` → 前端 vite build
2. rsync 源码(排除 node_modules/.git/logs/dist)→ rsync web/dist
3. 若 `BIGMODEL_API_KEY` 存在:生成并写入服务器 `/root/.pi/agent/models.json`(chmod 600)
4. 服务器 `pnpm install --frozen-lockfile` → `systemctl restart agent-symbiosis`
5. 健康检查 `curl -sf http://127.0.0.1:8000/api/health`,失败即 job 失败

已知坑:GitHub Actions 的 **`steps.if` 不支持 `secrets` 上下文**,判断须先落 output(工作流里"检查模型 key"一步就是为此)。

## 4. 一次性初始化(从零重建服务器)

```bash
# ① Node 22 旁挂(pi SDK 1.9 + undici8 需要 ≥22.15 的 zstd;不要动系统 node 20)
curl -fsSL -o /tmp/node22.tar.xz https://nodejs.org/dist/v22.21.1/node-v22.21.1-linux-x64.tar.xz
mkdir -p /opt/node22 && tar -xJf /tmp/node22.tar.xz -C /opt/node22 --strip-components=1

# ② pnpm
npm install -g pnpm@10

# ③ 部署目录 + systemd(unit 从本仓库 deploy/agent-symbiosis.service 拷入)
mkdir -p /opt/agent-symbiosis
cp deploy/agent-symbiosis.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable agent-symbiosis

# ④ nginx 站点(先只启 80 拿证书,签发后再放 443 块)
cp deploy/nginx-symbiosis.conf /etc/nginx/sites-available/symbiosis
ln -sf /etc/nginx/sites-available/symbiosis /etc/nginx/sites-enabled/
#   注释掉 443 server 块 → nginx -t && reload → 跑 ⑤ → 再放开 443 → reload
/opt/cc4-certbot/bin/certbot certonly --webroot -w /var/lib/cc4-acme -d symbiosis.hwj123hwj.asia \
  --non-interactive --agree-tos --email <YOUR_EMAIL>

# ⑤ Cloudflare DNS(需 cloudflare-api-token)
# POST /zones/<zone_id>/dns_records {"type":"A","name":"symbiosis","content":"<源站IP>","proxied":true}

# ⑥ GitHub Secrets
gh secret set DEPLOY_SSH_KEY < ~/.ssh/ai-video-studio-key2.pem
secret get glm-api-key | gh secret set BIGMODEL_API_KEY -R nightgopher/agent-symbiosis
```

## 5. 日常运维

```bash
ssh ai-video-studio                                # 本机 ~/.ssh/config 有别名
systemctl status agent-symbiosis                   # 服务状态
journalctl -u agent-symbiosis -n 50 --no-pager     # 看日志(启动时打印所选模型)
tail /opt/agent-symbiosis/apps/server/logs/audit.jsonl   # 工具调用审计
systemctl restart agent-symbiosis                  # 重启
# 手动部署一次(等同 CI 后半段):
cd /opt/agent-symbiosis && pnpm install --frozen-lockfile && systemctl restart agent-symbiosis
# 回滚:git checkout <旧提交> && 推送,让 CI 重新部署
```

## 6. 填坑实录(2026-12-11 首次部署)

| 坑 | 症状 | 解法 |
| --- | --- | --- |
| Actions `steps.if` 不支持 `secrets` 上下文 | 工作流 0 秒失败、无 job | 判断先写入 `$GITHUB_OUTPUT`,再用 `steps.<id>.outputs` 判断 |
| pnpm workspace 的 bin 不在根 `.bin` | systemd 203/EXEC 找不到 tsx | ExecStart 指向 `apps/server/node_modules/.bin/`(后改 node 直调 `tsx/dist/cli.mjs`) |
| 系统 Node 20 缺 `fs.globSync` / undici8 需要 zstd | 启动即 SyntaxError/TypeError | 旁挂 `/opt/node22` ≥22.15(现 v22.21.1),ExecStart 用绝对路径 node |
| ego/CI 环境的 PATH 缺 homebrew 与 npm-global | `secret set` 报 `bw` 找不到 | spawn 时显式 `PATH=~/.npm-global/bin:/opt/homebrew/bin:...` |

## 7. 安全边界(当前状态,演示级)

- 认证是 demo 级:选角色即登录(HMAC token),**无真密码**;生产须换 SSO,identity 结构不变
- 模型 API key 只存在于 GitHub Secrets 与服务器 root-only 文件;仓库、前端、日志中均无
- `?demo-token=` 直登链接是演示特性:**仅用于教学演示场合**,链接泄漏=身份泄漏
- 8000 端口已只绑 127.0.0.1 经 nginx 反代;防火墙仅开放 22/80/443/8000(8000 可考虑关掉,保留 443 即可)
