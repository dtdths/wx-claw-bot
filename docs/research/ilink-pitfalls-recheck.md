# 调研报告：复核 iLink 现状与坑位（P1–P8、openclaw-weixin@2.4.6）是否仍成立

> 关联：wayfinder map issue #1 下的 research 票「复核 iLink 现状与坑位（P1-P8、v2.4.6）是否仍成立」（issue #5）。
> 依据仓库：本报告引用 `code-bot` 仓库为**实测结论**（只读，未改动），`@tencent-weixin/openclaw-weixin@2.4.6` npm 包 tarball 内 `dist/` 编译产物为**官方插件源码**（主证据）。
> 复核时间：以 npm registry 数据（2.4.6 发布 2026-06-22，至今无更新）为锚点。

---

## 0. 结论摘要

**总判定：P1–P8 八条坑位全部仍然成立，无需推翻；协议层无破坏性变动；官方插件无新增群聊/公共私聊通道；版本 2.4.6 至今仍是 npm `latest`，其 dist 与 2.4.5 逐字节一致（纯发布整理），自 2026-06-22 后官方仓库无新提交。**

- **P1（完整 BOT 字段）/ P5（context_token 预热）/ P6（35s 长轮询+游标）/ P7（扫码全状态）**：仍成立，且在官方 2.4.6 源码中有逐字段/逐状态一一对应。
- **P2（message_id 假成功）**：仍成立；2.4.5 起官方把「假成功」从「完全不校验」收紧为「校验 `ret` 非零即抛错」，但 `ret=0`/HTTP 200 仍不等于送达，官方连服务端 `message_id` 都不采用、直接用本地 `client_id` 当消息 ID。
- **P3（私聊私有）/ P4（群聊不支持）**：仍成立；官方插件 `capabilities.chatTypes` 只有 `["direct"]`，inbound `ChatType` 硬编码 `direct`，发送路径无群聊分支。旧第三方文档「群聊原生支持」的说法基于 v1.0.2、且与同文档自己的第 8 节矛盾，**不采信**。
- **P8（-14 会话超时）**：仍成立，语义修正为「**bot token 失效/过期**」（2.4.5 官方把内部命名从 `SESSION_EXPIRED_ERRCODE` 改为 `STALE_TOKEN_ERRCODE`）；官方处理是暂停该账号全部请求 1 小时再继续轮询，**不自动重新扫码**。
- **新变动（不影响既有结论、但要纳入规格）**：新增 `getconfig`/`sendtyping`（"正在输入"指示）、`msg/notifystart`/`msg/notifystop`（生命周期通知）、`getuploadurl`（媒体，此前已记录）、消息 `item_list.type` 11/12（工具调用进度）、出站 `run_id` 字段、`local_token_list`（最多 10 个、扫码时上送以识别已绑定端）；`get_bot_qrcode` 现为 **POST**（旧资料写 GET）。
- **费率/限流/条款**：官方 README（npm 包内与 GitHub `main` 完全一致）**没有任何**限流、费率、群聊或条款变更的表述；《微信ClawBot功能使用条款》原文未见官方公开页面可核实（仅第三方文档引述 4.6/4.7/5.3/7.2 条，见 §4.5）。

---

## 1. 复核范围与方法（证据源）

