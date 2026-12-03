/**
 * 记忆层 seam 测试：MemoryLayer（SQLite + sqlite-vec，D7/M1/M2/R5/R6）。
 * 给定内存库（:memory:）验证：建表/幂等写入/画像查存/semantic top-K/软上限计数。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryLayer } from "../src/memory.ts";
import type { MessageEvent } from "@wx-claw-bot/contracts";

function msg(overrides: Partial<MessageEvent> = {}): MessageEvent {
  return {
    sourceAccountId: "bot-1",
    fromNick: "",
    fromUserId: "u-1",
    text: "hello",
    type: "text",
    timestamp: "2026-08-26T00:00:00.000Z",
    sessionKey: "st-1",
    ...overrides,
  };
}

test("记忆层: 建表完整（chat_log / family_memory / member_profiles / meta / vec0 就绪）", () => {
  const m = new MemoryLayer({ embedDim: 4 });
  // 写一条消息验证 chat_log 可用
  const r = m.appendChat(msg());
  assert.equal(r.inserted, true);
  // vec0 可插入/查询（表就绪）
  const last = m.recallRecent(1)[0]!;
  m.insertEmbedding(last.id, [0.1, 0.1, 0.1, 0.1]);
  const hits = m.searchSemantic([0.2, 0.2, 0.2, 0.2], 1);
  assert.equal(hits.length, 1);
  // 元信息表记录 D7 承诺③（嵌入模型 id / 维度）
  const meta = m.getMeta("embed_dim");
  assert.equal(meta, "4");
});

test("记忆层: appendChat 同键幂等（R6 组合键，第二次不重复且不抛）", () => {
  const m = new MemoryLayer();
  const event = msg({ timestamp: "2026-08-26T01:00:00.000Z" });
  const first = m.appendChat(event);
  assert.equal(first.inserted, true);
  const second = m.appendChat(event); // 同 (sourceAccountId, fromUserId, timestamp)
  assert.equal(second.inserted, false, "唯一约束兜底：同键再次写入不重复");
  assert.equal(m.getChatLogCount(), 1);
});

test("记忆层: D5 敏感隔离——chat_log 不落 sessionKey/token", () => {
  const m = new MemoryLayer();
  m.appendChat(msg({ sessionKey: "ct-secret-token" }));
  const row = m.recallRecent(1)[0]!;
  const rowObj = row as unknown as Record<string, unknown>;
  assert.equal(rowObj.sessionKey, undefined, "sessionKey 不得落库（D5）");
  assert.equal(rowObj.contextToken, undefined);
});

test("记忆层: upsertProfile 覆盖更新昵称（不新增行），get/list 查存", () => {
  const m = new MemoryLayer();
  const p1 = m.upsertProfile({ sourceAccountId: "bot-1", fromUserId: "u-1", nick: "小明" });
  assert.equal(p1.nick, "小明");
  m.upsertProfile({ sourceAccountId: "bot-1", fromUserId: "u-1", nick: "老明" }); // R5 随时改昵称
  assert.equal(m.listProfiles().length, 1, "同键更新不新增行");
  const got = m.getProfile({ sourceAccountId: "bot-1", fromUserId: "u-1" });
  assert.equal(got?.nick, "老明");
  assert.equal(m.getProfile({ sourceAccountId: "bot-1", fromUserId: "u-9" }), undefined);
});

test("记忆层: assignFallbackNick 稳定且唯一——同成员复用已有编号，新成员取最大 N+1（诊断遗留）", () => {
  const m = new MemoryLayer();
  const a = { sourceAccountId: "bot-1", fromUserId: "u-a" };
  const b = { sourceAccountId: "bot-1", fromUserId: "u-b" };
  // 模拟 agent 顺序：分配 → 落 chat_log（带兜底名）→ 下一成员再分配
  const n1 = m.assignFallbackNick(a); // 首次：max=0 → 成员1
  m.appendChat(msg({ ...a, fromNick: n1, timestamp: "2026-08-26T01:00:00.000Z" }));
  const n2 = m.assignFallbackNick(b); // 查到 a 的成员1 → 成员2（原 bug：两人都算成员1）
  m.appendChat(msg({ ...b, fromNick: n2, timestamp: "2026-08-26T02:00:00.000Z" }));
  assert.notEqual(n1, n2, "未报昵称成员兜底名不得撞号");
  assert.ok(/^成员\d+$/.test(n1) && /^成员\d+$/.test(n2));
  // 稳定性：同成员再次调用返回同一名字（不因人数变化重编号）
  assert.equal(m.assignFallbackNick(a), n1, "已分配的兜底名保持稳定");
  // 已报昵称成员不占兜底编号（编号只数未报昵称者）——第三名未报成员取最大 N+1
  m.upsertProfile({ sourceAccountId: "bot-1", fromUserId: "u-c", nick: "小明" });
  const n3 = m.assignFallbackNick({ sourceAccountId: "bot-1", fromUserId: "u-d" });
  assert.equal(n3, "成员3", "新成员取未报昵称者最大编号+1，已报昵称不占号");
});

test("记忆层: recallRecent 取最近 N 条并按时间序（旧→新）", () => {
  const m = new MemoryLayer();
  for (let i = 1; i <= 5; i++) {
    m.appendChat(msg({ text: `msg-${i}`, timestamp: `2026-08-26T0${i}:00:00.000Z` }));
  }
  const rows = m.recallRecent(3);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.text), ["msg-3", "msg-4", "msg-5"], "取最近 3 条，旧→新排序");
});

test("记忆层: searchPrecise 精确检索 chat_log + family_memory（支持 member 过滤）", () => {
  const m = new MemoryLayer();
  m.appendChat(msg({ text: "今天中午吃火锅", fromNick: "小明", timestamp: "2026-08-26T01:00:00.000Z" }));
  m.appendChat(msg({ text: "github 是什么", fromNick: "小李", timestamp: "2026-08-26T02:00:00.000Z" }));
  m.rememberFamily({ member: "小明", content: "小明过敏源：花生", kind: "fact" });
  const hits = m.searchPrecise("火锅");
  assert.ok(hits.length >= 1);
  assert.equal(hits[0]!.text, "今天中午吃火锅");
  // member 过滤（M1：只查小明的）
  const onlyXiaoming = m.searchPrecise("吃", { member: "小明" });
  assert.equal(onlyXiaoming.length, 1);
  assert.equal(onlyXiaoming[0]!.fromNick, "小明");
});

test("记忆层: searchSemantic top-K 按距离排序（坑② 向量转 BLOB）", () => {
  const m = new MemoryLayer({ embedDim: 4 });
  m.appendChat(msg({ text: "a", timestamp: "2026-08-26T01:00:00.000Z" }));
  m.appendChat(msg({ text: "b", timestamp: "2026-08-26T02:00:00.000Z" }));
  const a = m.recallRecent(10).find((r) => r.text === "a")!;
  const b = m.recallRecent(10).find((r) => r.text === "b")!;
  m.insertEmbedding(a.id, [0.1, 0.1, 0.1, 0.1]);
  m.insertEmbedding(b.id, [0.9, 0.9, 0.9, 0.9]);
  const hits = m.searchSemantic([0.2, 0.2, 0.2, 0.2], 2);
  assert.equal(hits.length, 2);
  assert.equal(hits[0]!.text, "a", "最近邻在前");
  assert.ok(hits[0]!.distance! <= hits[1]!.distance!);
  assert.equal(hits[0]!.matchType, "semantic");
});

test("记忆层: compactIfOverLimit 超限计数（M2 摘要归档占位 archived=0）", () => {
  const m = new MemoryLayer({ chatLogLimit: 3 });
  for (let i = 1; i <= 5; i++) {
    m.appendChat(msg({ timestamp: `2026-08-26T1${i}:00:00.000Z` }));
  }
  const r = m.compactIfOverLimit();
  assert.equal(r.overLimit, 2, "5 条超 3 条上限 → 超限 2");
  assert.equal(r.archived, 0, "真实 LLM 摘要归深化票 #7，占位返回 0");
});

test("记忆层: rememberFamily 写入家庭记忆（M1 成员标签 + 读取）", () => {
  const m = new MemoryLayer();
  const rec = m.rememberFamily({ member: "小明", content: "生日 6 月 1 日", kind: "fact" });
  assert.equal(rec.member, "小明");
  const hits = m.searchPrecise("生日");
  assert.equal(hits.some((h) => h.source === "family_memory" && h.text === "生日 6 月 1 日"), true);
});

test("记忆层: reminders 存查（remind 工具落点：创建/到点列表/标记触发）", () => {
  const m = new MemoryLayer();
  const rec = m.createReminder({ at: "2026-08-26T10:00:00.000Z", text: "吃药", visibleTo: JSON.stringify("self"), creatorMember: "小明" });
  assert.equal(rec.text, "吃药");
  const due = m.listDueReminders("2026-08-27T00:00:00.000Z");
  assert.equal(due.length, 1);
  assert.equal(due[0]!.id, rec.id);
  // 未到点不算到期
  assert.equal(m.listDueReminders("2026-08-26T09:00:00.000Z").length, 0);
  m.markReminderFired(rec.id);
  assert.equal(m.listDueReminders("2026-08-27T00:00:00.000Z").length, 0, "触发后不再重复到期");
});
test("记忆层(诊断): searchPrecise 也能召回 reminders（追问「你提醒了吗」时 LLM 有真实上下文）", () => {
  const m = new MemoryLayer();
  m.createReminder({ at: "2026-08-26T12:00:00.000Z", text: "吃午饭", visibleTo: JSON.stringify("self"), creatorMember: "u-1" });
  const hits = m.searchPrecise("吃午饭");
  const remindHits = hits.filter((h) => h.source === "reminders");
  assert.equal(remindHits.length, 1, "remind 内容可被 recall 检索到");
  assert.match(remindHits[0]!.text, /吃午饭/);
  assert.match(remindHits[0]!.text, /未触发/);
});

test("记忆层(诊断): creatorMember 不得用 NUL 分隔符（node:sqlite 截断）——JSON 编码往返无损", () => {
  const m = new MemoryLayer();
  // 旧方式（NUL 分隔）会被截断：{'bot-1\u0000u-1'} → 'bot-1'
  m.createReminder({ at: "2026-08-26T12:00:00.000Z", text: "t", visibleTo: JSON.stringify("self"), creatorMember: "bot-1\u0000u-1" });
  const bad = m.listReminders()[0]!;
  assert.notEqual(bad.creatorMember, "bot-1", "NUL 截断 bug 重现：不应丢失 userId 部分");
  // 新方式（JSON 数组）往返无损
  m.createReminder({ at: "2026-08-26T13:00:00.000Z", text: "t2", visibleTo: JSON.stringify("self"), creatorMember: JSON.stringify(["bot-1", "u-1"]) });
  const good = m.listReminders().find((r) => r.text === "t2")!;
  assert.equal(good.creatorMember, JSON.stringify(["bot-1", "u-1"]), "JSON 编码可完整存回");
});
