import { test } from "node:test";
import assert from "node:assert/strict";
import type { FetchLike } from "../src/protocol.ts";
import { sendTextMessage } from "../src/send.ts";

function fakeFetch(respond: (url: string, init: RequestInit) => { status: number; body: string }): {
  fetchImpl: FetchLike;
  calls: { url: string; init: RequestInit; body: unknown }[];
} {
  const calls: { url: string; init: RequestInit; body: unknown }[] = [];
  const fetchImpl = (async (url: URL | string, init?: RequestInit) => {
    const u = String(url);
    const parsed = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: u, init: init ?? {}, body: parsed });
    const r = respond(u, init ?? {});
    return new Response(r.body, { status: r.status });
  }) as unknown as FetchLike;
  return { fetchImpl, calls };
}

const ACCOUNT = {
  nick: "小明",
  botToken: "tok-1",
  accountId: "bot-1",
  baseUrl: "https://ilinkai.weixin.qq.com",
  userId: "u-1",
};

test("sendTextMessage: P1 完整模板字段齐备", async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: JSON.stringify({ ret: 0, message_id: "m1" }) }));
  const r = await sendTextMessage(
    { baseUrl: ACCOUNT.baseUrl, token: ACCOUNT.botToken, toUserId: "u-2", contextToken: "ct-1", text: "hi" },
    fetchImpl,
  );
  assert.equal(r.ok, true);
  const body = calls[0]!.body as Record<string, any>;
  const msg = body.msg as Record<string, any>;
  assert.equal(msg.from_user_id, "");
  assert.equal(msg.to_user_id, "u-2");
  assert.equal(msg.message_type, 2, "BOT");
  assert.equal(msg.message_state, 2, "FINISH");
  assert.equal(msg.context_token, "ct-1");
  assert.ok(msg.client_id, "client_id 必带（P1）");
  assert.deepEqual(msg.item_list, [{ type: 1, text_item: { text: "hi" } }]);
});

test("sendTextMessage: 未带 contextToken 时字段缺省但模板完整", async () => {
  const { fetchImpl, calls } = fakeFetch(() => ({ status: 200, body: JSON.stringify({ ret: 0 }) }));
  const r = await sendTextMessage(
    { baseUrl: ACCOUNT.baseUrl, token: ACCOUNT.botToken, toUserId: "u-2", text: "hi" },
    fetchImpl,
  );
  assert.equal(r.ok, true);
  const body = calls[0]!.body as Record<string, any>;
  assert.equal(body.msg.context_token, undefined);
});

test("sendTextMessage: P2 ret 非 0 视为失败", async () => {
  const { fetchImpl } = fakeFetch(() => ({ status: 200, body: JSON.stringify({ ret: 500, errmsg: "boom" }) }));
  const r = await sendTextMessage(
    { baseUrl: ACCOUNT.baseUrl, token: ACCOUNT.botToken, toUserId: "u-2", contextToken: "ct-1", text: "hi" },
    fetchImpl,
  );
  assert.equal(r.ok, false);
});

test("sendTextMessage: 非 JSON 响应按受理处理（不可判失败）", async () => {
  const { fetchImpl } = fakeFetch(() => ({ status: 200, body: "html garbage" }));
  const r = await sendTextMessage(
    { baseUrl: ACCOUNT.baseUrl, token: ACCOUNT.botToken, toUserId: "u-2", text: "hi" },
    fetchImpl,
  );
  assert.equal(r.ok, true);
});