| 证据 | 级别 | 出处 |
|---|---|---|
| `code-bot` 仓库实测结论（PITFALLS.md、SPEC.md §14、prototype/README.md 实测表） | 主证据·实测 | `/Users/user/Documents/code/d/code-bot/PITFALLS.md`、`SPEC.md`、`prototype/README.md`、`service/lib/ilink.mjs`（只读引用） |
| 官方插件源码 `@tencent-weixin/openclaw-weixin@2.4.6`（npm tarball 内 `dist/src/**`） | 主证据·源码 | 复现：`curl -L https://registry.npmjs.org/@tencent-weixin/openclaw-weixin/-/openclaw-weixin-2.4.6.tgz \| tar -xz`；本文引用 `dist/src/...:行号` |
| 官方 README（包内 `README.zh_CN.md` 与 GitHub `Tencent/openclaw-weixin@main` 逐字节一致，`diff` 无差异） | 主证据·文档 | 包内 `README.zh_CN.md`；GitHub raw：`https://raw.githubusercontent.com/Tencent/openclaw-weixin/main/README.zh_CN.md` |
| npm registry 版本/时间线 | 主证据·事实 | `https://registry.npmjs.org/@tencent-weixin/openclaw-weixin`（`time`/`dist-tags`） |
| 第三方解析 `hao-ji-xing/openclaw-weixin` `weixin-bot-api.md`（**基于 v1.0.2，2026-03 之后仓库未再推送**） | 次证据·仅交叉核对 | `https://raw.githubusercontent.com/hao-ji-xing/openclaw-weixin/master/weixin-bot-api.md` |
| 第三方 `SiverKing/weixin-ClawBot-API` Python 实现文档（基于 2.4.6，2026-06-22 后） | 次证据·独立交叉验证 | `https://raw.githubusercontent.com/SiverKing/weixin-ClawBot-API/master/weixin-openclaw-api-py-docs.md` |

版本事实（npm registry `time`，`dist-tags.latest = 2.4.6`）：

- `2.4.6`：2026-06-22T13:23:39Z 发布；与 `2.4.5`（同日 13:17:28Z）的 `dist/` **逐字节相同**（`diff -rq` 无差异），即 2.4.6 是发布整理、无协议变动。GitHub `Tencent/openclaw-weixin` 最近提交为 `cef0bfc3 release v2.4.6`（2026-06-25），其后无新提交。
- 自 2.4.6 之后 **没有任何更新版本**，code-bot 引用的 v2.4.6 源码至今仍是官方最新。

---

## 2. 逐项 P1–P8 复核

### P1（严重）sendmessage 缺 BOT 完整字段 → "假成功"静默不投递 —— **仍成立**

官方 2.4.6 的每条出站文本/媒体消息都构造同一个完整模板，`message_type`/`message_state`/`client_id` 三个字段是发送路径的组成部分：

- `dist/src/messaging/send.js:16-25`（`buildTextMessageReq`）：`msg = { from_user_id: "", to_user_id, client_id, message_type: MessageType.BOT, message_state: MessageState.FINISH, item_list, context_token?, run_id? }`。
- `dist/src/messaging/send.js:76-87`（`sendMessageItemWeixin`）与 `:117-128`（`sendMediaItems`）同模板。
- `dist/src/api/types.js:12-16`：`MessageType = { NONE:0, USER:1, BOT:2 }`；`:27-31`：`MessageState = { NEW:0, GENERATING:1, FINISH:2 }` —— 即 code-bot P1 模板里的 `message_type:2`=BOT、`message_state:2`=FINISH 语义与官方一致。
- 包内 `README.zh_CN.md:281-282` 消息结构表同样定义 `message_type`（1=USER/2=BOT）与 `message_state`（0=NEW/1=GENERATING/2=FINISH）。
- 与 code-bot 实测一致：`PITFALLS.md:7-18`（v2.1 补齐字段后 A↔B 互传全部送达）、`service/lib/ilink.mjs:176-193`（发送模板含三字段）。

**结论**：字段本身和"缺字段即不投递"的坑位现状均未变；唯一强化是 2.4.5 起官方 `sendMessage` 校验响应 `ret`（见 P2），即"完全不校验"的旧状态已不存在，但官方仍不校验投递。

### P2（相关）返回 message_id ≠ 送达 —— **仍成立（官方自 2.4.5 起部分收紧）**

