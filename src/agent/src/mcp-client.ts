/**
 * MCP stdio 客户端（M6：stdio 本地子进程首版必做；streamable HTTP 留位、二版按需）。
 * JSON-RPC 2.0 over stdio：换行分隔 JSON；initialize → notifications/initialized → tools/list → tools/call。
 * 我们是 MCP 客户端，不违背 #2 D9「不架 HTTP 服务器」。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
const DEFAULT_REQUEST_TIMEOUT_MS = 5_000;

export interface McpServerConfig {
  command: string;
  args?: string[];
  /** M6 权限双层·来源信任：mcp 默认谨慎——false 的工具不注册/不可调 */
  trusted?: boolean;
}

/** mcp.config.json（或 env MCP_CONFIG_FILE）形状：{ servers: { name: { command, args?, trusted? } } } */
export interface McpConfig {
  servers: Record<string, McpServerConfig>;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface McpInitializeResult {
  protocolVersion?: string;
  capabilities?: Record<string, unknown>;
  serverInfo?: { name?: string; version?: string };
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** 读配置：env MCP_CONFIG_FILE 或默认路径 mcp.config.json（CWD）；缺失/坏 JSON → 空配置 */
export function loadMcpConfig(
  filePath?: string,
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
): McpConfig {
  const path = filePath ?? env.MCP_CONFIG_FILE ?? "mcp.config.json";
  try {
    return JSON.parse(readFileSync(path, "utf8")) as McpConfig;
  } catch {
    return { servers: {} };
  }
}

export interface McpStdioClientOptions {
  requestTimeoutMs?: number;
  logger?: Pick<Console, "error">;
}

export class McpStdioClient {
  private readonly serverName: string;
  private readonly config: McpServerConfig;
  private readonly requestTimeoutMs: number;
  private readonly logger: Pick<Console, "error">;
  private proc: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private procError: Error | null = null;
  private closed = false;

  constructor(serverName: string, config: McpServerConfig, opts: McpStdioClientOptions = {}) {
    this.serverName = serverName;
    this.config = config;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.logger = opts.logger ?? console;
    this.proc = spawn(config.command, config.args ?? [], { stdio: ["pipe", "pipe", "pipe"] });
    const rl = createInterface({ input: this.proc.stdout! });
    rl.on("line", (line) => this.onLine(line));
    this.proc.on("error", (err) => {
      this.procError = err;
      this.failAll(`MCP 进程启动失败: ${err.message}`);
    });
    // 流级错误监听：子进程死亡等不会造成未捕获异常崩掉主进程（review 修正）
    this.proc.on("exit", (code, signal) => {
      if (this.closed) return;
      const msg = `MCP 进程退出(code=${code}, signal=${signal ?? "none"})`;
      this.logger.error(`[mcp:${serverName}] ${msg}`);
      this.failAll(msg);
    });
    this.proc.stdout?.on("error", (err) => this.logger.error(`[mcp:${serverName}] stdout error: ${err.message}`));
    this.proc.stderr?.on("error", (err) => this.logger.error(`[mcp:${serverName}] stderr error: ${err.message}`));
    this.proc.stderr?.on("data", (chunk) => {
      this.logger.error(`[mcp:${serverName}] stderr:`, String(chunk).trimEnd());
    });
  }

  private onLine(line: string): void {
    let msg: { id?: number | string; error?: { code?: string; message?: string }; result?: unknown };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return; // 非 JSON 行（如 banner）忽略
    }
    const id = msg.id;
    if (id !== undefined && this.pending.has(id as number)) {
      const p = this.pending.get(id as number)!;
      this.pending.delete(id as number);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`MCP ${msg.error.code ?? ""} ${msg.error.message ?? "rpc error"}`));
      else p.resolve(msg.result);
    }
    // 无 id 的 notification（如 progress）忽略
  }

  private request(method: string, params?: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("MCP 客户端已关闭"));
    if (this.procError) return Promise.reject(this.procError);
    const id = this.nextId++;
    const payload: Record<string, unknown> = { jsonrpc: "2.0", id, method };
    if (params !== undefined) payload.params = params;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP 请求超时（>${this.requestTimeoutMs}ms）: ${method}`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin?.write(JSON.stringify(payload) + "\n");
    });
  }

  private failAll(message: string): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(message));
    }
    this.pending.clear();
  }

  async initialize(): Promise<McpInitializeResult> {
    const result = (await this.request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "wx-claw-bot-agent", version: "0.1.0" },
    })) as McpInitializeResult;
    // MCP 规范：initialize 响应后须回 notifications/initialized（无 id 通知）
    this.proc.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n");
    return result;
  }

  async listTools(): Promise<McpTool[]> {
    const result = (await this.request("tools/list", {})) as { tools?: Array<{ name?: string; description?: string; inputSchema?: Record<string, unknown> }> };
    return (result.tools ?? []).map((t) => {
      const tool: McpTool = { name: t.name ?? "(unnamed)", inputSchema: t.inputSchema ?? {} };
      if (t.description !== undefined) tool.description = t.description;
      return tool;
    });
  }

  async callTool(name: string, input: unknown): Promise<unknown> {
    return this.request("tools/call", { name, arguments: input });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll("MCP 客户端已关闭");
    this.proc.kill();
  }
}