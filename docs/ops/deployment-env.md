# 部署与环境变量清单（wx-claw-bot）

> 依据：ADR-0004 L3（env 约定沿用 code-bot：`process.env.XXX || 默认路径`，部署改数据目录不改代码）、L5（部署基线：家庭 3–6 账号、单机常驻、pm2/systemd 守护）、#5 报告 §4.5（风险提示）。

## 环境变量总表

| 变量 | 归属层 | 缺省 | 说明 |
|---|---|---|---|
| `ILINK_ACCOUNTS_FILE` | ilink | `src/ilink/.ilink-accounts.json` | 账号名册 + 凭证（含 bot_token）；文件 `0600`，gitignore（L3） |
| `ILINK_CURSORS_FILE` | ilink | `src/ilink/.ilink-cursors.json` | 长轮询游标（P6 防重/漏）；`0600`，gitignore（L3） |
| `ILINK_SESSION_FILE` | ilink | `src/ilink/.ilink-session.json` | （保留名，对齐 code-bot 与旧原型；新架构收敛于 accounts，此项兜底） |
| `LLM_PROVIDER` | agent | `deepseek` | LLM 提供方（D9 内部可插拔适配器）：`deepseek`（默认）/ `local`（留位） |
| `DEEPSEEK_API_KEY` | agent | 无 | DeepSeek API 密钥；只从 env 读、绝不离库/落盘（D5） |
| `MCP_CONFIG_FILE` | agent | `src/agent/mcp.config.json` | MCP 服务器列表（名 → 启动命令/地址）；stdio 首版（M6） |
| `AGENT_DATA_DIR`（可选） | agent | `src/agent/data/` | 记忆 SQLite 库目录（`*.db` gitignore）；部署可指向 NAS/持久卷 |

> 数据文件三类敏感物全部 gitignore：`.ilink-accounts.json` / `.ilink-cursors.json` / `.ilink-session.json` / `*.db` / `.env`（根 `.gitignore` 已覆盖，ADR-0004 L1）。

## 部署基线（ADR-0004 L5）

- 运行形态：单机常驻（本机/NAS 或云 VPS）+ 进程守护 pm2 起步（更稳可换 systemd）。
- 家庭规模：3–6 个账号（对应 3–6 位家人各自的微信 bot）。
- 建议 `.env` 最小集（示例，**绝不提交**）：

```
DEEPSEEK_API_KEY=sk-...
LLM_PROVIDER=deepseek
MCP_CONFIG_FILE=/opt/wx-claw-bot/mcp.config.json   # 可选，缺省用包内路径
```

## 启动步骤（人工）

1. `pnpm install`（项目级 `.npmrc` 公有源，避本机私有源 P9）
2. 配置 `.env`（上表最小集）
3. 启动 agent 入口 → ilink 依次登录各账号（扫码，P7）→ 每位家人给自己的 bot 账号发一条消息完成预热（P5，拿到 `context_token` 后才有主动推送能力）
4. `pm2 start` 常驻；`-14` 时 ilink 发 `session-expired` 事件、提示重登（P8；官方暂停 1h 不自动重扫，本项目停该账号请求等人工重登）

## 降级预案（ADR-0004 L4，仅文档备注不实现）

- 若 iLink 通道不可用（条款保留变更/中止权力，#5 §4.5 风险）：回退 SPEC v1 企微 webhook 群通知路线。
- 本项目**不做**企微 webhook 实现（Out of scope）。

## 实现期核对项遗留（对应 #8 范围 4）

- [x] DeepSeek 联网搜索接口形态 → `docs/research/deepseek-web-search-api.md`（Responses API 首选）
- [x] sqlite-vec 的 Node 绑定 → `docs/research/sqlite-vec-node-and-ilink-qrcode.md`（`sqlite-vec@0.1.9` + `allowExtension:true`，macOS 遇 OMIT_LOAD_EXTENSION 换 better-sqlite3）
- [x] `get_bot_qrcode` 字段语义 → 同上（`qrcode`=敏感凭据不外发；`qrcode_img_content`=URL 文本可直接下发）
- [x] 部署 env 清单 → 本文档