# wx-claw-bot

家庭 iLink Agent：用腾讯 iLink ClawBot 私聊互转模拟家庭群聊的中继 + 共享记忆 Agent。

> 规划期产出（地图 #1 与决策 ADR-0001~0004、调研报告）见 `docs/`；实现中，首版三包骨架在 `feat/8-contracts-ilink-agent`。

## 结构（ADR-0004 L1 monorepo）

```
src/
├─ contracts/   # 共享类型契约（MessageEvent/visibleTo/工具契约/MemberId）——类型唯一事实源
├─ ilink/       # iLink 链接层：登录扫码/长轮询游标/完整模板发送/UIAdapter 插口
└─ agent/       # Agent 本体：SQLite+sqlite-vec 记忆 / LLM_PROVIDER / 三来源工具注册表
docs/
├─ adr/         # 决策记录 0001-0004（边界/消息模型/记忆工具/Monorepo）
├─ agents/      # 工程技能约定（issue-tracker/triage-labels/domain）
├─ research/    # 调研：iLink 坑位复核、DeepSeek 搜索接口、sqlite-vec/qrcode 字段
└─ ops/         # 部署与环境变量清单
```

## 快速开始

```bash
pnpm install        # 项目级 .npmrc 公有源（避本机私有源）
pnpm check          # typecheck + 全量测试
```

运行与部署见 [`docs/ops/deployment-env.md`](docs/ops/deployment-env.md)。

## 关键设计（细节回 ADR）

- **两水位幂等**：ilink 游标（协议拉取水位）+ agent 处理表（业务水位，组合键 `(sourceAccountId, fromUserId, timestamp)` + SQLite 唯一约束兜底）。
- **可见性**：`visibleTo` 一律协议 id、受众含发起者、ilink 发送剔除发起者、缺省仅发起者。
- **边界**：ilink 只懂不透明 `accountId`；多用户识别在 agent；敏感物（bot_token/context_token）永不出 ilink 层。
- **工具**：builtin/skills/MCP 三来源统一注册表（MCP stdio 首版）；不做外部 webhook 入站与沙箱执行。
- **双轨**：企微 webhook 砍掉（Out of scope），留文档级降级预案。