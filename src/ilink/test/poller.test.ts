import { test } from "node:test";
import assert from "node:assert/strict";
import type { FetchLike } from "../src/protocol.ts";
import { pollOnce } from "../src/poller.ts";

/** 可编排响应的 fake fetch：按序号返回预设响应 */
function sequenceFetch(responses: { body: unknown }[]) {
  let i = 0;
  const calls: { url: string; init: RequestInit; body: unknown }[] = [];
  const fetchImpl = (async (url: URL | string, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: String(url), init: init ?? {}, body: parsed });
    const r = responses[Math.min(i++, responses.length - 1)]!;
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: 200 });
  }) as unknown as FetchLike;
  return { fetchImpl, calls };
}

test("pollOnce: 正常轮询，游标成功且非空才替换", async () => {
  const { fetchImpl, calls } = sequenceFetch([
    { body: { ret: 0, get_updates_buf: "cursor-1", msgs: [] } },
  ]);
  const { cursor, messages } = await pollOnce({
    baseUrl: "https://ilinkai.weixin.qq.com",
    token: "tok-1",
    cursor: "",
    timeoutMs: 45_000,
    accountId: "bot-1",
    boundUserId: "u-1",
    fetchImpl,
  });
  assert.equal(cursor, "cursor-1");
  assert.equal(messages.length, 0);
  const body = calls[0]!.body as Record<string, any>;
  assert.equal(body.get_updates_buf, "");
  assert.equal(body.base_info.channel_version, "2.4.6");
});

test("pollOnce: 游标为空/缺失不替换（防清空）", async () => {
  const { fetchImpl } = sequenceFetch([{ body: { ret: 0, get_updates_buf: "", msgs: [] } }]);
  const r = await pollOnce({
    baseUrl: "b",
    token: "t",
    cursor: "old-cursor",
    timeoutMs: 45_000,
    accountId: "a",
    boundUserId: "u",
    fetchImpl,
  });
  assert.equal(r.cursor, "old-cursor");
});

test("pollOnce: 采纳服务端 longpolling_timeout_ms", async () => {
  const { fetchImpl } = sequenceFetch([
    { body: { ret: 0, get_updates_buf: "c2", longpolling_timeout_ms: 50_000, msgs: [] } },
  ]);
  const r = await pollOnce({
    baseUrl: "b",
    token: "t",
    cursor: "",
    timeoutMs: 45_000,
    accountId: "a",
    boundUserId: "u",
    fetchImpl,
  });
  assert.equal(r.nextTimeoutMs, 50_000);
  // 服务端没给时保持原超时
});

test("pollOnce: 只转发绑定者本人的文本消息", async () => {
  const { fetchImpl } = sequenceFetch([
    {
      body: {
        ret: 0,
        get_updates_buf: "c3",
        msgs: [
          // 非绑定者 → 忽略
          { message_type: 1, from_user_id: "other", item_list: [{ type: 1, text_item: { text: "x" } }] },
          // 非文本 → 忽略
          { message_type: 1, from_user_id: "u-1", item_list: [{ type: 3, media_item: { media_id: "m" } }] },
          // 有效
          { message_type: 1, from_user_id: "u-1", context_token: "ct-9", item_list: [{ type: 1, text_item: { text: "hello" } }] },
        ],
      },
    },
  ]);
  const r = await pollOnce({
    baseUrl: "b",
    token: "t",
    cursor: "",
    timeoutMs: 45_000,
    accountId: "bot-1",
    boundUserId: "u-1",
    fetchImpl,
  });
  assert.equal(r.messages.length, 1);
  assert.equal(r.messages[0]!.text, "hello");
  assert.equal(r.messages[0]!.contextToken, "ct-9");
});

test("pollOnce: -14 返回 sessionExpired 标记（P8 停手）", async () => {
  const { fetchImpl } = sequenceFetch([{ body: { ret: 0, errcode: -14, msgs: [] } }]);
  const r = await pollOnce({
    baseUrl: "b",
    token: "t",
    cursor: "",
    timeoutMs: 45_000,
    accountId: "bot-1",
    boundUserId: "u-1",
    fetchImpl,
  });
  assert.equal(r.sessionExpired, true);
});

test("pollOnce: HTTP 非 2xx/网络异常计为一次失败", async () => {
  const fetchImpl = (async () => {
    throw new Error("network down");
  }) as unknown as FetchLike;
  const r = await pollOnce({
    baseUrl: "b",
    token: "t",
    cursor: "",
    timeoutMs: 45_000,
    accountId: "a",
    boundUserId: "u",
    fetchImpl,
  });
  assert.equal(r.failed, true);
  assert.equal(r.cursor, "", "失败不替换游标");
});