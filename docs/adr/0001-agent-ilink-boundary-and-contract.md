# #2 决策记录 — 划定 Agent 本体与 iLink 链接层的模块边界与契约

> 来源：wayfinder 地图 #1 的 grilling（HITL，两轮，用户逐项拍板）。状态：已定案，可进入实现。
> 关联：#5 调研报告（docs/research/ilink-pitfalls-recheck.md，commit 3b7a394）为本记录的事实依据。

## D1 职责切分（确认票面 + 两条边界原则）

- `src/ilink`：多账号登录、扫码状态机（P7）、`getupdates` 长轮询（P6 游标）、`sendmessage` P1 完整模板、`-14` 停手+提示重登、持久化 `.ilink-accounts.json` + `cursors.json`。
- `src/agent`：共享记忆、LLM 调用、工具分发、多用户识别。
- 边界原则 (a) **账号抽象**：ilink 对 agent 只暴露不透明 `accountId`，agent 永不触及 `bot_token`/`context_token`/扫码凭证。
- 边界原则 (b) **多用户识别在 agent**：ilink 只传 `(sourceAccountId, fromUserId)` 元组，映射到「记忆里的人」由 agent 完成。

## D2 契约形态（进程内）

- outbound（agent→ilink）：**同步方法调用**，成败体现在返回值/异常（P1/P2 语义收进 ilink）。
- inbound（ilink→agent）：**事件订阅**：`message` / `scan-state` / `session-expired` / `notice`。
- 无队列、无 HTTP 服务器。

## D3 消息对象（agent 可见）

```ts
MessageEvent = {
  sourceAccountId: string  // 哪个 bot 账号收的
  fromNick: string         // 记忆层昵称（映射在 agent）
  fromUserId: string       // 协议原始 ID
  text: string
  type: string             // 消息类型（含 voice 转写文本等）
  timestamp: string
  sessionKey: string       // 不透明小票；context_token 留在 ilink 层按账号+用户映射
}
```

- 去重：协议无服务端消息 ID（P2：官方用本地 `client_id`），用 `(sourceAccountId, fromUserId, timestamp)` 组合兜底。

## D4 错误与重试边界（分层自治）

- ilink 自治：P6 35s 超时静默重连、游标原子持久化（成功且非空才替换）、P1 字段不全拒发、`-14` → 停该账号请求 + 发 `session-expired` 事件 + 提示重登（**不无间隔重试**，官方 2.4.6 暂停 1h）。
- agent 自治：LLM 超时/重试/降级（「稍后重试」类提示）。
- 错误码最小集：ilink `session-expired | not-logged-in | send-failed | rate-limited`；agent `llm-timeout | llm-error`。两层互不重试对方。

## D5 敏感隔离

- 敏感物（`bot_token`/`context_token`/原始报文）只存 ilink 层；账号文件 `0600`。
- agent 记忆与日志永不出现 token；`.env`/`.ilink-accounts.json`/`.ilink-cursors.json`/`.ilink-session.json` 全部 `.gitignore`。

## D6 消息路由（「全量过大脑」落地 = 方案 C）

- **全量进本地记忆**（零 LLM 成本）+ **按需过 LLM**（疑似提问/被点名/明确求答才生成回复）。
- 「X说」转发走 ilink 路由，不过 LLM。→ 路由细节归 #3。

## D7 记忆存储（用户选 B：SQLite + sqlite-vec，同库双能力）

- agent 独立 SQLite 库（`node:sqlite`，Node 24 稳定）+ sqlite-vec 扩展；三表起步 `chat_log` / `family_memory` / `member_profiles` + 向量表；与 ilink 的账号/游标文件**物理隔离**，均 gitignored。
- 三条设计承诺：
  1. **嵌入模型默认本地**：`bge-small-zh`（transformers.js，CPU 可跑、不联网、隐私好）；云端（Qwen text-embedding 等）可选但需接受家庭文本出境。
  2. **消息常驻**：嵌入失败仍先存消息（向量可空），后台回填，绝不因模型故障丢记录。
  3. **模型版本入档**：元信息表记录嵌入模型 id/维度，模型升级可增量重嵌。
- 向量/嵌入细节、遗忘与压缩策略 → #4 细化。

## D8 复用策略（适当取舍）

- `ilink.mjs`：**核心照搬**（P7 状态机、P1 模板、P2 判定）；**抽终端 IO**（`readStdinLine`/`renderQr` → 可注入 UIAdapter，CLI/未来网页共用）；**inbound 长轮询循环从 `prototype/ilink-echo.mjs` / `ilink-relay.mjs` 迁入**（service/lib 现无收消息代码）并按 #5 报告升级（采纳服务端 `longpolling_timeout_ms`、游标成功才替换）。
- `accounts.mjs`：照搬 + `0600` + 加密预留位。
- `agent.mjs`：**整体弃用**（前缀触发与 HTTP 适配器不是新形态）。
- prototype 实测脚本：留参考，不迁。

## D9 AGENT_ENDPOINT

- **废除 HTTP 透传**；LLM 作为 agent 内部可插拔适配器（`LLM_PROVIDER` 配置选 provider，本地/远程皆可），不引入 HTTP 服务器。

## D10 约束基线（用户 Q8 修正后）

- 允许第三方依赖，**分层纪律**：agent 层放开；ilink 协议层尽量零依赖。
- **Node ≥24 LTS**（内置 `node:sqlite` 稳定）；pnpm + 项目级 `.npmrc` 公有源（P9）；根 `.gitignore` 补齐敏感文件。

## D11 接口草案（第一版签字稿，细节留实现票）

```ts
interface Ilink {
  accounts(): Promise<AccountView[]>        // [{accountId, nick, online, boundUser}]
  login(nick: string): Promise<LoginHandle> // 触发扫码；界面经注入的 UIAdapter
  logout(accountId: string): Promise<void>
  send(accountId: string, toUserId: string, text: string, sessionKey: string): Promise<SendResult>
  on(event: 'message' | 'scan-state' | 'session-expired' | 'notice', handler: (payload) => void): void
}
// UIAdapter = 二维码渲染/配对码输入的注入插口（CLI / 未来管理页），渲染细节后议
```

---