- 官方 `sendMessage`（`dist/src/api/api.js:412-425`）解析响应并**只校验业务码**：`if (resp.ret && resp.ret !== 0) throw`。CHANGELOG.zh_CN.md [2.4.5]：「`sendMessage` 现在解析服务端返回的 `SendMessageResp`（`ret`/`errmsg`），`ret` 非零时抛错，**避免消息发送静默失败**」。
- 但官方**并不采用服务端返回的 `message_id`**：`dist/src/messaging/send.js:67,100,143` 返回的 `messageId` 是本地生成的 `client_id`（`openclaw-weixin-<uuid>`），`message_id` 从未被当作任何成功/投递依据。
- 第三方 Python 文档（基于 2.4.6）同款结论「不能只凭 HTTP 200 判断消息已经投递」（`weixin-openclaw-api-py-docs.md:442`）。
- code-bot 原有规避仍适用：`PITFALLS.md:20-23`（`message_id` 只作受理凭证，投递确认需人工在微信端核实）；`service/lib/ilink.mjs:190-193` 与官方同策略（`ret` 显式非 0 才算失败）。

**结论**：坑位成立；官方 2.4.5 已把"任何响应都当成功"收紧为"业务 `ret` 非 0 即失败"，wx-claw-bot 沿用 code-bot 的 `ret` 校验即可，不必再加逻辑。**`ret=0` 仍不代表送达。**

### P3（架构级）机器人联系人私有：普通私聊不进流 —— **仍成立**

- 官方插件 `capabilities.chatTypes` 只有 `["direct"]`（`dist/src/channel.js:132`）；inbound 转换硬编码 `ChatType: "direct"`（`dist/src/messaging/inbound.js:174`）。
- 出站端同样以「对方必须先给 bot 发过消息」为前提：`dist/src/channel.js:44-68`（`resolveOutboundAccountId`）在没有该收件人的 `context_token` 时直接抛错，错误文案要求「`ensure the recipient has recently messaged the bot`」。
- code-bot 实测结论未变：`PITFALLS.md:26-29`、`prototype/README.md:39`（④ 其他微信号普通私聊不进 getupdates 流）。

**结论**：机器人联系人仍只存在于「绑定者 ↔ 自己的机器人联系人」之间；"一个 bot 多人共享"仍不成立，多人参与 = 每人各绑各的微信号（官方 README「添加更多微信账号」一节同样按账号条目多开）。

### P4（架构级）群聊不支持 —— **仍成立**

- 官方插件无任何群聊会话能力：`capabilities.chatTypes: ["direct"]`（`dist/src/channel.js:132`）；inbound 转换（`dist/src/messaging/inbound.js:162-195`）完全不读 `session_id`/`group_id`，只留 `from_user_id`；发送路径无群分支（`send.js` 全为 `to_user_id` 单收件人）。
- 第三方 Python 文档（2.4.6 版）明确：`weixin-openclaw-api-py-docs.md:490`「群聊仍不能据此宣称正式支持：官方插件把入站 `ChatType` 固定为 `direct`，发送路径也没有群聊分支。收到带 `group_id` 的消息时应单独记录或拒绝处理」。
- ⚠️ **对旧第三方文档的勘误**：`hao-ji-xing/openclaw-weixin` `weixin-bot-api.md` 表格声称群聊「原生支持（`group_id` 字段）」——该文档基于 **v1.0.2**（2026-03，仓库 2026-03-22 后无推送），且其自身第 8 节又写「群聊可能需要额外权限」，自相矛盾；对照 2.4.6 源码此说法**不成立**。code-bot 实测（`PITFALLS.md:32-35`、`prototype/README.md:38`：绑定账号无法拉进群、`group_id`/`session_id` 均为空）继续采信。
- 未发现任何官方 README/发布说明宣布群聊开放。

**结论**：群聊双向对话仍无官方路；「各自私聊 + 本地中继」模拟仍是唯一路径。

### P5 context_token = 会话钥匙，回复必须带回；主动推送需预热 —— **仍成立**

