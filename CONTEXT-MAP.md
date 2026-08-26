# CONTEXT-MAP — wx-claw-bot 家庭 iLink Agent

多上下文布局（见 `docs/agents/domain.md`）：每个上下文一个 `CONTEXT.md`；系统级决策在 `docs/adr/`。

## 上下文

| 上下文 | 职责（一句话） | CONTEXT.md |
|---|---|---|
| `src/contracts` | 共享类型契约：`MessageEvent`、`visibleTo`、工具契约、`MemberId`——类型唯一事实源 | `src/contracts/CONTEXT.md`（已建立） |
| `src/agent` | Agent 本体：共享记忆（SQLite + sqlite-vec）、`LLM_PROVIDER`、工具注册表、多用户识别 | `src/agent/CONTEXT.md`（随实现建立） |
| `src/ilink` | iLink 链接层：协议客户端、多账号登录/扫码、长轮询游标、`UIAdapter` 插口 | `src/ilink/CONTEXT.md`（已建立） |

> 上下文 CONTEXT.md 按 `docs/agents/domain.md` 约定在实现时创建；缺失时静默处理，不阻塞探索。

## 系统级文档

- `docs/adr/` — 决策记录：0001（边界与契约）、0002（消息模型与路由）、0003（记忆·LLM·工具）、0004（Monorepo·双轨）。
- `docs/agents/` — 工程技能约定：`issue-tracker.md`、`triage-labels.md`、`domain.md`。
- `AGENTS.md` — 根约定与 Branching。
- `docs/research/ilink-pitfalls-recheck.md` — iLink 现状复核（P1–P8，事实依据源）。

## 术语

术语词典已随 `src/contracts/CONTEXT.md`（消息/身份/可见性/幂等/工具）与 `src/ilink/CONTEXT.md`（账号/会话钥匙/轮询/发送语义/扫码/失效）建立；`src/agent/CONTEXT.md` 补齐后回填。系统级决策见 `docs/adr/` 0001–0004；域概念与术语另见 wayfinder 地图 Notes（`dtdths/wx-claw-bot#1`）。