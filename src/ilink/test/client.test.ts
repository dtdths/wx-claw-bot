import { test } from "node:test";
import assert from "node:assert/strict";
import type { IlinkEvent } from "@wx-claw-bot/contracts";
import type { FetchLike } from "../src/protocol.ts";
import { IlinkClient } from "../src/client.ts";
import type { StoredAccount } from "../src/storage.ts";

function sequenceFetch(responses: { body: unknown }[]) {
  let i = 0;
  const fetchImpl = (async (url: URL | string) => {
    const r = responses[Math.min(i++, responses.length - 1)]!;
    const u = String(url);
    if (u.includes("sendmessage")) return new Response(JSON.stringify({ ret: 0, message_id: "m1" }), { status: 200 });
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: 200 });
  }) as unknown as FetchLike;
  return { fetchImpl };
}

const ACCOUNT: StoredAccount = {
  nick: "小明",
  botToken: "tok-1",
  accountId: "bot-1",
  baseUrl: "https://ilinkai.weixin.qq.com",
  userId: "u-1",
  savedAt: "2026-08-26T00:00:00.000Z",
};

/** 测试持久化 no-op（防止把 fake 账号写入真实默认路径——曾污染 src/ilink/.ilink-accounts.json） */
const NOOP_STORAGE = { saveAccounts: () => {}, saveCursors: () => {} };

test("client: accounts() 返回 AccountView", () => {
  const client = new IlinkClient({ accounts: [ACCOUNT], cursors: {}, storage: NOOP_STORAGE });
  return client.accounts().then((views) => {
    assert.equal(views.length, 1);
    assert.equal(views[0]!.accountId, "bot-1");
    assert.equal(views[0]!.nick, "小明");
    assert.equal(views[0]!.boundUser, "u-1");
    assert.equal(views[0]!.online, false);
  });
});

test("client: send 委托 sendTextMessage（剔除发起者语义在 agent 层做）", async () => {
  const { fetchImpl } = sequenceFetch([{ body: { ret: 0 } }]);
  const client = new IlinkClient({ accounts: [ACCOUNT], cursors: {}, storage: NOOP_STORAGE }, fetchImpl);
  const r = await client.send("bot-1", "u-2", "hi", "ct-1");
  assert.deepEqual(r, { ok: true });
});

test("client: on('message') 收到 inbound 事件（含 sessionKey=contextToken）", async () => {
  const { fetchImpl } = sequenceFetch([
    {
      body: {
        ret: 0,
        get_updates_buf: "cursor-1",
        msgs: [
          { message_type: 1, from_user_id: "u-1", context_token: "ct-9", item_list: [{ type: 1, text_item: { text: "hello" } }] },
        ],
      },
    },
  ]);
  const client = new IlinkClient({ accounts: [ACCOUNT], cursors: {}, storage: NOOP_STORAGE }, fetchImpl);
  const events: IlinkEvent[] = [];
  client.on("message", (e) => events.push(e));
  await client.pollOnceAll();
  assert.equal(events.length, 1);
  const ev = events[0]!;
  assert.equal(ev.kind, "message");
  if (ev.kind === "message") {
    assert.equal(ev.event.text, "hello");
    assert.equal(ev.event.sourceAccountId, "bot-1");
    assert.equal(ev.event.fromUserId, "u-1");
    assert.equal(ev.event.sessionKey, "ct-9", "sessionKey = contextToken（D3 不透明小票）");
  }
});

test("client: -14 触发 session-expired 事件（P8 停手提示重登）", async () => {
  const { fetchImpl } = sequenceFetch([{ body: { ret: 0, errcode: -14, msgs: [] } }]);
  const client = new IlinkClient({ accounts: [ACCOUNT], cursors: {}, storage: NOOP_STORAGE }, fetchImpl);
  const events: IlinkEvent[] = [];
  client.on("session-expired", (e) => events.push(e));
  await client.pollOnceAll();
  assert.equal(events.length, 1);
  assert.equal(events[0]!.kind, "session-expired");
  if (events[0]!.kind === "session-expired") {
    assert.equal(events[0]!.accountId, "bot-1");
  }
});

