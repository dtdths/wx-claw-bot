/**
 * LLM_PROVIDER seam 测试：注入 fake fetch（沿用 ilink 测试 fakeFetch 模式），
 * 验证 DeepSeek 请求体形态 / 成功解析 / tool_calls 解析 / 非 2xx 错误。不真实调用 API。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLLMProvider, LLMError, LLMTimeoutError } from "../src/llm.ts";
import type { ChatMessage, LlmTool } from "../src/llm.ts";

function fakeFetch(respond: (url: string, init: RequestInit) => Promise<Response>) {
  return (async (url: string | URL, init?: RequestInit) => respond(String(url), init ?? {})) as unknown as typeof fetch;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const TOOLS: LlmTool[] = [
  { type: "function", function: { name: "recall", description: "检索家庭记忆", parameters: { type: "object" } } },
];

test("llm: LLM_PROVIDER 选择实现（deepseek 默认 / local 留位抛未实现）", async () => {
  const fetchImpl = fakeFetch(async () => jsonResponse({ choices: [{ message: { role: "assistant", content: "hi back" } }] }));
  const deepseek = createLLMProvider({ env: {}, apiKey: "sk-t", fetchImpl });
  const r = await deepseek.chat([{ role: "user", content: "hi" }]);
  assert.equal(r.text, "hi back");
  assert.throws(() => createLLMProvider({ env: { LLM_PROVIDER: "local" }, apiKey: "sk-t" }), /未实现/);
  assert.throws(() => createLLMProvider({ env: { LLM_PROVIDER: "ollama" }, apiKey: "sk-t" }), /未知 LLM_PROVIDER/);
});

test("llm deepseek: 请求体形态（model/messages/tools 透传、Bearer key）", async () => {
  let captured: { url: string; init: RequestInit } | undefined;
  const fetchImpl = fakeFetch(async (url, init) => {
    captured = { url, init };
    return jsonResponse({ choices: [{ message: { role: "assistant", content: "ok" } }] });
  });
  const provider = createLLMProvider({ env: {}, apiKey: "sk-secret", model: "deepseek-v4-flash", fetchImpl });
  const msgs: ChatMessage[] = [
    { role: "system", content: "你是家庭助手" },
    { role: "user", content: "帮我 recall 一下" },
  ];
  await provider.chat(msgs, TOOLS);
  assert.equal(captured!.url, "https://api.deepseek.com/chat/completions");
  assert.equal((captured!.init.headers as Record<string, string>)["Authorization"], "Bearer sk-secret");
  const body = JSON.parse(captured!.init.body as string);
  assert.equal(body.model, "deepseek-v4-flash");
  assert.deepEqual(body.messages, [
    { role: "system", content: "你是家庭助手" },
    { role: "user", content: "帮我 recall 一下" },
  ]);
  assert.deepEqual(body.tools, TOOLS, "M6：注册表统一 tools 数组透传");
});

test("llm deepseek: 成功解析 choices[0].message.content", async () => {
  const fetchImpl = fakeFetch(async () =>
    jsonResponse({ choices: [{ message: { role: "assistant", content: "你好，小明" } }] }),
  );
  const provider = createLLMProvider({ env: {}, apiKey: "sk-t", fetchImpl });
  const r = await provider.chat([{ role: "user", content: "你好" }]);
  assert.equal(r.text, "你好，小明");
  assert.equal(r.toolCalls, undefined);
});

test("llm deepseek: tool_calls 解析（arguments JSON 容错：良构→对象，坏 JSON→原样）", async () => {
  const fetchImpl = fakeFetch(async () =>
    jsonResponse({
      choices: [
        {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              { id: "call-1", type: "function", function: { name: "websearch", arguments: '{"query":"天气"}' } },
              { id: "call-2", type: "function", function: { name: "recall", arguments: "not-json{{" } },
            ],
          },
        },
      ],
    }),
  );
  const provider = createLLMProvider({ env: {}, apiKey: "sk-t", fetchImpl });
  const r = await provider.chat([{ role: "user", content: "查天气" }]);
  assert.equal(r.text, "");
  assert.deepEqual(r.toolCalls, [
    { id: "call-1", name: "websearch", input: { query: "天气" } },
    { id: "call-2", name: "recall", input: "not-json{{" },
  ]);
});

test("llm deepseek: assistant(toolCalls)+tool 消息回传形态（agent 二轮循环用）", async () => {
  let captured: { body: unknown } | undefined;
  const fetchImpl = fakeFetch(async (_url, init) => {
    captured = { body: JSON.parse(init.body as string) };
    return jsonResponse({ choices: [{ message: { role: "assistant", content: "最终回答" } }] });
  });
  const provider = createLLMProvider({ env: {}, apiKey: "sk-t", fetchImpl });
  await provider.chat([
    { role: "user", content: "查天气" },
    { role: "assistant", content: "", toolCalls: [{ id: "call-1", name: "websearch", input: { query: "天气" } }] },
    { role: "tool", toolCallId: "call-1", content: JSON.stringify({ results: [] }) },
  ]);
  const body = captured!.body as { messages: unknown[] };
  assert.equal((body.messages[1] as Record<string, unknown>).tool_calls !== undefined, true);
  assert.equal((body.messages[2] as Record<string, unknown>).role, "tool");
  assert.equal((body.messages[2] as Record<string, unknown>).tool_call_id, "call-1");
});

test("llm deepseek: HTTP 非 2xx → 抛 llm-error 类错误", async () => {
  const fetchImpl = fakeFetch(async () => jsonResponse({ error: { message: "invalid key" } }, 401));
  const provider = createLLMProvider({ env: {}, apiKey: "sk-bad", fetchImpl });
  await assert.rejects(() => provider.chat([{ role: "user", content: "hi" }]), (err: unknown) => {
    assert.ok(err instanceof LLMError);
    assert.equal((err as LLMError).code, "llm-error");
    return true;
  });
});

test("llm deepseek: 缺少 API key → llm-error（key 只从 env 读，绝不落库）", async () => {
  const provider = createLLMProvider({ env: {} });
  await assert.rejects(() => provider.chat([{ role: "user", content: "hi" }]), (err: unknown) => {
    assert.ok(err instanceof LLMError);
    assert.match((err as LLMError).message, /API_KEY/);
    return true;
  });
});

test("llm deepseek: 网络超时(AbortError) → llm-timeout（D4 agent 自治）", async () => {
  const fetchImpl = fakeFetch(async () => {
    throw new DOMException("aborted", "AbortError");
  });
  const provider = createLLMProvider({ env: {}, apiKey: "sk-t", fetchImpl });
  await assert.rejects(() => provider.chat([{ role: "user", content: "hi" }]), (err: unknown) => {
    assert.ok(err instanceof LLMTimeoutError);
    assert.equal((err as LLMTimeoutError).code, "llm-timeout");
    return true;
  });
});