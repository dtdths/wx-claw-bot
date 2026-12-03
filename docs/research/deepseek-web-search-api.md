# 调研小结：DeepSeek 对话 API 的「联网搜索」接口形态（wx-claw-bot websearch 数据源依据）

> 核实方式：今日直接抓取官方文档实际页面文本（api-docs.deepseek.com 中/英），并核对 deepseek-ai/deepseek-harness 官方包 `web-search-deepseek` 源码。标注「官方确认」= 官方文档原文可查，「官方代码证实」= 官方仓库代码可查，「推测」= 无官方直接声明。
> 结论速览：**有官方联网搜索，但不在 OpenAI 兼容 Chat Completions 里**——官方通道是 ① Responses API（OpenAI Responses 风格，`tools:[{type:"web_search"}]`）与 ② Anthropic 兼容 Messages API（`web_search_20250305` 服务器工具）。

## 1. DeepSeek 是否有官方联网搜索？调用形态？（官方确认）
- **有**，服务端执行、返回结构化结果，分两种 wire format：
- **(A) Responses API（首选、文档最全）**：`POST https://api.deepseek.com/responses`。`tools` 支持 `{type:"web_search"}` 与 `{type:"web_search_2025_08_26"}`（服务端执行）；`tool_choice: {"type":"web_search"}`（或 2025_08_26）可强制搜索，但 tools 里必须含 web_search 否则 400；`search_context_size`/`user_location` 传入但被忽略；服务端自动续推上限 10 轮；API 无状态（不支持 previous_response_id/conversation，多轮须回传历史）。输出 items 含 `type:"web_search_call"`（其 `action` 描述服务端搜索动作：`search | open_page | find_in_page`）；流式事件含 `response.web_search_call.in_progress/searching/completed`，流以 `response.completed/incomplete/failed` 结束、**无 `data: [DONE]`**。官方确认：`api-docs.deepseek.com/zh-cn/api/create-response` 与 `zh-cn/guides/responses_api`。
- **(B) Anthropic 兼容 Messages API**：`https://api.deepseek.com/anthropic`（+`/v1/messages`）。官方兼容表确认 `x-api-key` 完全支持、消息块 `type:"server_tool_use"` 与 `type:"web_search_tool_result"` 支持（`zh-cn/guides/anthropic_api`）。工具名为 `web_search_20250305`、其请求带 `name:"web_search"` 与 `max_uses` 上限、响应在 `web_search_tool_result` 块内给出 `web_search_result` 条目（`url`/`title`/`page_age`），摘要在 text 块 `citations[]`（`cited_text`，按 url 关联）——此调用形态与解析路径为**官方代码证实**：`github.com/deepseek-ai/deepseek-harness/blob/master/packages/web/web-search-deepseek/README.zh.md` 及其 `src/provider.ts`（响应无该块即判失败，不降级文本抓取）。注意官方兼容表把 text 块 `citations` 标「忽略」，与官方包的实测解析存在出入 → 标注**推测**，需实测确认。
- **Compat 注意事项**：OpenAI 兼容 Chat Completions（`/chat/completions`）中/英文官方文档全文**无任何 `web_search`/`web_search_options` 字段** → 官方不支持（官方确认，以文档缺席为准）；2024-12-10 新闻也曾明示「API 暂不支持搜索」（仅网页端），现已过时。`zh-cn/api/create-chat-completion`、`zh-cn/news/news1210`。

## 2. 请求/响应解析路径（OpenAI 兼容形态 = Responses API，官方确认）
- 请求形态：`POST /responses`，头 `Authorization: Bearer <key>`（OpenAI 风格），body：`model`（deepseek-v4-flash / deepseek-v4-pro / …）、`input`（字符串或 item 列表）、`tools:[{type:"web_search"}]`、可选 `tool_choice:{type:"web_search"}`。
- 响应解析：非流式返回 OpenAI 风格 `response` 对象，`output[]` 中 `web_search_call` item 携带 `action`（search/open_page/find_in_page）；把该 item 原样放回后续请求 `input`，服务端自动恢复搜索结果。逐条来源字段（OpenAI 原版语义为 message 文本内 `annotations`/`citations`）**官方文档未给结构** → 推测按 OpenAI 语义，需实测确认；Anthropic 形态的逐条字段则如上（官方代码证实）。

