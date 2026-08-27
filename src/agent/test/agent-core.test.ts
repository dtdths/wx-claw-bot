/**
 * Agent 编排 seam 测试（D6/R6 七步）：注入 fake Ilink + :memory: 记忆 + stub LLM，
 * 覆盖 ①②③④⑤⑥ + 事件映射 + 轻规则纯函数。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryLayer } from "../src/memory.ts";
import { createAgent, DEFAULT_ONBOARDING_TEXT, determineAudience, parseNickCommand, DEFAULT_PRIVATE_PREFIXES } from "../src/agent-core.ts";
import type { AgentConfig } from "../src/agent-core.ts";
import type { ChatMessage, LLMProvider, LLMResponse, LlmTool } from "../src/llm.ts";
import type {
  AccountView,
  Ilink,
  IlinkEvent,
  IlinkEventHandler,
  LoginHandle,
  MemberId,
  MessageEvent,
  SendResult,
} from "@wx-claw-bot/contracts";

class FakeIlink implements Ilink {
  handlers = new Map<IlinkEvent["kind"], IlinkEventHandler[]>();
  sent: Array<{ accountId: string; toUserId: string; text: string; sessionKey: string }> = [];

  async accounts(): Promise<AccountView[]> {
    return [];
  }
  async login(): Promise<LoginHandle> {
    throw new Error("login 不在 agent 测试范围");
  }
  async logout(): Promise<void> {}
  async send(accountId: string, toUserId: string, text: string, sessionKey: string): Promise<SendResult> {
    this.sent.push({ accountId, toUserId, text, sessionKey });
    return { ok: true };
  }
  on(event: IlinkEvent["kind"], handler: IlinkEventHandler): void {
    const arr = this.handlers.get(event) ?? [];
    arr.push(handler);
    this.handlers.set(event, arr);
  }
  /** 测试驱动：派发事件并等待处理完成（返回各 handler 的 promise） */
  async emit(kind: IlinkEvent["kind"], payload: IlinkEvent): Promise<void> {
    await Promise.all((this.handlers.get(kind) ?? []).map((h) => h(payload)));
  }
}

class StubLLM implements LLMProvider {
  calls = 0;
  private readonly respond: (msgs: ChatMessage[]) => LLMResponse;

  constructor(respond: (msgs: ChatMessage[]) => LLMResponse) {
    this.respond = respond;
  }

  async chat(messages: ChatMessage[], _tools?: LlmTool[]): Promise<LLMResponse> {
    this.calls++;
    return this.respond(messages);
  }
}

function ev(over: Partial<MessageEvent> = {}): MessageEvent {
  return {
    sourceAccountId: "bot-1",
    fromNick: "",
    fromUserId: "u-1",
    text: "hi",
    type: "text",
    timestamp: "2026-08-26T00:00:00.000Z",
    sessionKey: "ct-1",
    ...over,
  };
}

async function makeAgent(opts: {
  profiles?: Array<{ sourceAccountId: string; fromUserId: string; nick: string }>;
  llm?: StubLLM;
  config?: AgentConfig;
} = {}) {
  const ilink = new FakeIlink();
  const memory = new MemoryLayer();
  for (const p of opts.profiles ?? []) memory.upsertProfile(p);
  const llm = opts.llm ?? new StubLLM(() => ({ text: "（stub 回复）" }));
  const agent = createAgent({ ilink, memory, llm, config: { loadMcp: false, ...(opts.config ?? {}) } });
  await agent.start();
  return { ilink, memory, llm, agent };
}

const T1 = "2026-08-26T01:00:00.000Z";

test("agent: 全员消息全量进记忆、无 LLM 调用、转发其他成员（无回话，R1/D6「X说」不过 LLM）", async () => {
  const { ilink, memory, llm } = await makeAgent({
    profiles: [
      { sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" },
      { sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" },
    ],
  });
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "今天天气不错", timestamp: T1 }) });
  assert.equal(llm.calls, 0, "全量进记忆但不烧 token");
  assert.equal(memory.getChatLogCount(), 1);
  const row = memory.recallRecent(1)[0]!;
  assert.equal(row.fromNick, "小明", "fromNick 由 agent 画像填充（D3）");
  assert.equal(ilink.sent.length, 1);
  assert.equal(ilink.sent[0]!.toUserId, "u-2", "转发给除发言者外全员");
  assert.equal(ilink.sent[0]!.text, "【小明】今天天气不错", "转发不过 LLM");
});

