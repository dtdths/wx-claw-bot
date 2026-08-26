import { test } from "node:test";
import assert from "node:assert/strict";
import { buildClientVersion, buildHeaders, parseJson } from "../src/protocol.ts";

test("buildClientVersion: 2.4.6 → 0x020406 语义", () => {
  assert.equal(buildClientVersion("2.4.6"), ((2 & 0xff) << 16) | ((4 & 0xff) << 8) | (6 & 0xff));
  assert.equal(buildClientVersion("2.4.5"), ((2 & 0xff) << 16) | ((4 & 0xff) << 8) | (5 & 0xff));
});

test("buildClientVersion: 缺段按 0 补", () => {
  assert.equal(buildClientVersion("2"), (2 & 0xff) << 16);
  assert.equal(buildClientVersion(""), 0);
});

test("buildHeaders: 固定头 + 有 token 加 Authorization", () => {
  const h = buildHeaders("tok-123");
  assert.equal(h["Content-Type"], "application/json");
  assert.equal(h.AuthorizationType, "ilink_bot_token");
  assert.equal(h["iLink-App-Id"], "bot");
  assert.ok(h["X-WECHAT-UIN"], "X-WECHAT-UIN 每次必带");
  assert.equal(h.Authorization, "Bearer tok-123");
});

test("buildHeaders: 空 token 不加 Authorization", () => {
  const h = buildHeaders();
  assert.equal(h.Authorization, undefined);
  const h2 = buildHeaders("  ");
  assert.equal(h2.Authorization, undefined);
});

test("parseJson: 合法 JSON 返回对象，非法返回 null", () => {
  assert.deepEqual(parseJson('{"a":1}', "label"), { a: 1 });
  assert.equal(parseJson("not json", "label"), null);
});