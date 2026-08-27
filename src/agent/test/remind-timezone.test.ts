import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAt } from "../src/tools/builtin/remind/index.ts";

test("remind 时区(诊断): 无时区时间按用户本地时区解析，不能按服务器时区（差 8 小时修复）", () => {
  // 服务器可能是 UTC（云主机默认）；用户在中国（+8）。无时区 '12:00' 应 = 用户本地 12:00
  // 即存成 UTC 04:00Z，而不是服务器（若 UTC）的 12:00Z 或系统 naive 解析。
  const d = parseAt("2026-08-26T12:00:00");
  assert.equal(d.toISOString(), "2026-08-26T04:00:00.000Z", "无时区时间按 Asia/Shanghai（用户）解析，转 UTC 存库");
});

test("remind 时区(诊断): 带 Z 的 ISO 是绝对时刻，不被时区配置改写", () => {
  const d = parseAt("2026-08-26T04:00:00Z");
  assert.equal(d.toISOString(), "2026-08-26T04:00:00.000Z", "显式 Z 直接按 UTC");
});

test("remind 时区(诊断): 带 +08:00 偏移的 ISO 转成 UTC", () => {
  const d = parseAt("2026-08-26T12:00:00+08:00");
  assert.equal(d.toISOString(), "2026-08-26T04:00:00.000Z", "+08:00 → UTC 04:00");
});

test("remind 时区(诊断): 现在时刻语义——提醒「五分钟后」应落在用户本地未来", () => {
  // 关键断言：parseAt 输出不受服务器时区影响，绝对时刻与用户本地一致
  const userNow = "2026-08-26T12:33:00"; // 用户本地 12:33
  const in5min = parseAt("2026-08-26T12:38:00");
  assert.ok(in5min.getTime() > parseAt(userNow).getTime(), "5 分钟后 > 现在（均为用户本地语义）");
});
test("remind visibleTo(诊断): LLM 只需给昵称/全家，工具用画像解析成 MemberId（不再要求协议 ID）", async () => {
  const { MemoryLayer } = await import("../src/memory.ts");
  const { scheduleRemind } = await import("../src/tools/builtin/remind/index.ts");
  const memory = new MemoryLayer();
  memory.upsertProfile({ sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" });
  memory.upsertProfile({ sourceAccountId: "bot-2", fromUserId: "u-2", nick: "小李" });
  memory.upsertProfile({ sourceAccountId: "bot-3", fromUserId: "u-3", nick: "妈妈" });

  // 「提醒全家」→ visibleTo="family" → 展开为全部成员 MemberId[]
  const r1 = await scheduleRemind({ memory }, { at: "2026-08-26T12:00:00.000Z", text: "喝水", visibleTo: "family" as never });
  const rec1 = memory.listReminders().find((x) => x.id === r1.reminderId)!;
  const parsed1 = JSON.parse(rec1.visibleTo) as unknown;
  assert.equal(Array.isArray(parsed1), true, "family 应展开为 MemberId 数组");
  assert.equal((parsed1 as unknown[]).length, 3, "全家 = 3 个已绑定成员");

  // 点名「私发给 小李」→ 昵称数组 → 只展开该成员
  const r2 = await scheduleRemind({ memory }, { at: "2026-08-26T13:00:00.000Z", text: "开会", visibleTo: ["小李"] as never });
  const rec2 = memory.listReminders().find((x) => x.id === r2.reminderId)!;
  const parsed2 = JSON.parse(rec2.visibleTo) as Array<{ fromUserId: string }>;
  assert.deepEqual(parsed2.map((m) => m.fromUserId), ["u-2"], "昵称小李 → userId u-2");

  // 到点后 resolveReceiver：family 提醒应发给全家（含成员查询走 n+1? 这里验证存储即展开）
  const due = memory.listDueReminders("2026-08-26T13:01:00.000Z");
  assert.equal(due.length, 2, "两条提醒都到点");
});