test("agent: 私密前缀命中 → 只回提问人（私→私，R3）", async () => {
  const stub = new StubLLM(() => ({ text: "去吃火锅吧" }));
  const { ilink } = await makeAgent({
    profiles: [
      { sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" },
      { sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" },
    ],
    llm: stub,
  });
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "问Agent今天中午吃什么", timestamp: T1 }) });
  assert.equal(stub.calls, 1);
  assert.equal(ilink.sent.length, 1);
  assert.equal(ilink.sent[0]!.toUserId, "u-1", "只回提问人，不广播");
  assert.equal(ilink.sent[0]!.text, "去吃火锅吧");
});

test("agent: 点名「私发给X」→ visibleTo=提问人+X（R2 定向小群）", async () => {
  const stub = new StubLLM(() => ({ text: "答案" }));
  const { ilink } = await makeAgent({
    profiles: [
      { sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" },
      { sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" },
    ],
    llm: stub,
  });
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "帮我想想，私发给小李", timestamp: T1 }) });
  assert.equal(stub.calls, 1);
  assert.deepEqual(ilink.sent.map((s) => s.toUserId).sort(), ["u-1", "u-2"], "提问人 + 被点名成员");
});

test("agent: 首条消息回引导语（R5 绑定信号，非 LLM）", async () => {
  const stub = new StubLLM(() => ({ text: "?" }));
  const { ilink } = await makeAgent({ llm: stub }); // 无既有画像 → 首绑
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-9", text: "hello", sessionKey: "ct-9" }) });
  assert.equal(stub.calls, 0, "引导语不走 LLM");
  assert.equal(ilink.sent.length, 1);
  assert.equal(ilink.sent[0]!.toUserId, "u-9");
  assert.equal(ilink.sent[0]!.text, DEFAULT_ONBOARDING_TEXT);
});

test('agent(诊断): 回话时 LLM 上下文注入最近记忆（方案 A——连续追问能"记得"之前聊过什么）', async () => {
  let seenSystem = "";
  const stub = new StubLLM((msgs) => {
    seenSystem = msgs.find((m) => m.role === "system")?.content ?? "";
    return { text: "好的，12点提醒你吃午饭" };
  });
  const { ilink, memory } = await makeAgent({
    profiles: [{ sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" }],
    llm: stub,
  });
  // 之前说过的话（全量进 chat_log）
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "明天中午12点提醒我吃午饭", sessionKey: "ct-1", timestamp: T1 }) });
  assert.equal(memory.getChatLogCount(), 1, "上一条已进记忆");
  // 现在追问（应过 LLM）
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "你提醒了吗", sessionKey: "ct-2", timestamp: "2026-08-26T12:30:00.000Z" }) });
  assert.ok(seenSystem.includes("提醒我吃午饭"), "LLM 上下文中应包含最近记忆（刚才说过的内容）");
  assert.ok(seenSystem.includes("小明"), "上下文含成员昵称");
});

test("agent(诊断): 未报昵称第二条消息不再回引导语（R5 首条才是绑定信号，后续用兜底名正常处理）", async () => {
  const stub = new StubLLM(() => ({ text: "回答" }));
  const { ilink } = await makeAgent({
    profiles: [{ sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" }],
    llm: stub,
  });
  // 第一条（未报昵称）→ 引导语（R5 绑定信号，仅此一次）
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-9", text: "hello", sessionKey: "ct-9", timestamp: "2026-08-26T01:00:00.000Z" }) });
  assert.equal(ilink.sent[0]!.text, DEFAULT_ONBOARDING_TEXT, "首条回引导语");
  // 第二条（同成员，仍未报昵称）→ 不得再回引导语；应正常转发给其他已绑定成员（兜底名）
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-9", text: "今天天气不错", sessionKey: "ct-9", timestamp: "2026-08-26T02:00:00.000Z" }) });
  const last = ilink.sent[ilink.sent.length - 1]!;
  assert.notEqual(last.text, DEFAULT_ONBOARDING_TEXT, "第二条不再回引导语");
  assert.equal(last.toUserId, "u-2", "转发给其他已绑定成员（兜底名）");
});

test("agent: 「我是小明」→ 画像落库 + 改昵称强制广播（R3 谁受影响谁看见 / R5）", async () => {
  const { ilink, memory } = await makeAgent({
    profiles: [{ sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" }],
  });
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "我是小明", timestamp: T1 }) });
  assert.equal(memory.getProfile({ sourceAccountId: "bot-1", fromUserId: "u-1" })?.nick, "小明", "画像落库");
  const notice = ilink.sent.find((s) => s.text.startsWith("🔔 系统："));
  assert.ok(notice, "强制广播 system-notice");
  assert.ok(ilink.sent.some((s) => s.text.startsWith("🔔 系统：") && s.toUserId === "u-2"), "广播给其他成员");
});

