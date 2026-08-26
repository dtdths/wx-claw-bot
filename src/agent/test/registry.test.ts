/**
 * 三来源工具注册表 seam 测试（M6）：注册/注销/list/调用、builtin/skills 目录扫描
 * （测试内建临时工具目录注入扫描根）、MCP stdio 装载（假 MCP server 子进程）、权限双层判定。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { ToolRegistry, checkPermission, UnknownToolError, PermissionDeniedError } from "../src/registry.ts";
import type { ToolContract } from "@wx-claw-bot/contracts";

function makeTool(over: Partial<ToolContract> = {}): ToolContract {
  return {
    name: "t",
    describe: "d",
    inputSchema: { type: "object" },
    invoke: (input) => `got:${JSON.stringify(input)}`,
    ...over,
  };
}

const M1 = { sourceAccountId: "bot-1", fromUserId: "u-1" };
const M2 = { sourceAccountId: "bot-1", fromUserId: "u-2" };

const FAKE_SERVER_SRC = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const logPath = process.argv[2];
const rl = createInterface({ input: process.stdin });
function reply(msg, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
}
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  appendFileSync(logPath, (msg.method ?? "response") + "\\n");
  if (msg.method === "initialize") {
    reply(msg, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake-mcp", version: "1.0.0" } });
  } else if (msg.method === "tools/list") {
    reply(msg, { tools: [{ name: "fake_echo", description: "回显工具", inputSchema: { type: "object" } }] });
  } else if (msg.method === "tools/call") {
    const text = msg.params && msg.params.arguments && msg.params.arguments.text ? msg.params.arguments.text : "";
    reply(msg, { content: [{ type: "text", text: "echo:" + text }] });
  }
});
`;

function writeFakeServer(t: TestContext): { dir: string; scriptPath: string; logPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "wx-claw-registry-"));
  const scriptPath = join(dir, "fake-mcp-server.mjs");
  const logPath = join(dir, "calls.log");
  writeFileSync(scriptPath, FAKE_SERVER_SRC);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, scriptPath, logPath };
}

test("注册表: register/list/toToolsArray 注册与 MCP 同构导出", () => {
  const reg = new ToolRegistry();
  reg.register(makeTool({ name: "a", describe: "工具A", inputSchema: { type: "object", properties: { x: { type: "string" } } } }));
  reg.register(makeTool({ name: "b" }));
  assert.equal(reg.list().length, 2);
  const arr = reg.toToolsArray();
  assert.deepEqual(arr[0], {
    type: "function",
    function: { name: "a", description: "工具A", parameters: { type: "object", properties: { x: { type: "string" } } } },
  });
});

test("注册表: unregister 注销后不可调用", async () => {
  const reg = new ToolRegistry();
  reg.register(makeTool({ name: "a" }));
  assert.equal(reg.unregister("a"), true);
  assert.equal(reg.unregister("a"), false);
  assert.equal(reg.list().length, 0);
  await assert.rejects(() => reg.call("a", {}), UnknownToolError);
});

test("注册表: call 按 name 分发输入", async () => {
  const reg = new ToolRegistry();
  reg.register(makeTool({ name: "echo", invoke: (input) => ({ echo: input }) }));
  assert.deepEqual(await reg.call("echo", { a: 1 }), { echo: { a: 1 } });
  await assert.rejects(() => reg.call("nope", {}), UnknownToolError);
});

test("注册表: call 受成员白名单约束 → 拒绝抛 PermissionDeniedError", async () => {
  const reg = new ToolRegistry();
  reg.register(makeTool({ name: "secret", permission: { members: [M1] } }));
  await assert.rejects(
    () => reg.call("secret", {}, { memberId: M2 }),
    (err: unknown) => {
      assert.ok(err instanceof PermissionDeniedError);
      assert.match((err as PermissionDeniedError).message, /白名单|成员/);
      return true;
    },
  );
  const ok = await reg.call("secret", {}, { memberId: M1 });
  assert.deepEqual(ok, "got:{}");
});

test("权限: 来源信任层——mcp 默认拒绝、显式放行（M6），builtin 默认信任", () => {
  const untrusted = makeTool({ permission: { members: "all" } }); // mcpTrusted 缺省 false
  assert.equal(checkPermission(untrusted, { source: "mcp" }).allowed, false, "mcp 默认谨慎");
  assert.equal(checkPermission(untrusted, { source: "mcp" }).reason!.length > 0, true, "拒绝带原因");
  const trusted = makeTool({ permission: { mcpTrusted: true } });
  assert.equal(checkPermission(trusted, { source: "mcp" }).allowed, true, "显式放行");
  assert.equal(checkPermission(untrusted, { source: "builtin" }).allowed, true, "builtin 默认信任");
  assert.equal(checkPermission(untrusted, { source: "skills" }).allowed, true, "skills 项目内默认信");
});

test("权限: call() 自动携带注册来源，mcp 工具调用期双闸复核可达（M6 来源信任）", async () => {
  const reg = new ToolRegistry();
  // mcp 来源注册：未信任契约 → 调用期复核拒绝
  reg.register(makeTool({ name: "mcp_untrusted", invoke: () => "x" }), "mcp");
  await assert.rejects(
    () => reg.call("mcp_untrusted", {}),
    PermissionDeniedError,
    "mcp 来源未信任（permission.mcpTrusted 缺省 false）→ 调用期拒绝",
  );
  // 显式信任 → 放行
  reg.register(makeTool({ name: "mcp_trusted", permission: { mcpTrusted: true }, invoke: () => "ok" }), "mcp");
  assert.equal(await reg.call("mcp_trusted", {}), "ok");
});

test("权限: 成员权限层——all / family / 白名单（M4 默认 all）", () => {
  const familyIds = [M1, M2];
  assert.equal(checkPermission(makeTool(), { memberId: M1 }).allowed, true, "permission 缺省 = 全部成员可调");
  assert.equal(checkPermission(makeTool({ permission: { members: "family" } }), { memberId: M1, familyIds }).allowed, true);
  assert.equal(
    checkPermission(makeTool({ permission: { members: "family" } }), { memberId: { sourceAccountId: "bot-9", fromUserId: "u-9" }, familyIds }).allowed,
    false,
  );
  assert.equal(checkPermission(makeTool({ permission: { members: "family" } }), { familyIds }).allowed, false, "memberId 缺失拒绝");
  assert.equal(checkPermission(makeTool({ permission: { members: [M1] } }), { memberId: M2 }).allowed, false);
  assert.equal(checkPermission(makeTool({ permission: { members: [M1] } }), { memberId: M1 }).allowed, true);
});

test("扫描: builtin 目录扫描注册（createTool(deps) 单形态，M6 纪律②），非目录忽略", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wx-claw-btools-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "fixture_echo"));
  writeFileSync(
    join(dir, "fixture_echo/index.ts"),
    'export function createTool() { return { name: "fixture_echo", describe: "回声", inputSchema: { type: "object" }, invoke: (input) => "echo:" + JSON.stringify(input) }; }\n',
  );
  mkdirSync(join(dir, "fixture_sum"));
  writeFileSync(
    join(dir, "fixture_sum/index.ts"),
    `export function createTool(deps) { return { name: "fixture_sum", describe: "求和", inputSchema: { type: "object" }, invoke: (input) => ({ sum: (input.a ?? 0) + (input.b ?? 0), hasMem: Boolean(deps.memory) }) }; }\n`,
  );
  writeFileSync(join(dir, "not-a-dir"), "");
  const reg = new ToolRegistry();
  const r = await reg.loadBuiltin({ root: dir, deps: { memory: {} as never } });
  assert.deepEqual(r.registered, ["fixture_echo", "fixture_sum"]);
  assert.equal(reg.list().length, 2);
  assert.equal(await reg.call("fixture_echo", { x: 1 }), 'echo:{"x":1}');
  assert.deepEqual(await reg.call("fixture_sum", { a: 2, b: 3 }), { sum: 5, hasMem: true }, "createTool 收到注入的 deps（M6 ②）");
});

test("扫描: skills 目录同构扫描（需 SKILL.md，缺手册跳过）", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wx-claw-skills-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "good"));
  writeFileSync(join(dir, "good/SKILL.md"), "# good skill\n");
  writeFileSync(join(dir, "good/index.ts"), 'export function createTool() { return { name: "skill_hello", describe: "问候", inputSchema: { type: "object" }, invoke: () => "hi" }; }\n');
  mkdirSync(join(dir, "orphan"));
  writeFileSync(join(dir, "orphan/index.ts"), 'export function createTool() { return { name: "skill_orphan", describe: "无手册", inputSchema: { type: "object" }, invoke: () => "x" }; }\n');
  const reg = new ToolRegistry();
  const r = await reg.loadSkills({ root: dir });
  assert.deepEqual(r.registered, ["skill_hello"]);
  assert.equal(r.skipped.length, 1);
  assert.ok(r.skipped[0]!.includes("SKILL.md"));
});

test("MCP: loadMcp trusted 服务器 → 握手 + 逐工具代理注册（fake 子进程）", async (t) => {
  const { scriptPath, logPath } = writeFakeServer(t);
  const reg = new ToolRegistry();
  t.after(() => reg.close());
  const r = await reg.loadMcp({
    servers: { fake: { command: process.execPath, args: [scriptPath, logPath], trusted: true } },
  });
  assert.deepEqual(r.registered, ["fake:fake_echo"]);
  assert.equal(reg.list().length, 1);
  assert.deepEqual(await reg.call("fake_echo", { text: "hi" }), { content: [{ type: "text", text: "echo:hi" }] });
  const calls = readFileSync(logPath, "utf8").trim().split("\n");
  assert.ok(calls.includes("tools/call"), "tools/call 代理确实发生");
});

test("MCP: loadMcp 未 trust 服务器 → 默认谨慎不连接不注册（M6）", async () => {
  const reg = new ToolRegistry();
  const r = await reg.loadMcp({
    servers: { secret: { command: "/nonexistent/bin-xyz-404" } }, // trusted 缺省 false：不应被 spawn
  });
  assert.deepEqual(r.registered, []);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0]!, /未信任|trust/i);
  assert.equal(reg.list().length, 0);
});