## 3. 免费聚合检索备选（一句话现状，今日实测）
- DuckDuckGo Instant Answer（`https://api.duckduckgo.com/?q=…&format=json`）与 HTML 端点（`https://html.duckduckgo.com/html/?q=…`）均无需 key、可 fetch 直连（今日实测均 200），但 Instant Answer 只覆盖即时问答型查询、HTML 端点属爬取型且有反爬/限速（403、Anomaly 风控）风险 → 只宜兜底，不宜作主数据源。

## 4. Node 24 内置 fetch 直连 DeepSeek 的注意事项
- 普通（非流式）调用即标准 JSON POST：`Content-Type: application/json`；认证头 OpenAI 兼容端点用 `Authorization: Bearer`，Anthropic 兼容端点官方认 `x-api-key`（官方包为兼容代理两者都发）；内置 fetch 的 `AbortSignal`、`redirect:'error'` 均可用，无需特殊 TLS 配置。
- 流式：`stream:true` 时响应体为 SSE（`text/event-stream`），需经 `response.body.getReader()` 按行解析 `data:` 事件；**Responses API 流无 `data: [DONE]`**，以 `response.completed/incomplete/failed` 收尾（官方指南确认）；Chat Completions 的流式则是 delta 事件 + `data: [DONE]`（官方指南确认）。

## 结论与优先级建议
1. **首选：Responses API `web_search` 工具**——官方文档完整、OpenAI 风格、服务端执行；代价是无状态、需自行回传 `web_search_call` 维持多轮，且逐条来源字段结构待实测确认。
2. **次选：Anthropic 兼容 `web_search_20250305`**——官方 harness 包有现成实现与解析可参照；但一次搜索 = 一个完整 Messages 模型轮次（延迟 + 生成 token 开销，`max_uses` 限搜索次数）。
3. **备选：DuckDuckGo** 仅兜底演示，不作为正式数据源。
4. **明确排除：Chat Completions 的 `web_search`/`web_search_options`**（官方不支持，第三方宣称多为其代理/推测实现）。

## 引用 URL 清单
- 官方 Responses API 参考：`https://api-docs.deepseek.com/zh-cn/api/create-response`（tools/tool_choice/web_search_call/流式）
- 官方 Responses API 指南（兼容性明细、流事件、续推 10 轮、无状态）：`https://api-docs.deepseek.com/zh-cn/guides/responses_api`
- 官方 Anthropic API 指南（web_search_tool_result、x-api-key）：`https://api-docs.deepseek.com/zh-cn/guides/anthropic_api`
- 官方 Chat Completions 参考（无搜索字段）：`https://api-docs.deepseek.com/zh-cn/api/create-chat-completion`（英文镜像 `https://api-docs.deepseek.com/api/create-chat-completion`）
- 官方历史新闻（2024-12：API 暂不支持搜索，已过时）：`https://api-docs.deepseek.com/zh-cn/news/news1210`
- 官方更新日志（2026-08-13：原生支持 Responses API）：`https://api-docs.deepseek.com/zh-cn/updates`
- 官方实现（Anthropic 形态调参与解析，唯一逐字段依据）：`https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/web/web-search-deepseek/README.zh.md`
- 生态佐证（DeepSeek 原生搜索经 Anthropic 兼容 API）：`https://github.com/anomalyco/opencode/issues/32273`
- DuckDuckGo 备选：`https://api.duckduckgo.com/` 与 `https://html.duckduckgo.com/html/`（实测可直连，性质见 §3）