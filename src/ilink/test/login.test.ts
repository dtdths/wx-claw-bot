import { test } from "node:test";
import assert from "node:assert/strict";
import type { FetchLike } from "../src/protocol.ts";
import { loginNewAccount, type UIAdapter } from "../src/login.ts";

/** 可编排的 QR 状态机 fake：按序返回 get_qrcode_status 响应 */
function qrSequence(statuses: Record<string, unknown>[]) {
  let getCalls = 0;
  const postCalls: { body: unknown }[] = [];
  const fetchImpl = (async (url: URL | string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("get_bot_qrcode")) {
      postCalls.push({ body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response(
        JSON.stringify({ qrcode: "qr-cred", qrcode_img_content: "https://liteapp.weixin.qq.com/q/abc" }),
        { status: 200 },
      );
    }
    // get_qrcode_status：按调用次数给状态
    const st = statuses[Math.min(getCalls++, statuses.length - 1)]!;
    return new Response(JSON.stringify(st), { status: 200 });
  }) as unknown as FetchLike;
  return { fetchImpl, postCalls };
}

const silentAdapter: UIAdapter = {
  renderQr: async () => {},
  readVerifyCode: async (prompt) => {
    throw new Error(`unexpected verify code prompt: ${prompt}`);
  },
};

test("loginNewAccount: 直接 confirmed 返回账号对象", async () => {
  const { fetchImpl, postCalls } = qrSequence([
    { status: "confirmed", ilink_bot_id: "bot-9", bot_token: "tok-9", ilink_user_id: "u-9", baseurl: "https://x" },
  ]);
  const acc = await loginNewAccount({
    nick: "小明",
    existingTokens: [],
    adapter: silentAdapter,
    fetchImpl,
  });
  assert.equal(acc.accountId, "bot-9");
  assert.equal(acc.botToken, "tok-9");
  assert.equal(acc.userId, "u-9");
  assert.equal(acc.baseUrl, "https://x");
  assert.equal(acc.nick, "小明");
  // get_bot_qrcode 首次 body 的 local_token_list 为空数组
  assert.deepEqual((postCalls[0]!.body as { local_token_list: string[] }).local_token_list, []);
});

test("loginNewAccount: need_verifycode 经 UIAdapter 输入配对码", async () => {
  let promptSeen = "";
  const adapter: UIAdapter = {
    renderQr: async () => {},
    readVerifyCode: async (prompt) => {
      promptSeen = prompt;
      return "123456";
    },
  };
  const { fetchImpl } = qrSequence([
    { status: "need_verifycode" },
    { status: "confirmed", ilink_bot_id: "bot-9", bot_token: "tok-9", ilink_user_id: "u-9", baseurl: "https://x" },
  ]);
  const acc = await loginNewAccount({ nick: "A", existingTokens: [], adapter, fetchImpl });
  assert.equal(acc.accountId, "bot-9");
  assert.ok(promptSeen, "应调用 UIAdapter.readVerifyCode");
});

test("loginNewAccount: expired 刷新二维码（上限 3 次）", async () => {
  const { fetchImpl } = qrSequence([
    { status: "expired" },
    { status: "expired" },
    { status: "expired" },
    { status: "expired" },
  ]);
  await assert.rejects(
    loginNewAccount({ nick: "A", existingTokens: [], adapter: silentAdapter, fetchImpl }),
    /多次失效/,
  );
});

test("loginNewAccount: binded_redirect 报错（该微信号已绑定）", async () => {
  const { fetchImpl } = qrSequence([{ status: "binded_redirect" }]);
  await assert.rejects(
    loginNewAccount({ nick: "A", existingTokens: [], adapter: silentAdapter, fetchImpl }),
    /已绑定/,
  );
});