- 官方对每条 inbound 消息都会登记 `context_token` 到「账号+用户」键：`dist/src/messaging/process-message.js:179-182`（`setContextToken(accountId, from_user_id, contextToken)`），存于内存 + 磁盘（`dist/src/messaging/inbound.js:26-43,87-99`），网关重启时恢复（`dist/src/channel.js:347` `restoreContextTokens`）。
- 出站必取最近 token：`dist/src/channel.js:169-181`（`sendText` 用 `getContextToken(accountId, ctx.to)`）；无 token 时解析不出出站账号（`channel.js:65-67`）——即**没有预热就没有主动推送**，官方同样如此。
- 包内 `README.zh_CN.md:284`：「`context_token` … 回复时需回传」。
- Python 文档（2.4.6）细化规则：`weixin-openclaw-api-py-docs.md:357-361`（回复带本条 token；主动推送用「账号+用户」最近有效 token；不得跨账号/跨用户复用 token），并记录了「复用第一条的 token 无效」的实测坑（`:631`）。
- code-bot 印证：`PITFALLS.md:37-40`、`prototype/README.md:66-68`（预热：对方先给自己的 bot 发一句，服务记下 `context_token` 后才能主动转发）。

**结论**：仍成立，且官方实现与 code-bot 的规避（持久化最近 token、发送必带最新 token）完全同构。

### P6 getupdates 长轮询：约 35s 超时是常态；游标续传、无历史消息 —— **仍成立**

- 官方客户端 `getupdates` 默认超时 `DEFAULT_LONG_POLL_TIMEOUT_MS = 35_000`（`dist/src/api/api.js:170`）；超时（AbortError）视为正常控制流，返回空 `{ret:0, msgs:[], get_updates_buf: 原游标}` 让调用方直接续轮（`api.js:352-384`，尤其是 `:370-381`）。
- 服务端建议 `longpolling_timeout_ms`（包内 `README.zh_CN.md:156,167`：`35000`），官方会采纳并用于下一轮（`dist/src/monitor/monitor.js:56-59`）。
- 游标持久化：`get_updates_buf` 按账号存盘（`dist/src/storage/sync-buf.js:39-63`），成功且新游标非空才替换（`monitor.js:88-92`；Python 文档 `:257-260` 同款「只在成功且非空时替换」）。
- 无历史消息 API；旧字段 `sync_buf` 仅为 deprecated 兼容（Python 文档 `:257`）。
- code-bot 印证：`PITFALLS.md:42-45`、`service/lib/accounts.mjs:29-35`（游标持久化）、`ilink.mjs:33-40`（35s Abort 超时）。

**结论**：仍成立；client 侧 35s 与 server 侧 hold 约 35s 两处都得到官方源码背书。

### P7 扫码登录：一码一绑 + 配对码 + 过期刷新 + IDC 跳转 —— **仍成立（无变化）**

官方 2.4.6 扫码状态机与 code-bot P7 列出的状态**完全一致**（`dist/src/auth/login-qr.js:205-313`）：

| 状态 | 官方处理（login-qr.js 行号） | code-bot P7 |
|---|---|---|
| `wait` | `:206-210` 等待 | ✅ |
| `scaned` | `:211-221` 已扫码、等待确认（配对码正确则清暂存） | ✅ |
| `need_verifycode` | `:222-231` stdin 输入手机显示的数字配对码 | ✅ |
| `expired` | `:232-249` 刷新二维码，`MAX_QR_REFRESH_COUNT=3` 上限（`:151`） | ✅ 约 3 次 |
| `verify_code_blocked` | `:250-270` 多次输错，同样计入刷新上限 | ✅ |
| `binded_redirect` | `:271-280` 该微信号已绑定，优雅退出（2.4.3 修复误判为失败） | ✅ |
| `scaned_but_redirect` | `:281-292` 切到 `https://<redirect_host>` 继续轮询 | ✅ IDC 跳转 |
| `confirmed` | `:293-313` 记录 `bot_token`/`ilink_bot_id`/`ilink_user_id`/`baseurl` | ✅ |

