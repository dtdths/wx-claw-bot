/**
 * MCP stdio 客户端 seam 测试：用假的 MCP server 子进程（测试内写短 .mjs）验证
 * JSON-RPC 握手顺序（initialize → notifications/initialized → tools/list → tools/call）与代理结果。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { McpStdioClient } from "../src/mcp-client.ts";

/** 假 MCP server：逐行读 stdin JSON-RPC，回 initialize/tools.list/tools.call 并把每个 method 追加进日志 */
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
    reply(msg, { tools: [{ name: "fake_echo", description: "回显工具", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] });
  } else if (msg.method === "tools/call") {
    const text = msg.params && msg.params.arguments && msg.params.arguments.text ? msg.params.arguments.text : "";
    reply(msg, { content: [{ type: "text", text: "echo:" + text }] });
  }
});
`;

function writeFakeServer(t: TestContext): { dir: string; scriptPath: string; logPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "wx-claw-mcp-"));
  const scriptPath = join(dir, "fake-mcp-server.mjs");
  const logPath = join(dir, "calls.log");
  writeFileSync(scriptPath, FAKE_SERVER_SRC);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, scriptPath, logPath };
}

test("mcp 客户端: 握手顺序 initialize→initialized→tools/list→tools/call + 代理结果", async (t) => {
  const { scriptPath, logPath } = writeFakeServer(t);
  const client = new McpStdioClient("fake", { command: process.execPath, args: [scriptPath, logPath] });
  t.after(() => client.close());
  const info = await client.initialize();
  assert.equal(info.serverInfo?.name, "fake-mcp");
  const tools = await client.listTools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0]!.name, "fake_echo");
  const r = await client.callTool("fake_echo", { text: "hi" });
  assert.deepEqual(r, { content: [{ type: "text", text: "echo:hi" }] });
  const calls = readFileSync(logPath, "utf8").trim().split("\n");
  assert.deepEqual(calls, ["initialize", "notifications/initialized", "tools/list", "tools/call"], "JSON-RPC 握手顺序");
});

test("mcp 客户端: 服务器不响应 → 超时报错", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wx-claw-mcp-"));
  const silentPath = join(dir, "silent.mjs");
  writeFileSync(silentPath, `import { createInterface } from "node:readline";\ncreateInterface({ input: process.stdin });\n`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const client = new McpStdioClient("silent", { command: process.execPath, args: [silentPath] }, { requestTimeoutMs: 300 });
  t.after(() => client.close());
  await assert.rejects(() => client.initialize(), /超时/);
});

test("mcp 客户端: 启动命令不存在 → 请求报错", async () => {
  const client = new McpStdioClient("nope", { command: "/nonexistent/binary-xyz-404" });
  await assert.rejects(() => client.initialize(), /启动失败|spawn|ENOENT|Unknown system error/);
});