test("client: -14 后该账号停止轮询（P8：不无间隔重试）", async () => {
  let calls = 0;
  const fetchImpl = (async (url: URL | string) => {
    calls++;
    if (String(url).includes("sendmessage")) return new Response(JSON.stringify({ ret: 0 }), { status: 200 });
    return new Response(JSON.stringify({ ret: 0, errcode: -14, msgs: [] }), { status: 200 });
  }) as unknown as FetchLike;
  const client = new IlinkClient({ accounts: [ACCOUNT], cursors: {}, storage: NOOP_STORAGE }, fetchImpl);
  await client.pollOnceAll();
  await client.pollOnceAll();
  assert.equal(calls, 1, "-14 后不得再轮询该账号（P8 停手）");
});

test("client: -14 停手后 send 返回 session-expired，不再发请求（D4 错误码最小集）", async () => {
  let sendCalls = 0;
  const fetchImpl = (async (url: URL | string) => {
    if (String(url).includes("sendmessage")) {
      sendCalls++;
      return new Response(JSON.stringify({ ret: 0, message_id: "m1" }), { status: 200 });
    }
    return new Response(JSON.stringify({ ret: 0, errcode: -14, msgs: [] }), { status: 200 });
  }) as unknown as FetchLike;
  const client = new IlinkClient({ accounts: [ACCOUNT], cursors: {}, storage: NOOP_STORAGE }, fetchImpl);
  await client.pollOnceAll(); // -14 → stopped
  const r = await client.send("bot-1", "u-2", "hi", "ct-1");
  assert.deepEqual(r, { ok: false, error: "session-expired" });
  assert.equal(sendCalls, 0, "停手后不应再发请求");
});

test("client: 轮询失败静默（不抛、不发 session-expired）", async () => {
  const fetchImpl = (async () => {
    throw new Error("network down");
  }) as unknown as FetchLike;
  const client = new IlinkClient({ accounts: [ACCOUNT], cursors: {}, storage: NOOP_STORAGE }, fetchImpl);
  const events: IlinkEvent[] = [];
  client.on("message", (e) => events.push(e));
  client.on("session-expired", (e) => events.push(e));
  await client.pollOnceAll();
  assert.equal(events.length, 0);
});

test("client: 采纳服务端 longpolling_timeout_ms 并用于下一轮", async () => {
  const responses = [
    { body: { ret: 0, get_updates_buf: "c1", longpolling_timeout_ms: 50_000, msgs: [] } },
    { body: { ret: 0, get_updates_buf: "c2", msgs: [] } },
  ];
  let i = 0;
  const fetchImpl = (async (url: URL | string, init?: RequestInit) => {
    void url; void init;
    const r = responses[Math.min(i++, responses.length - 1)]!;
    return new Response(JSON.stringify(r.body), { status: 200 });
  }) as unknown as FetchLike;
  const client = new IlinkClient({ accounts: [ACCOUNT], cursors: {}, storage: NOOP_STORAGE }, fetchImpl);
  await client.pollOnceAll();
  assert.equal(client.getNextTimeoutMs("bot-1"), 50_000, "第一轮采纳服务端超时");
  await client.pollOnceAll();
  // 第二轮应沿用 50s（服务端没再给 → 保持）
  assert.equal(client.getNextTimeoutMs("bot-1"), 50_000);
});
test("client(诊断): send 失败时返回服务端 errmsg/ret 细节（可诊断 send-failed 根因）", async () => {
  const fetchImpl = (async (url: URL | string) => {
    void url;
    return new Response(JSON.stringify({ ret: 400, errmsg: "no context token for recipient" }), { status: 200 });
  }) as unknown as FetchLike;
  const client = new IlinkClient({ accounts: [ACCOUNT], cursors: {}, storage: NOOP_STORAGE }, fetchImpl);
  const r = await client.send("bot-1", "u-2", "hi", "ct-1");
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.error, "send-failed");
    assert.match(r.detail ?? "", /no context token/, "detail 应携带服务端 errmsg（诊断 send-failed 根因）");
  }
});