- 固定入口 `https://ilinkai.weixin.qq.com`、`bot_type=3`、单次状态轮询超时 35s（`login-qr.js:8,10,12`）。
- 2.3.1 起扫码时上送 `local_token_list`（本地最近最多 10 个 `bot_token`，`login-qr.js:25-38`），服务端据此识别已绑定端并下发 `binded_redirect` —— code-bot `ilink.mjs:96-102` 已实现同款。
- code-bot 印证：`PITFALLS.md:47-50`、`service/lib/ilink.mjs:95-173`。

**结论**：仍成立，无任何状态增减；code-bot 状态机与官方一一对应。

### P8 登录后不是永久在线：-14 会话超时 —— **仍成立（语义修正 + 官方处理方式补充）**

- `-14` 定义：官方 `dist/src/api/session-guard.js:4` `STALE_TOKEN_ERRCODE = -14`；monitor 在 `ret`/`errcode` 任一为 -14 时进入失效分支（`dist/src/monitor/monitor.js:60-71`）。
- **语义修正**：2.4.5 官方将内部命名从「session expired」改为「stale token」，明确 -14 是 **bot token 失效/过期**而非普通会话超时（`CHANGELOG.zh_CN.md:[2.4.5]`）；包内 `README.zh_CN.md:163` 仍简写为「`-14` = 会话超时」，以源码/变更日志为准更准确。
- **官方处理方式**：`-14` 后暂停该账号**全部请求 1 小时**（`session-guard.js:2,7-11`；`monitor.js:65-70` 睡眠 1 小时后继续轮询），期间出站 `assertSessionActive` 抛错（`session-guard.js:36-41`）。官方**不自动重新扫码**，恢复在线需人工干预。
- Python 文档（2.4.6）：`:453-457`「官方插件会暂停该账号全部请求 1 小时…独立客户端可采用更适合自己的策略：立即停止业务请求，通知用户重新登录…**无论选择哪种方式，都不能在 -14 后继续无间隔轮询**」。
- code-bot 印证：`PITFALLS.md:52-55`（监测 -14、提示重新扫码，凭证持久化但不提交 git）。

**结论**：坑位成立；建议将 P8 措辞从「会话超时」修正为「bot token 失效（-14，官方 2.4.5 更名为 stale token）」，并补充官方「暂停 1h、不自动重登录」的行为作为对照。

---

## 3. 能力边界复核

| 边界 | 复核结果 | 证据 |
|---|---|---|
| 群聊仍不支持 | ✅ 仍不支持 | `channel.js:132` `chatTypes:["direct"]`；`inbound.js:174`；Python 文档 `:490`；官方 README 全文无群聊表述 |
| 私聊仍私有（P3） | ✅ 仍私有 | 同 P3：出站无 token 即解析不出账号（`channel.js:44-68`） |
| 主动推送仍需预热 | ✅ 仍需预热 | `channel.js:65-67`「recently messaged the bot」；P5 证据链 |
| 兼容"多账号同在线" | ✅ 支持 | 官方 README「添加更多微信账号」；`channel.js` 多账号登录/恢复；`sync-buf.js` 按账号存游标 |
| 有新接口 | ✅ 有（相对 code-bot 已知面） | `getconfig`/`sendtyping`（打字指示）、`msg/notifystart`/`msg/notifystop`（生命周期通知，best-effort）、`getuploadurl`（媒体，code-bot 附录已记录）；接口全表见包内 `README.zh_CN.md`「后端 API 协议」及 `api.js:386-483` |
| 有新消息类型 | ✅ 有 | `item_list.type=11` TOOL_CALL_START / `12` TOOL_CALL_RESULT（2.4.4+，`types.js:24-25`、`reply-progress-sender.js:59-78`）；出站新增可选 `run_id`（`send.js:24`、`process-message.js:183`） |
| 协议方法有变 | ⚠️ 有 | `get_bot_qrcode` 现为 **POST + body `{local_token_list}`**（`login-qr.js:43-49`；Python 文档 `:64`：GET 仅作兼容回退）——code-bot 已用 POST，无需改 |
| 汇率/限流/条款变更 | ❓ 官方无公开信息 | 官方 README/npm 无任何限流/费率/条款变更表述；限流只能实测（Python 文档 `:373` 同结论「官方未公开，需要实测」）；条款见 §4.5 警示 |
| 版本仍最新 | ✅ 2.4.6 即 latest | npm `dist-tags.latest=2.4.6`（2026-06-22 发布）；GitHub 2026-06-25 后无提交 |

