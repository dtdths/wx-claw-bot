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

## M6 工具接入（接线方式与能力面取舍，补充确认）

- **内部接线**：进程内函数调用 + provider function calling（DeepSeek `tools` 参数）；`remind` 的触发走定时事件、不经 LLM；MCP 不作为内部接线（单体进程内无需协议层）。
- **三来源统一注册表**（对 LLM 只暴露一个 tools 数组）：
  - `builtin/`：第一方工具（首批 4 个 + 未来自研）；
  - `skills/`：`skills/<name>/SKILL.md + 入口代码(.mjs/.ts)`，启动扫描注册——「加能力=丢个目录，重启生效」；
  - `mcp/`：配置文件列 server（名 → 启动命令/地址）→ 启动连接 → `tools/list` → 逐工具映射进注册表——「引第三方能力=加一条配置」。
  - MCP 形态：**stdio（本地子进程）首版必做**；streamable HTTP（远程 server）留位、二版按需；我们是 MCP **客户端**，不违背 #2 D9「不架 HTTP 服务器」。
- **builtin 按「待拆独立单元」组织**（日后拆成其他 agent 通用能力只需打包、不重构）：
  1. 每工具独立目录 `src/agent/tools/builtin/<name>/`（`manifest.ts` 声明 + `index.ts` 实现）；
  2. **依赖注入**：工具不碰 agent 全局/内部状态；所需能力（记忆库/定时器/ilink/fetch）经 `deps` 注入；
  3. **契约即外契约**：`{name, describe, inputSchema, invoke}` 与 MCP tool schema 同构 → 拆成 MCP server 仅需 ~20 行 adapter（`tools/list`/`tools/call`）；亦可打包为 skill 目录或 npm 包。
- **权限双层**：来源信任（builtin 全信 / skills 项目内默认信 / MCP 默认谨慎、可配置）+ 成员权限（M4 原有）。
- **能力面取舍**：**不做**外部 webhook 入站、**不做**沙箱代码执行；workflows / subagents **留位不首版**；TTS 后议；连接器/知识库等以 skill 形态进入。
- **动态性**：启动时加载，首版无热加载。
- **深化**：agent 具体能力（工具契约细化、遗忘策略落地、技能/MCP 生态）后续**单开 wayfinder 票深化**。