test("agent: 同键重复消息 → 记忆不重复、不重复处理（R6 幂等端到端）", async () => {
  const stub = new StubLLM(() => ({ text: "回" }));
  const { ilink, memory } = await makeAgent({ llm: stub });
  const event = ev({ text: "问Agent在吗", timestamp: T1 });
  await ilink.emit("message", { kind: "message", event });
  const firstCount = memory.getChatLogCount();
  const firstSends = ilink.sent.length;
  await ilink.emit("message", { kind: "message", event }); // 同键重发（R6 兜底）
  assert.equal(memory.getChatLogCount(), firstCount, "记忆不重复");
  assert.equal(ilink.sent.length, firstSends, "不重复回复");
});

test("agent: 事件映射 scan-state/session-expired/notice 至少收到并记日志", async () => {
  const logs: string[] = [];
  const log = (...a: unknown[]) => logs.push(a.join(" "));
  const ilink = new FakeIlink();
  const agent = createAgent({
    ilink,
    memory: new MemoryLayer(),
    llm: new StubLLM(() => ({ text: "" })),
    config: { loadMcp: false },
    logger: { log, warn: log, error: log },
  });
  await agent.start();
  await ilink.emit("scan-state", { kind: "scan-state", accountId: "bot-1", state: "confirmed" });
  await ilink.emit("session-expired", { kind: "session-expired", accountId: "bot-1" });
  await ilink.emit("notice", { kind: "notice", accountId: "bot-1", text: "账号绑定成功" });
  const joined = logs.join("\n");
  assert.ok(joined.includes("scan-state"), "收到 scan-state 并记日志");
  assert.ok(joined.includes("session-expired"), "收到 session-expired 并记日志");
  assert.ok(joined.includes("notice"), "收到 notice 并记日志");
});

