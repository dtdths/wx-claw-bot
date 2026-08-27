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