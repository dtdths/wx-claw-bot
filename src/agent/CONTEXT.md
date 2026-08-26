# Agent（Agent 本体）

家庭共享记忆与回话中枢：全量吸收每条家庭消息进 SQLite 记忆，用轻规则判定受众，按需过 LLM 回答，经三来源工具注册表扩展能力。多用户识别在这里（ilink 只传 `(sourceAccountId, fromUserId)`）。

## Language

## 记忆

**chat_log**:
全量消息流水（R6 幂等：组合键 `(sourceAccountId, fromUserId, timestamp)` 唯一约束兜底）；不落 `sessionKey`（D5 敏感隔离）。
_Avoid_: 只存「值得记的」消息（要全量）、把 sessionKey/token 写进库

**family_memory**:
长期家庭记忆（M1）：每条约 member 标签、可归档摘要（M2 占位，深化票 #7）；检索范围是全家。

**member_profiles**:
成员画像（R5）：`nick ↔ sourceAccountId ↔ fromUserId`，主键二元组；群昵称只存在于本表，协议层 id 才是契约身份（R2）。
_Avoid_: 用昵称做跨层身份

**嵌入向量（vec0）**:
消息的可选语义索引（D7）；模型未接入时向量可空，消息照常存储（承诺②）。

## 回话与受众

**轻规则受众判定（determineAudience）**:
R6 第 5 步，不烧 token：私密前缀 → 只回提问人；「私发给X」→ 提问人+被点名；疑问语气 → 全家可见回答（公→公）；默认 → 转发给除发言者外的已绑定成员、不回话。
_Avoid_: 每条消息都过 LLM（D6 全量进记忆 + 按需回话）

**私密前缀**:
可配置表（默认 `问Agent / 悄悄Agent / @Agent`）：命中 → 不广播、只进 agent、私回（R2 仅自己）。

**fail-safe 缺省**:
受众未明（点名无人解析等）→ 只回提问人，绝不落「全家转发」（R2 缺省 = 仅发起者）。

## 成员生命周期（R5）

**首绑引导**:
首条 inbound = 绑定信号 → 回引导语（文案走配置）；未绑定成员首条不转发、不过 LLM。

**「我是X / 改昵称：X」**:
解析 → 画像落库 → 变更**强制 system-notice 广播**（R3 谁受影响谁看见）。

## 工具

**注册表（三来源）**:
builtin / skills / MCP 三来源统一注册（M6）；对 LLM 只暴露一个 `tools` 数组（MCP tool schema 同构）。
_Avoid_: 每种来源各给 LLM 一套格式

**权限双层**:
来源信任（mcp 默认谨慎——未 trust 不注册；注册来源在调用期复核）+ 成员权限（`all` / `family` / 白名单，缺省 all）。
_Avoid_: 只信任来源不查成员（反之亦然）

**builtin 工具**:
首批四个（M4）：`remind` / `recall` / `websearch` / `invite_member`；每工具独立目录、deps 注入（M6 纪律②）、`createTool(deps)` 单形态工厂。
_Avoid_: 工具直接 import agent 全局状态

**invite_member**:
生成新成员绑定二维码（M5：不是微信群二维码）；只外发 `qrcode_img_content`（URL 文本），`qrcode` 敏感凭据不外发不落库；结果强制私发 asker（`visibleTo:['self']`）。

## 会话与失效

**最近 sessionKey**:
按「账号+用户」在内存记最近小票（P5）；不落库、跨重启由 ilink 持久化的最近 context_token 兜底。

**session-expired 事件**:
ilink 已停该账号请求（P8），agent 记日志提示重登即可，不自行重试。