test("agent: 轻规则纯函数——前缀/点名/默认受众 + parseNickCommand", () => {
  const memory = new MemoryLayer();
  memory.upsertProfile({ sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" });
  memory.upsertProfile({ sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" });
  const asker: MemberId = { sourceAccountId: "bot-1", fromUserId: "u-1" };
  const privateD = determineAudience("问Agent天气", asker, memory, DEFAULT_PRIVATE_PREFIXES);
  assert.deepEqual(privateD, { recipients: [asker], shouldReply: true });
  const named = determineAudience("帮我，私发给小李", asker, memory, DEFAULT_PRIVATE_PREFIXES);
  assert.equal(named.shouldReply, true);
  assert.deepEqual(named.recipients.map((r) => r.fromUserId).sort(), ["u-1", "u-2"]);
  const pub = determineAudience("天气不错", asker, memory, DEFAULT_PRIVATE_PREFIXES);
  assert.equal(pub.shouldReply, false, "默认不回话（R6-5 轻规则未命中）");
  assert.deepEqual(pub.recipients.map((r) => r.fromUserId), ["u-2"], "转发给除发言者外成员");
  assert.equal(parseNickCommand("我是小明"), "小明");
  assert.equal(parseNickCommand("改昵称：老明"), "老明");
  assert.equal(parseNickCommand("今天吃什么"), null);
});

// ---- 评审修复回归（Spec c1 / R5 / R6-5 / M4） ----

test("agent(评审修复): 点名「私发给不存在的人」→ fail-safe 只回提问人，绝不落全家（隐私泄露修复）", async () => {
  const stub = new StubLLM(() => ({ text: "没找到这个人" }));
  const { ilink } = await makeAgent({
    profiles: [
      { sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" },
      { sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" },
    ],
    llm: stub,
  });
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "私发给 不存在的人", timestamp: T1 }) });
  assert.equal(stub.calls, 1, "点名语义仍过 LLM（明确求答）");
  assert.deepEqual(ilink.sent.map((s) => s.toUserId), ["u-1"], "只回提问人，不广播全家");
});

test("agent(评审修复): 未绑定成员首条普通消息只回引导语、不转发全家（R5/R1）", async () => {
  const { ilink, memory } = await makeAgent({
    profiles: [{ sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" }],
  });
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-9", text: "有人在家吗", sessionKey: "ct-9", timestamp: T1 }) });
  assert.deepEqual(ilink.sent.map((s) => s.toUserId), ["u-9"], "只发引导语给提问人");
  assert.equal(ilink.sent[0]!.text, DEFAULT_ONBOARDING_TEXT);
  assert.equal(memory.getChatLogCount(), 1, "消息仍全量进记忆");
});

test("agent(评审修复): 公开疑问句 → 问题+回答全家可见（R6-5 公→公，含提问人）", async () => {
  const stub = new StubLLM(() => ({ text: "中午吃火锅吧" }));
  const { ilink } = await makeAgent({
    profiles: [
      { sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" },
      { sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" },
    ],
    llm: stub,
  });
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "今天中午吃什么？", timestamp: T1 }) });
  assert.equal(stub.calls, 1, "疑似提问触发 LLM");
  assert.ok(ilink.sent.some((s) => s.toUserId === "u-1" && s.text === "中午吃火锅吧"), "A 收回答");
  const toB = ilink.sent.filter((s) => s.toUserId === "u-2");
  assert.ok(toB.some((s) => s.text === "【小明】今天中午吃什么？"), "B 看到提问原话（公→公）");
  assert.ok(toB.some((s) => s.text === "中午吃火锅吧"), "B 看到回答");
});

test("agent(诊断): 公开提问时问题原话也转发给其他成员（B 能看见 A 问了什么）", async () => {
  const stub = new StubLLM(() => ({ text: "明天去公园吧" }));
  const { ilink } = await makeAgent({
    profiles: [
      { sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" },
      { sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" },
    ],
    llm: stub,
  });
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "明天有什么计划？", timestamp: T1 }) });
  // B（u-2）应收两条：① 提问原话转发（【小明】明天有什么计划？）② 回答
  const toB = ilink.sent.filter((s) => s.toUserId === "u-2");
  assert.ok(toB.some((s) => s.text === "【小明】明天有什么计划？"), "B 应看到提问原话（公→公）");
  assert.ok(toB.some((s) => s.text === "明天去公园吧"), "B 应看到回答");
  // A（u-1）收回答
  assert.ok(ilink.sent.some((s) => s.toUserId === "u-1" && s.text === "明天去公园吧"), "A 收回答");
});

test("agent(评审修复): invite_member 结果强制私发 asker（M4 visibleTo:['self']），不随 LLM 广播", async () => {
  const ilink = new FakeIlink();
  const memory = new MemoryLayer();
  memory.upsertProfile({ sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" });
  memory.upsertProfile({ sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" });
  const { ToolRegistry } = await import("../src/registry.ts");
  const { createAgent } = await import("../src/agent-core.ts");
  const reg = new ToolRegistry();
  // 经 toolDeps.getInviteQr 注入（真实接线：宿主注入，D11 不动）；工具本体由 agent.start() 扫描注册
  let round = 0;
  const stub = new StubLLM(() => {
    round++;
    if (round === 1) return { text: "", toolCalls: [{ id: "call-1", name: "invite_member", input: {} }] };
    return { text: "已为您生成绑定二维码（已私发）" };
  });
  const agent = createAgent({
    ilink,
    memory,
    llm: stub,
    registry: reg,
    config: { loadMcp: false },
    toolDeps: { getInviteQr: async () => ({ url: "https://liteapp.weixin.qq.com/q/abc" }) },
  });
  await agent.start();
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "问Agent邀请新成员", timestamp: T1 }) });
  const qrSends = ilink.sent.filter((s) => s.text.includes("liteapp.weixin.qq.com"));
  assert.equal(qrSends.length, 1);
  assert.equal(qrSends[0]!.toUserId, "u-1", "二维码结果私发 asker");
  const toXiaoli = ilink.sent.find((s) => s.toUserId === "u-2");
  assert.ok(!toXiaoli?.text.includes("liteapp"), "不得把二维码广播给其他成员");
});