---

## 4. 对 code-bot SPEC §14.1 与 PITFALLS 的增补/修正（补丁文本，可直接粘贴）

> code-bot 只读，以下仅为**建议补丁**，粘贴到对应文件即用。

### 4.1 PITFALLS.md —— 修正 P8 措辞（替换第 52-55 行整段）

```markdown
## P8 登录后不是永久在线：token 失效（errcode -14）需要重新扫码

- **现象**：`getupdates`/`sendmessage` 返回 `errcode`/`ret = -14`，含义是 **bot token 已失效/过期**（官方 2.4.5 起内部命名从 "session expired" 改为 "stale token"，不再是"会话超时"这种表述）。
- **官方行为（2.4.6 源码）**：-14 后暂停该账号全部请求 1 小时再继续轮询（不自动重新扫码），期间出站请求直接抛错。
- **规避**：监测 -14 → 立即停止该账号业务请求 → 提示用户重新走扫码流程；**不得在 -14 后无间隔重试**（官方暂停 1h 即为此设计）；凭证（`bot_token`）本地持久化但绝不提交 git。
- **状态**：已验证（复核 2.4.6：仍成立，仅语义描述更新）。
```

### 4.2 PITFALLS.md —— P2 补一行官方收紧说明（追加在第 23 行「规避」段后）

```markdown
- **官方收紧（2.4.5+）**：官方 `sendMessage` 自 2.4.5 起解析响应并校验业务码，`ret` 非 0 即抛错（"避免消息发送静默失败"）；但 `ret=0`/HTTP 200 仍不代表送达，官方连服务端 `message_id` 都不采用、直接用本地 `client_id` 作消息 ID——"受理≠送达"结论不变。
```

### 4.3 PITFALLS.md —— 附录「不是坑，但值得记住的能力」追加（加在文件末尾或第 67 行图片链路之后）

```markdown
- **打字指示（2.4.x 新接口）**：`getconfig` 拿 `typing_ticket`（按「微信账号+对端」缓存）→ `sendtyping {status:1}` 显示"正在输入"、`status:2` 取消（务必放 finally）；与 agent 长回复配合体验明显提升。
- **生命周期通知（2.3.1+）**：启动/停止时 best-effort 调 `msg/notifystart`、`msg/notifystop`，失败只告警不阻断消息循环。
- **工具进度消息（2.4.4+）**：`item_list.type=11/12`（tool_call_start/result）与 `run_id` 字段，服务 agent 工具调用进度展示；非必需能力，解析入站时不要把未知 type 当文本。
- **请求细节**：`get_bot_qrcode` 是 POST + body `local_token_list`（旧资料写 GET 已过时）；不要手动设 `Content-Length`（2.4.2 起因 Node 24/undici 移除）。
```

### 4.4 SPEC.md §14.1 —— 修正「未验证」段（替换第 203 行）

```markdown
- 未验证→已确认：iLink **主动推送**需要**预热前提**——必须先收到对方消息拿到其 `context_token`（官方出站解析账号时没有该 token 直接失败，要求 "the recipient has recently messaged the bot"）；预热后主动推送可用（v2 中继实测成立），无消息历史的限制不变。
```

