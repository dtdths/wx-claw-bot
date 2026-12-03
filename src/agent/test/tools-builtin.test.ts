/**
 * 首批 builtin 工具 seam 测试（M4/M6）：每个工具注入 fake deps 验证 invoke——
 * remind 落表+回调触发、recall 检索返回、websearch 请求/响应解析、invite_member qrUrl 且不含敏感字段。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryLayer } from "../src/memory.ts";
import type { ReminderRecord } from "../src/memory.ts";
import type { ToolDeps } from "../src/tools/deps.ts";
import { createTool as createRemind, fireDueReminders } from "../src/tools/builtin/remind/index.ts";
import type { RemindResult } from "../src/tools/builtin/remind/index.ts";
import { createTool as createRecall } from "../src/tools/builtin/recall/index.ts";
import type { RecallResult } from "../src/tools/builtin/recall/index.ts";
import { createTool as createWebSearch, deepseekResponsesSearch } from "../src/tools/builtin/websearch/index.ts";
import type { WebSearchOutput } from "../src/tools/builtin/websearch/index.ts";
import { createTool as createInvite } from "../src/tools/builtin/invite_member/index.ts";
import type { InviteMemberResult } from "../src/tools/builtin/invite_member/index.ts";

const ASKER = { sourceAccountId: "bot-1", fromUserId: "u-1" };

// ---- remind ----

test("remind 工具: 落 reminders 表 + timer.schedule 收到记录（可见性 R2 缺省 self）", async () => {
  const memory = new MemoryLayer();
  const scheduled: ReminderRecord[] = [];
  const deps: ToolDeps = { memory, timer: { schedule: (r) => scheduled.push(r) } };
  const tool = createRemind(deps);
  const r = (await tool.invoke({ at: "2026-08-27T10:00:00.000Z", text: "吃药" })) as RemindResult;
  assert.equal(r.ok, true);
  assert.equal(memory.listDueReminders("2026-08-28T00:00:00.000Z").length, 1, "提醒落库");
  assert.equal(scheduled.length, 1, "timer.schedule 收到记录");
  assert.deepEqual(scheduled[0]!.visibleTo, JSON.stringify("self"), "R2 fail-safe：缺省 self");
});

test("remind 工具: 非法输入（坏时间 / 空文本 / 坏受众）抛错", async () => {
  const deps: ToolDeps = { memory: new MemoryLayer() };
  const tool = createRemind(deps);
  await assert.rejects(async () => { await tool.invoke({ at: "not-a-date", text: "x" }); }, /无法解析时间/);
  await assert.rejects(async () => { await tool.invoke({ at: "2026-08-27T10:00:00.000Z", text: "  " }); }, /text 不能为空/);
  await assert.rejects(async () => { await tool.invoke({ at: "2026-08-27T10:00:00.000Z", text: "x", visibleTo: 42 }); }, /visibleTo/);
});

test("remind 工具: fireDueReminders 到点触发回调（手动触发）+ 标记后不重复", async () => {
  const memory = new MemoryLayer();
  const fired: ReminderRecord[] = [];
  const deps: ToolDeps = { memory, timer: { fire: (r) => fired.push(r) } };
  await createRemind(deps).invoke({ at: "2026-08-27T10:00:00.000Z", text: "接孩子" });
  // 手动触发到点
  const r1 = await fireDueReminders(deps, "2026-08-27T12:00:00.000Z");
  assert.equal(r1.fired.length, 1);
  assert.equal(fired.length, 1, "到点触发经 deps.timer.fire");
  // 再触发一次 → 已标记 firedAt，不重复播报
  const r2 = await fireDueReminders(deps, "2026-08-27T23:00:00.000Z");
  assert.equal(r2.fired.length, 0);
  assert.equal(fired.length, 1);
});

// ---- recall ----

test("recall 工具: 先精确后语义返回候选（注入真实记忆 + embed）", async () => {
  const memory = new MemoryLayer({ embedDim: 4 });
  memory.appendChat({ sourceAccountId: "bot-1", fromUserId: "u-1", fromNick: "小明", text: "今天中午吃火锅", type: "text", timestamp: "2026-08-26T01:00:00.000Z", sessionKey: "" });
  memory.appendChat({ sourceAccountId: "bot-1", fromUserId: "u-1", fromNick: "小明", text: "github 是什么", type: "text", timestamp: "2026-08-26T02:00:00.000Z", sessionKey: "" });
  const [a] = memory.recallRecent(10).filter((r) => r.text.includes("火锅"));
  const [b] = memory.recallRecent(10).filter((r) => r.text.includes("github"));
  memory.insertEmbedding(a!.id, [0.1, 0.1, 0.1, 0.1]);
  memory.insertEmbedding(b!.id, [0.9, 0.9, 0.9, 0.9]);
  const deps: ToolDeps = { memory, embed: () => [0.2, 0.2, 0.2, 0.2] };
  const tool = createRecall(deps);
  const r = (await tool.invoke({ question: "火锅" })) as RecallResult;
  assert.equal(r.precise.length, 1);
  assert.equal(r.precise[0]!.text, "今天中午吃火锅");
  assert.equal(r.semantic.length, 2, "语义检索返回 top-K 候选");
  assert.equal(r.semantic[0]!.text, "今天中午吃火锅");
  assert.equal(r.note, undefined);
});

test("recall 工具: 无 embed → 仅精确检索 + note（D7 深化票，不炸）", async () => {
  const memory = new MemoryLayer();
  memory.appendChat({ sourceAccountId: "bot-1", fromUserId: "u-1", fromNick: "", text: "买菜清单：鸡蛋牛奶", type: "text", timestamp: "2026-08-26T01:00:00.000Z", sessionKey: "" });
  const tool = createRecall({ memory } as ToolDeps);
  const r = (await tool.invoke({ question: "鸡蛋" })) as RecallResult;
  assert.equal(r.precise.length, 1);
  assert.equal(r.semantic.length, 0);
  assert.match(r.note!, /未接入嵌入模型/);
  await assert.rejects(async () => { await tool.invoke({ question: "" }); }, /question 不能为空/);
});

// ---- websearch ----

test("websearch 工具: invoke 经注入数据源返回结果（M4 可插拔）", async () => {
  const tool = createWebSearch({
    memory: new MemoryLayer(),
    search: async (q) => ({ results: [{ url: `https://e.com/?q=${q}`, title: "结果" }] }),
  } as ToolDeps);
  const r = (await tool.invoke({ query: "天气" })) as WebSearchOutput;
  assert.equal(r.results[0]!.url, "https://e.com/?q=天气");
  await assert.rejects(async () => { await tool.invoke({ query: "" }); }, /query 不能为空/);
  const noSource = createWebSearch({ memory: new MemoryLayer() } as ToolDeps);
  await assert.rejects(async () => { await noSource.invoke({ query: "x" }); }, /未注入数据源/);
});

test("websearch 数据源: deepseekResponsesSearch 请求形状（Responses API tools:[web_search]）+ 推测解析路径", async () => {
  let captured: { url: string; init: RequestInit } | undefined;
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    captured = { url: String(url), init: init ?? {} };
    return new Response(
      JSON.stringify({
        output: [
          { type: "web_search_call", action: "search" },
          {
            type: "message",
            content: [
              { type: "output_text", text: "今日天气晴", annotations: [{ type: "url_citation", url: "https://weather.example/", title: "天气网" }] },
            ],
          },
        ],
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
  const r = await deepseekResponsesSearch("上海天气", { apiKey: "sk-t", fetchImpl });
  assert.equal(captured!.url, "https://api.deepseek.com/responses");
  const body = JSON.parse(captured!.init.body as string);
  assert.deepEqual(body.tools, [{ type: "web_search" }], "研报第一条通道：tools:[{type:'web_search'}]");
  assert.equal(body.input, "上海天气");
  assert.deepEqual(r.results, [{ url: "https://weather.example/", title: "天气网", snippet: "今日天气晴" }]);
});

test("websearch 数据源: 非 2xx 抛错（且 key 缺失报错不落库）", async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({}), { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(() => deepseekResponsesSearch("q", { apiKey: "bad", fetchImpl }), /非 2xx/);
  await assert.rejects(() => deepseekResponsesSearch("q", { apiKey: "" }), /DEEPSEEK_API_KEY/);
});

// ---- invite_member ----

test("invite_member 工具: 返回 qrUrl（URL 文本）且不含 qrcode 敏感字段（研报 §二）", async () => {
  const tool = createInvite({
    memory: new MemoryLayer(),
    getInviteQr: async () => ({ url: "https://liteapp.weixin.qq.com/q/abc123", qrcode: "SENSITIVE-SECRET" }),
  } as ToolDeps);
  const r = (await tool.invoke({})) as InviteMemberResult;
  assert.equal(r.qrUrl, "https://liteapp.weixin.qq.com/q/abc123");
  assert.equal("qrcode" in r, false, "敏感凭据不外发");
  assert.equal(JSON.stringify(r).includes("SENSITIVE-SECRET"), false);
});

test("invite_member 工具: 未接线 getInviteQr → 抛错（D11 无 get_bot_qrcode，需宿主注入）", async () => {
  const tool = createInvite({ memory: new MemoryLayer() } as ToolDeps);
  await assert.rejects(async () => { await tool.invoke({}); }, /未注入 getInviteQr/);
  // 未接线不影响 asker
  void ASKER;
});