test("agent(诊断): 提醒到点后 agent 主动给创建者发消息（M4 remind 到点广播）", async () => {
  const ilink = new FakeIlink();
  const memory = new MemoryLayer();
  memory.upsertProfile({ sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" });
  const { ToolRegistry } = await import("../src/registry.ts");
  const { createAgent, scheduleAgentReminders } = await import("../src/agent-core.ts");
  const reg = new ToolRegistry();
  // stub LLM 第一轮调 remind 工具（输入：at/text），第二轮收尾
  let round = 0;
  const stub = new StubLLM(() => {
    round++;
    if (round === 1) return { text: "", toolCalls: [{ id: "call-1", name: "remind", input: { at: "2026-08-27T12:00:00.000Z", text: "吃午饭" } }] };
    return { text: "好的，已为你设置 12:00 提醒吃午饭" };
  });
  const agent = createAgent({
    ilink,
    memory,
    llm: stub,
    registry: reg,
    config: { loadMcp: false },
    toolDeps: {},
  });
  await agent.start();
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "问Agent中午12点提醒我吃午饭", sessionKey: "ct-1", timestamp: T1 }) });
  // 到时（11:59 → 12:00 之后）触发：应主动给创建者发提醒
  await scheduleAgentReminders(agent, "2026-08-27T12:00:01.000Z");
  const reminderSends = ilink.sent.filter((s) => s.text.includes("吃午饭"));
  assert.ok(reminderSends.some((s) => s.toUserId === "u-1"), "到点后 agent 给创建者发提醒");
});
test("agent(诊断): 两名未报昵称成员各自消息不撞兜底名（chat_log fromNick 唯一，诊断遗留）", async () => {
  const { ilink, memory } = await makeAgent(); // 无画像：全员未报昵称
  // u-1 首条（引导语，不落 chat_log 兜底名之外）→ 再发普通消息（转给 u-2）
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "今天天气不错", timestamp: T1 }) });
  // u-2 首条 + 普通消息
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-2", text: "我也是", sessionKey: "ct-2", timestamp: "2026-08-26T02:00:00.000Z" }) });
  const rows = memory.recallRecent(10);
  const nicks = rows.map((r) => r.fromNick);
  assert.equal(new Set(nicks).size, nicks.length, `chat_log 中兜底名不得撞号（实际：${nicks.join(",")}）`);
  assert.ok(nicks.every((n) => /^成员\d+$/.test(n)), "未报昵称成员用兜底名");
  // u-1 连续第二条消息：保持同一兜底名（稳定，不重编号）
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "明天呢", sessionKey: "ct-1", timestamp: "2026-08-26T03:00:00.000Z" }) });
  const rows2 = memory.recallRecent(10).filter((r) => r.fromUserId === "u-1");
  assert.equal(new Set(rows2.map((r) => r.fromNick)).size, 1, "u-1 两次消息兜底名一致（稳定）");
});

test("agent(诊断): 改昵称后 chat_log/画像全量改用新昵称（历史记录同步替换，LLM 上下文一致）", async () => {
  const { ilink, memory } = await makeAgent({
    profiles: [{ sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" }],
  });
  // 先绑定昵称（首条即报）
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "我是小明", timestamp: T1 }) });
  // 发一条普通消息（小明 → 落 chat_log）
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "今天天气不错", timestamp: "2026-08-26T02:00:00.000Z" }) });
  // 改昵称
  await ilink.emit("message", { kind: "message", event: ev({ fromUserId: "u-1", text: "改昵称：老明", timestamp: "2026-08-26T03:00:00.000Z" }) });
  // 画像已更新
  assert.equal(memory.getProfile({ sourceAccountId: "bot-1", fromUserId: "u-1" })?.nick, "老明");
  // chat_log 里该成员的历史 fromNick 全量改为 老明（含"我是小明"/"今天天气不错"两条旧记录）
  const rows = memory.recallRecent(10).filter((r) => r.fromUserId === "u-1");
  assert.equal(rows.length, 3, "3 条记录（我是小明/天气不错/改昵称）");
  for (const r of rows) {
    assert.equal(r.fromNick, "老明", `历史记录 fromNick 应为新昵称（当前 ${r.fromNick}）`);
  }
});
