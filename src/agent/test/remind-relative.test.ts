import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryLayer } from "../src/memory.ts";

/**
 * 诊断 #2 核心：LLM 配置相对时间（"五分钟后"）时，system 上下文必须提供"现在几点"，
 * 否则 LLM 无法把相对时间换算成绝对 ISO 时刻（它不知道当前时间，只能编）。
 * 反馈环：给 agent 的 system prompt 注入当前时间（用户时区 + UTC），
 * 断言 LLM 收到的上下文含可换算的时间锚点。
 */
test("remind 相对时间(诊断): answerQuestion system 上下文注入当前时间锚点（用户时区 + UTC）", async () => {
  // 直接构造一个最小 agent 并抓 system 上下文（绕过 event 循环，聚焦 answerQuestion seam）
  const { createAgent } = await import("../src/agent-core.ts");
  const { createLLMProvider } = await import("../src/llm.ts");
  let seenSystem = "";
  const fakeLLM = createLLMProvider({
    env: { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "sk-test" },
    fetchImpl: (async () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "好的" } }] }), { status: 200 })) as unknown as typeof fetch,
  });
  // 用 spy 包一层拿 system
  const llm = {
    async chat(messages: any[]) {
      seenSystem = messages.find((m) => m.role === "system")?.content ?? "";
      return fakeLLM.chat(messages);
    },
  } as any;
  const ilink = { on() {}, send: async () => ({ ok: true }) } as any;
  const agent = createAgent({ ilink, memory: new MemoryLayer(), llm, config: { loadMcp: false } });
  await agent.start();
  await (agent as any).answerQuestion({ memberId: { sourceAccountId: "bot-1", fromUserId: "u-1" }, nick: "小明" }, "五分钟后提醒我睡觉");
  // system 上下文必须有时间锚点：用户本地时间 + UTC / 时区提示，LLM 才能算"五分钟后"
  assert.match(seenSystem, /时间|time|UTC|北京时间|Asia\/Shanghai/i, "system 应含当前时间锚点（用户时区 + UTC）");
  assert.ok(seenSystem.includes("小明"), "含提问人昵称");
});

test("remind 相对时间(诊断): system 提示含工具纪律（不得虚报已设定/已补上）", async () => {
  const { createAgent } = await import("../src/agent-core.ts");
  const { createLLMProvider } = await import("../src/llm.ts");
  let seenSystem = "";
  const fakeLLM = createLLMProvider({
    env: { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "sk-test" },
    fetchImpl: (async () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "好的" } }] }), { status: 200 })) as unknown as typeof fetch,
  });
  const llm = {
    async chat(messages: any[]) {
      seenSystem = messages.find((m) => m.role === "system")?.content ?? "";
      return fakeLLM.chat(messages);
    },
  } as any;
  const ilink = { on() {}, send: async () => ({ ok: true }) } as any;
  const agent = createAgent({ ilink, memory: new MemoryLayer(), llm, config: { loadMcp: false } });
  await agent.start();
  await (agent as any).answerQuestion({ memberId: { sourceAccountId: "bot-1", fromUserId: "u-1" }, nick: "小明" }, "五分钟后提醒我睡觉");
  assert.match(seenSystem, /以工具返回结果为准|不得自称|实际调用对应工具/, "system 含工具纪律：不得虚报设定成功");
});

test("remind 相对时间(诊断): 「五分钟后」全链路——时间锚点换算 + 到点触发（用户时区语义）", async () => {
  const { createAgent, scheduleAgentReminders } = await import("../src/agent-core.ts");
  const { createLLMProvider } = await import("../src/llm.ts");
  const { MemoryLayer } = await import("../src/memory.ts");
  const memory = new MemoryLayer();
  memory.upsertProfile({ sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" });
  const sent: Array<{ toUserId: string; text: string }> = [];
  const ilink = { on() {}, send: async (_a: string, toUserId: string, text: string) => { sent.push({ toUserId, text }); return { ok: true }; } } as any;
  // 第一轮 LLM 调 remind（at 用用户本地 ISO），第二轮收尾
  let round = 0;
  const fakeLLM = createLLMProvider({
    env: { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "sk-test" },
    fetchImpl: (async (_url: any, init?: any) => {
      round++;
      const body = JSON.parse(String(init?.body ?? "{}"));
      const lastUser = [...(body.messages ?? [])].reverse().find((m: any) => m.role === "user")?.content ?? "";
      if (lastUser.includes("五分钟后")) {
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", tool_calls: [{ id: "c1", type: "function", function: { name: "remind", arguments: JSON.stringify({ at: "2026-08-26T12:38:00", text: "睡觉" }) } }] } }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "已设定" } }] }), { status: 200 });
    }) as unknown as typeof fetch,
  });
  const agent = createAgent({ ilink, memory, llm: fakeLLM, config: { loadMcp: false } });
  await agent.start();
  await (agent as any).onMessage({ sourceAccountId: "bot-1", fromNick: "", fromUserId: "u-1", text: "五分钟后提醒我睡觉", type: "text", timestamp: "2026-08-26T12:33:00.000Z", sessionKey: "ct-1" });
  // 到点（用户本地 12:38 = 存库 UTC 04:38）触发
  await scheduleAgentReminders(agent, "2026-08-26T04:38:01.000Z");
  assert.ok(sent.some((s) => s.toUserId === "u-1" && s.text.includes("睡觉")), "到点后给创建者发送提醒");
});
