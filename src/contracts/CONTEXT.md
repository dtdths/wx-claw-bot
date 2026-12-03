# Contracts（共享类型契约）

跨层共享的领域类型与纯函数助手：Agent 与 iLink 之间的消息对象、成员身份、可见性与幂等语义的唯一事实源。其余两层只消费这里的词汇，不重复定义。

## Language

## 消息

**MessageEvent**:
一条 inbound 消息在 agent 可见的规范形态：`sourceAccountId`（哪个 bot 账号收的）+ `fromNick`（记忆层昵称）+ `fromUserId`（协议原始 ID）+ `text` + `type` + `timestamp` + `sessionKey`（不透明小票）。
_Avoid_: 原始报文（ilink 私有）、群聊消息（不支持）

**sessionKey**:
对 agent 不透明的小票，代表「本会话的 iLink 上下文钥匙」；它实际对应 ilink 层的 `context_token`，但 agent 永远不解析它。
_Avoid_: context_token（ilink 私有）

## 身份与可见性

**MemberId**:
成员身份键 `(sourceAccountId, fromUserId)` 二元组；`fromUserId` 是协议内部不透明 ID，仅作键、不做语义假设。
_Avoid_: 昵称（会在改名后失效）、userId（单独字段，缺账号维度）

**Audience**:
消息的可见集合，**含发起者本人**：`'self'`（缺省 = 仅发起者）或 `MemberId[]`（显式 id 列表）。
_Avoid_: 群昵称列表、接收者（漏了发起者本人）

**expandAudience**:
把缺省 `'self'` 展开为发起者的 `MemberId[]`——agent 判定受众后的第一动作。
_Avoid_: 直接透传 `'self'` 给 ilink

**withoutSender**:
发送前剔除发起者本人（防止自收/自转）；ilink 按 `MemberId` 判等执行。

## 幂等

**dedupeKey**:
幂等组合键 `(sourceAccountId, fromUserId, timestamp)`——「同一条消息只处理一次」的判定基准（R6）。
_Avoid_: message_id（协议无服务端消息 ID）、单靠时间戳（跨账号会撞）

## 层间接口

**Ilink**:
agent 可见的 iLink 门面：`accounts/login/logout/send/on`；agent 只通过该接口与 iLink 通信，不触碰协议实现。
_Avoid_: bot_token、直接调协议端点

**AccountView**:
agent 可见的账号视图：`accountId + nick + online + boundUser`；`boundUser` 空 = 尚未预热。
_Avoid_: 账号文件内部结构（含 bot_token）

**SendResult**:
`send()` 的最小结果：`{ok:true}` 或 `{ok:false, error}`；错误只取自最小错误码集。
_Avoid_: 协议原始响应（message_id 不代表送达）

**IlinkErrorCode**:
ilink 错误码最小集：`session-expired | not-logged-in | send-failed | rate-limited`。

## 工具

**ToolContract**:
统一工具契约 `{name, describe, inputSchema, invoke, permission}`，与 MCP tool schema 同构；builtin/skills/MCP 三来源都以它注册。
_Avoid_: 各来源各自的消息格式（三来源在注册表归一）