### 4.5 对 wx-claw-bot SPEC（src/agent + src/ilink、全量过 agent 记忆）的落地要点

1. **src/ilink 客户端必须实现**：P1 完整发送模板（`message_type:2`/`message_state:2`/`client_id` 必带）+ `ret` 业务码校验（对齐 2.4.5 官方）；P5 每条 inbound 更新并按「账号+用户」持久化 `context_token`；P6 游标原子持久化（成功且非空才替换）+ 35s 超时静默续轮 + 采纳服务端 `longpolling_timeout_ms`；P7 全状态机（含配对码、3 次刷新上限、IDC 跳转、`binded_redirect` 已绑定检测）+ `local_token_list`（≤10）；P8 -14 → 停止该账号请求、提示重登录、不无间隔重试。
2. **全量过 agent 记忆**：每条 inbound 消息（含 `context_token`、`from_user_id`、item 类型）进 agent 上下文；agent 回复必须由服务注入该会话**最近**`context_token`——禁止跨账号/跨用户复用 token（Python 文档 `:357-361` 实测「复用第一条的 token 无效」）。
3. **可选增强（不影响 P1-P8）**：`sendtyping` 打字指示（需 `getconfig`）、`notifystart/notifystop` 生命周期通知、出站 `run_id` 关联一轮回复、群消息（若收到 `group_id`）安全拒绝而非误私聊回复（Python 文档 `:490`）。
4. **协议惯性**：基础文字私聊协议自 2.0 到 2.4.6 无破坏性变化（Python 文档 `:488`），CODE-BOT 已验证逻辑可平移。
5. **风险提示（第三方引述，供规格决策）**：《微信ClawBot功能使用条款》未见官方公开页面；第三方文档引述 4.7 条腾讯保留「决定第三方 AI 服务类型、范围、**信息收发规模或频率**… 拦截、阻断」的权力、7.2 条腾讯可变更/中止服务——故**不要把本通道当作唯一的核心链路，预留降级方案**；限流数值官方未公开，需实测。

---

## 5. 出处汇总（每条论断可回溯）

- 官方插件源码（主）：npm tarball `@tencent-weixin/openclaw-weixin@2.4.6` → `dist/src/api/api.js`、`dist/src/api/types.js`、`dist/src/api/session-guard.js`、`dist/src/auth/login-qr.js`、`dist/src/channel.js`、`dist/src/messaging/{send,inbound,process-message,reply-progress-sender}.js`、`dist/src/monitor/monitor.js`、`dist/src/storage/sync-buf.js`（上文均带 `:行号`）。
- 官方 README（主）：包内 `README.zh_CN.md`（`getupdates`/`sendMessage`/消息结构节，行号见 §P6/P1/P5）；GitHub `Tencent/openclaw-weixin@main` 同文件逐字节一致。
- 官方发布事实（主）：`npm view @tencent-weixin/openclaw-weixin versions time --json`；GitHub commits（`release v2.4.6` = `cef0bfc3`）。
- code-bot 实测（主）：`/Users/user/Documents/code/d/code-bot/PITFALLS.md:7-55`、`SPEC.md:189-203`、`prototype/README.md:32-49,66-68`、`service/lib/ilink.mjs:95-193`、`service/lib/accounts.mjs:29-35`。
- 第三方交叉验证（次）：`SiverKing/weixin-ClawBot-API` `weixin-openclaw-api-py-docs.md`（`https://raw.githubusercontent.com/SiverKing/weixin-ClawBot-API/master/weixin-openclaw-api-py-docs.md`，`:57-58,64-74,255-261,314-361,432-497`）；`hao-ji-xing/openclaw-weixin` `weixin-bot-api.md`（仅交叉核对，其基于 v1.0.2，`群聊原生支持`说法不采信，见 §P4）。

---

*复核完成于 issue #5 调研轮次。无 API 密钥/令牌写入本报告。*