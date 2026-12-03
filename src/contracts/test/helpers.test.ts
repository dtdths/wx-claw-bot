import { test } from "node:test";
import assert from "node:assert/strict";
import { expandAudience, withoutSender, dedupeKey, isMessageEvent } from "../src/helpers.ts";

test("expandAudience: 'self' 缺省展开为发起者本人", () => {
  const self = { sourceAccountId: "acct-1", fromUserId: "u-1" };
  assert.deepEqual(expandAudience("self", self), [self]);
});

test("expandAudience: MemberId[] 原样返回", () => {
  const members = [
    { sourceAccountId: "acct-1", fromUserId: "u-1" },
    { sourceAccountId: "acct-2", fromUserId: "u-2" },
  ];
  assert.deepEqual(expandAudience(members, { sourceAccountId: "x", fromUserId: "x" }), members);
});

test("withoutSender: 剔除发起者本人（防自收/自转）", () => {
  const sender = { sourceAccountId: "acct-1", fromUserId: "u-1" };
  const audience = [
    sender,
    { sourceAccountId: "acct-2", fromUserId: "u-2" },
    { sourceAccountId: "acct-3", fromUserId: "u-3" },
  ];
  assert.deepEqual(withoutSender(audience, sender), [
    { sourceAccountId: "acct-2", fromUserId: "u-2" },
    { sourceAccountId: "acct-3", fromUserId: "u-3" },
  ]);
});

test("withoutSender: 同账号不同用户不误删", () => {
  const members = [
    { sourceAccountId: "acct-1", fromUserId: "u-1" },
    { sourceAccountId: "acct-1", fromUserId: "u-2" },
  ];
  const sender = { sourceAccountId: "acct-1", fromUserId: "u-2" };
  assert.deepEqual(withoutSender(members, sender), [
    { sourceAccountId: "acct-1", fromUserId: "u-1" },
  ]);
});

test("dedupeKey: (sourceAccountId, fromUserId, timestamp) 组合键", () => {
  const a = { sourceAccountId: "acct-1", fromUserId: "u-1", timestamp: "2026-08-26T10:00:00.000Z" };
  const b = { sourceAccountId: "acct-2", fromUserId: "u-1", timestamp: "2026-08-26T10:00:00.000Z" };
  const c = { sourceAccountId: "acct-1", fromUserId: "u-2", timestamp: "2026-08-26T10:00:00.000Z" };
  const d = { sourceAccountId: "acct-1", fromUserId: "u-1", timestamp: "2026-08-26T10:00:01.000Z" };
  assert.equal(dedupeKey(a), dedupeKey({ ...a }));
  assert.notEqual(dedupeKey(a), dedupeKey(b), "不同账号 → 不同键");
  assert.notEqual(dedupeKey(a), dedupeKey(c), "不同用户 → 不同键");
  assert.notEqual(dedupeKey(a), dedupeKey(d), "不同时间戳 → 不同键");
});

test("isMessageEvent: D3 完整字段判真", () => {
  const event = {
    sourceAccountId: "acct-1",
    fromNick: "小明",
    fromUserId: "u-1",
    text: "hello",
    type: "text",
    timestamp: "2026-08-26T10:00:00.000Z",
    sessionKey: "sess-1",
  };
  assert.equal(isMessageEvent(event), true);
});

test("isMessageEvent: 缺字段/类型错判假", () => {
  assert.equal(isMessageEvent(null), false);
  assert.equal(isMessageEvent({}), false);
  assert.equal(
    isMessageEvent({
      sourceAccountId: "acct-1",
      fromNick: 123,
      fromUserId: "u-1",
      text: "hello",
      type: "text",
      timestamp: "2026-08-26T10:00:00.000Z",
      sessionKey: "sess-1",
    }),
    false,
  );
  assert.equal(
    isMessageEvent({
      sourceAccountId: "acct-1",
      fromNick: "小明",
      text: "hello",
      type: "text",
      timestamp: "2026-08-26T10:00:00.000Z",
      sessionKey: "sess-1",
    }),
    false,
  );
});