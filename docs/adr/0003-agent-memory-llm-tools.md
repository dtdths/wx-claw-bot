# #4 决策记录 — Agent 本体：共享记忆、LLM 接入与工具最小集

> 来源：wayfinder 地图 #1 的 grilling（HITL）。状态：已定案，可进入实现。
> 继承：#2 D7（SQLite+sqlite-vec 存储）、#2 D9（LLM_PROVIDER 内部适配器）、#3 R2/R5（visibleTo 契约、首绑引导）。

## M1 共享记忆模型（Q1）

- **全家一份长期记忆 + 成员标签**（`family_memory` 每条带 member 标签；`member_profiles` 独立画像）。
- 读取可按标签过滤（「只查小明的」），检索范围是全家。

## M2 遗忘/压缩（Q2）

- 摘要归档：`chat_log` 设软上限（默认约 2000 条，可配置）；
- 超限部分压缩为周/月摘要进 `family_memory`（谁、聊了什么、保留关键事实）；
- 向量索引（sqlite-vec）随归档同步更新（归档段落重嵌入/移除）；
- 摘由 LLM 批量生成、低频，不阻塞在线消息流。

## M3 LLM 接入（Q3）

- `LLM_PROVIDER` 内部可插拔适配器（继承 #2 D9）；默认云端 API（如 DeepSeek，**内容出境已由用户接受**）；本地留位（Ollama 等）。
- 回话/思考用对话模型（与 #2 D7 的嵌入模型是两回事）。

## M4 工具集（首批 4 个，注册表化、独立可插拔）

- 工具契约：`{name, describe, invoke(input) → output, permission}`；注册表注册/注销，不动 agent 主干。
- `remind`：`{at, text, visibleTo}` → 到点广播（范围按 visibleTo）。
- `recall`：`{question, target?}` → `chat_log`/`family_memory` 精确（SQL/FTS）+ 语义（向量）检索 → LLM 提炼回答。
- `websearch`：`{query}` → **自建外壳**（fetch/解析正文/LLM 提炼引用）+ **数据源可插拔**（首版：LLM 提供方内置搜索（DeepSeek Responses API，实现票核对）或免费聚合；未来：自家语料/自托管 SeARXNG）。不做全网索引自建（索引层借用现成，避免天坑）。
- `invite_member`：`{}` → ilink `get_bot_qrcode` 生成**新成员绑定二维码**（P7 扫码流程）→ **私发 asker**（`visibleTo:['self']`）二维码内容文本（v1 无图片互传，asker 自行生成转发；图片增量落地后可直发二维码图）→ 新人扫码绑定后**广播系统通知**「新成员已加入」（衔接 #3 R5 首绑引导）。
- 权限：默认家庭成员均可调用；敏感工具（如 `invite_member`）可配置收窄。

## M5 术语修正（与 P4 对齐）

「加入群聊」= **邀请新微信绑定为家庭账号**（生成绑定二维码），不是微信群二维码——协议不支持群聊（#5 复核 P4 仍成立）。

