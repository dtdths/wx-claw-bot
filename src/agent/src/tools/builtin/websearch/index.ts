/**
 * websearch：联网搜索外壳（M4）。`{query}` → 数据源可插拔（deps.search 注入）。
 * 生产数据源 deepseekResponsesSearch：DeepSeek Responses API `tools:[{type:"web_search"}]`
 * （研报：官方联网搜索不在 Chat Completions，首条通道即 Responses API；Anthropic 兼容形态为次选）。
 * ⚠️ 解析路径标注「推测/需实测」：逐条来源字段（url/title）官方文档未给结构，按 OpenAI Responses 语义解析。
 */
import type { ToolContract } from "@wx-claw-bot/contracts";
import type { ToolDeps, WebSearchResult } from "../../deps.ts";

export interface WebSearchInput {
  query: string;
}

export interface WebSearchOutput {
  results: WebSearchResult[];
}

export function createTool(deps: ToolDeps): ToolContract {
  return {
    name: "websearch",
    describe: "联网搜索（数据源可插拔；首版 DeepSeek Responses API web_search 工具）",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "搜索关键词" } },
      required: ["query"],
    },
    invoke: (input) => invokeWebSearch(deps, input as WebSearchInput),
  };
}

export async function invokeWebSearch(deps: ToolDeps, input: WebSearchInput): Promise<WebSearchOutput> {
  const query = String(input.query ?? "").trim();
  if (!query) throw new Error("websearch: query 不能为空");
  if (!deps.search) throw new Error("websearch: 未注入数据源（deps.search，M4 插口；生产接线 deepseekResponsesSearch）");
  return deps.search(query);
}

/** 生产数据源请求形态（Responses API） */
export type FetchLikeWebSearch = typeof fetch;

export interface DeepSeekResponsesOptions {
  apiKey?: string;
  model?: string;
  fetchImpl?: FetchLikeWebSearch;
}

export const DEEPSEEK_RESPONSES_URL = "https://api.deepseek.com/responses";
/** 研报模型名 deepseek-v4-flash（官方更新日志）；经 env DEEPSEEK_MODEL 可覆盖 */
export const DEFAULT_RESPONSES_MODEL = "deepseek-v4-flash";

/** 生产数据源（M4）：Responses API web_search 工具，服务端执行搜索 */
export async function deepseekResponsesSearch(query: string, opts: DeepSeekResponsesOptions = {}): Promise<WebSearchOutput> {
  const apiKey = opts.apiKey ?? process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error("websearch: DEEPSEEK_API_KEY 未配置（key 只从 env 读）");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const res = await fetchImpl(DEEPSEEK_RESPONSES_URL, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: opts.model ?? process.env.DEEPSEEK_MODEL ?? DEFAULT_RESPONSES_MODEL,
      input: query,
      tools: [{ type: "web_search" }],
    }),
  });
  if (!res.ok) throw new Error(`DeepSeek Responses API 非 2xx：HTTP ${res.status}`);
  const data = (await res.json()) as { output?: unknown[] };
  return { results: parseResponsesOutput(data.output ?? []) };
}

/**
 * ⚠️ 推测解析（需实测，见 docs/research/deepseek-web-search-api.md）：
 * 逐条来源官方文档未给结构；按 OpenAI Responses 语义——
 * output[].type==='message' 的 content part.annotations[]（url_citation: {url,title}），
 * part.text 截断作 snippet。web_search_call item 本身只描述搜索动作，不给来源。
 */
export function parseResponsesOutput(output: unknown[]): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  for (const item of output) {
    if (!isRecord(item) || item.type !== "message") continue;
    const content = Array.isArray(item.content) ? item.content : [];
    for (const part of content) {
      if (!isRecord(part)) continue;
      const annotations = Array.isArray(part.annotations) ? part.annotations : [];
      const snippet = typeof part.text === "string" ? part.text.slice(0, 200) : undefined;
      for (const ann of annotations) {
        if (isRecord(ann) && ann.type === "url_citation") {
          const url = typeof ann.url === "string" ? ann.url : "";
          if (!url) continue;
          const entry: WebSearchResult = { url, title: typeof ann.title === "string" ? ann.title : url };
          if (snippet !== undefined) entry.snippet = snippet;
          results.push(entry);
        }
      }
    }
  }
  return results;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}