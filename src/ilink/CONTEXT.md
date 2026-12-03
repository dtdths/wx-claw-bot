# iLink（iLink 链接层）

多账号的 iLink ClawBot 协议客户端：扫码登录、长轮询收消息、完整模板发送、账号/游标持久化。**只懂不透明 `accountId`，不做多用户识别**（那在 agent 的记忆层）。

## Language

## 账号与凭证

**StoredAccount**:
本地持久化的账号：`nick + botToken + accountId + baseUrl + userId(+contextToken)`；含敏感 `botToken`，文件必须 `0600` 且 gitignore。
_Avoid_: token 出现在日志/记忆/agent 层

**accountId**:
账号的不透明 id（`ilink_bot_id`），跨层唯一身份；agent 只与它打交道。
_Avoid_: botToken、contextToken（敏感，ilink 私有）

**boundUserId**:
账号绑定的微信用户协议 id（`ilink_user_id`）；一个账号的 inbound 只来自绑定者本人（P3）。

**UIAdapter**:
扫码期的终端/界面插口：`renderQr`（渲染二维码）+ `readVerifyCode`（读配对码）；ILink 客户端与界面解耦，CLI 与未来管理页共用。
_Avoid_: 扫码逻辑内直接写 stdin/stdout

## 会话钥匙

**contextToken**:
「账号+用户」维度的会话钥匙（P5）：每收一条 inbound 更新并持久化；主动推送必须带**最近** token，禁止跨账号/跨用户复用。到 agent 层只以 `sessionKey`（不透明小票）呈现。
_Avoid_: 把 token 原文传给 agent

**sessionKey**:
下发给 agent 的不透明小票（即本会话 contextToken 的封装）；agent 原样回传，ilink 用它解析真正的 contextToken。
_Avoid_: agent 解析小票内容（边界破坏）

## 轮询与游标

**cursor**（get_updates_buf）:
长轮询续传水位（P6）；**成功且非空才替换**（防清空/防漏），持久化于游标文件。
_Avoid_: 忽略游标（重复收）或无条件替换（漏收）

**longpolling_timeout_ms**:
服务端建议的下一轮轮询超时（默认 35s）；客户端采纳它用于下一轮。

**pollOnce**:
单账号单轮轮询的原语：返回新游标/新消息/`sessionExpired`/`failed`；35s AbortError 视为正常控制流（静默续轮）。

## 发送语义

**P1 完整模板**:
出站文本必须带 `message_type:2`（BOT）+ `message_state:2`（FINISH）+ `client_id`，缺了会被静默丢弃（"假成功"）。
_Avoid_: 只发 `to_user_id + item_list` 的简版

**受理 ≠ 送达**（P2）:
`sendmessage` 返回 `message_id` 只是受理凭证；仅当 `ret` 为显式非 0 数字才算失败，"送达"需要人工在微信端核实。

## 扫码状态机（P7）

**扫码状态**:
`wait / scaned / need_verifycode / expired / verify_code_blocked / binded_redirect / scaned_but_redirect / confirmed` 八态；`expired`/`verify_code_blocked` 刷新二维码（上限 3 次），`scaned_but_redirect` 切 IDC 域名，`binded_redirect` = 该微信号已绑定过（需换号）。

**qrcode / qrcode_img_content**:
`qrcode` = 短时敏感凭据（仅用于状态轮询，不外发）；`qrcode_img_content` = 二维码 **URL**（可直接发给用户扫码）。invite 场景只下发后者。

## 失效处理（P8）

**stale token（-14）**:
`bot_token` 失效/过期（官方语义，非普通"会话超时"）：停该账号请求、发 `session-expired` 事件、提示重登；**不得无间隔重试**（官方暂停 1h 的设计意图）。
_Avoid_: 自动重新扫码（官方也不做，需人工干预）