/**
 * 三来源统一工具注册表（M6，ADR-0003）：
 * - 统一契约 ToolContract（复用 contracts；inputSchema 与 MCP tool schema 同构）；
 * - 来源：builtin/（src/tools/builtin/<name>/index.ts）、skills/（src/tools/skills/<name>/SKILL.md+index.ts）、
 *   mcp/（mcp.config.json → stdio 子进程 JSON-RPC，工具经 tools/call 代理）；
 * - 权限双层（M6）：来源信任（builtin/skills 默认信任；mcp 默认谨慎——仅 trusted 服务器连接注册）
 *   + 成员权限（members: all | family | MemberId[]，纯函数 checkPermission）。
 * - 启动扫描，无热加载（M6 动态性）。
 */
import { readdirSync, existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import type { MemberId, ToolContract } from "@wx-claw-bot/contracts";
import type { LlmTool } from "./llm.ts";
import { McpStdioClient } from "./mcp-client.ts";
import type { McpConfig } from "./mcp-client.ts";
import type { ToolDeps } from "./tools/deps.ts";

export type ToolSource = "builtin" | "skills" | "mcp";

export const BUILTIN_SCAN_ROOT = new URL("./tools/builtin/", import.meta.url);
export const SKILLS_SCAN_ROOT = new URL("./tools/skills/", import.meta.url);

export interface CallContext {
  memberId?: MemberId;
  /** 家族名单（member_profiles 全集）；memberId 需在名单内才过 family 级权限 */
  familyIds?: MemberId[];
  source?: ToolSource;
}

export class UnknownToolError extends Error {
  readonly toolName: string;

  constructor(toolName: string) {
    super(`未知工具: ${toolName}`);
    this.name = "UnknownToolError";
    this.toolName = toolName;
  }
}

export class PermissionDeniedError extends Error {
  readonly toolName: string;

  constructor(toolName: string, reason: string) {
    super(`工具 ${toolName} 权限拒绝：${reason}`);
    this.name = "PermissionDeniedError";
    this.toolName = toolName;
  }
}

// ---- 权限双层（纯函数） ----

export interface PermissionCheckContext {
  source?: ToolSource;
  memberId?: MemberId;
  familyIds?: MemberId[];
}

export interface PermissionDecision {
  allowed: boolean;
  reason?: string;
}

function sameMember(a: MemberId, b: MemberId): boolean {
  return a.sourceAccountId === b.sourceAccountId && a.fromUserId === b.fromUserId;
}

/**
 * M6 权限双层判定（纯函数）：
 * 1. 来源信任层：mcp 来源默认谨慎——permission.mcpTrusted 缺省 false → 拒绝（builtin/skills 不看此标记）。
 * 2. 成员权限层：members 缺省 'all'（M4「默认家庭成员均可调用」）；family 需在 familyIds 内；白名单逐条匹配。
 */
export function checkPermission(tool: ToolContract, opts: PermissionCheckContext = {}): PermissionDecision {
  const perm = tool.permission;
  if (opts.source === "mcp" && !(perm?.mcpTrusted === true)) {
    return { allowed: false, reason: "mcp 来源未信任（permission.mcpTrusted=false，M6 默认谨慎）" };
  }
  const members = perm?.members ?? "all";
  if (members === "all") return { allowed: true };
  if (members === "family") {
    if (!opts.memberId || !opts.familyIds) {
      return { allowed: false, reason: "member 未识别为已绑定家庭成员（需 memberId + familyIds）" };
    }
    return opts.familyIds.some((m) => sameMember(m, opts.memberId!))
      ? { allowed: true }
      : { allowed: false, reason: "member 不在家庭名单（member_profiles）" };
  }
  if (!opts.memberId) return { allowed: false, reason: "member 未提供（白名单工具要求显式成员）" };
  return members.some((m) => sameMember(m, opts.memberId!))
    ? { allowed: true }
    : { allowed: false, reason: "member 不在工具白名单" };
}

export interface BuiltinModuleShape {
  /**
   * 工具工厂（M6 纪律②：deps 运行时注入——工具不静态持有 agent 状态）。
   * 单形态：所有 builtin/skills 工具统一 createTool(deps)；无依赖工具忽略 deps 即可。
   */
  createTool: (deps: ToolDeps) => ToolContract;
}

export interface ScanResult {
  registered: string[];
  skipped: string[];
}

export interface LoadMcpResult extends ScanResult {}

// ---- 注册表 ----

export class ToolRegistry {
  private readonly tools = new Map<string, ToolContract>();
  private readonly sources = new Map<string, ToolSource>();
  private readonly mcpClients: McpStdioClient[] = [];

  register(tool: ToolContract, source: ToolSource = "builtin"): void {
    this.tools.set(tool.name, tool);
    this.sources.set(tool.name, source);
  }

  unregister(name: string): boolean {
    return this.tools.delete(name) && this.sources.delete(name);
  }

  list(): ToolContract[] {
    return [...this.tools.values()];
  }

  get(name: string): ToolContract | undefined {
    return this.tools.get(name);
  }

  /** 对 LLM 只暴露一个 tools 数组（M6）：MCP tool schema 同构 {type:"function",...} */
  toToolsArray(): LlmTool[] {
    return [...this.tools.values()].map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.describe, parameters: tool.inputSchema },
    }));
  }

  async call(name: string, input: unknown, ctx: CallContext = {}): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) throw new UnknownToolError(name);
    const permCtx: PermissionCheckContext = {};
    // 真实来源（注册时记录）：mcp 工具在调用期也走来源信任复核（双闸，M6）
    const source = this.sources.get(name);
    if (source !== undefined) permCtx.source = source;
    if (ctx.memberId !== undefined) permCtx.memberId = ctx.memberId;
    if (ctx.familyIds !== undefined) permCtx.familyIds = ctx.familyIds;
    const decision = checkPermission(tool, permCtx);
    if (!decision.allowed) throw new PermissionDeniedError(name, decision.reason ?? "");
    return tool.invoke(input);
  }

  // ---- 装载 ----

  /** builtin 扫描（M6：按目录扫描注册；每工具 index.ts 导出 manifest 或 createTool(deps)） */
  async loadBuiltin(opts: { root?: string | URL; deps?: ToolDeps } = {}): Promise<ScanResult> {
    return this.scanDir(opts.root ?? BUILTIN_SCAN_ROOT, "builtin", opts.deps);
  }

  /** skills 扫描：与 builtin 同机制，仅来源标记不同；需 SKILL.md 手册（加能力=丢个目录，重启生效） */
  async loadSkills(opts: { root?: string | URL; deps?: ToolDeps } = {}): Promise<ScanResult> {
    return this.scanDir(opts.root ?? SKILLS_SCAN_ROOT, "skills", opts.deps, "SKILL.md");
  }

  private async scanDir(root: string | URL, source: ToolSource, deps?: ToolDeps, requireMarker?: string): Promise<ScanResult> {
    // 目录 URL 必须带尾斜杠，否则 new URL(子路径) 会吞掉最后一段（mkdtempSync 路径无尾斜杠）；
    // readdirSync 等 fs API 收 URL 对象，不能传 file:// 字符串
    const base = typeof root === "string" ? pathToFileURL(root) : root;
    const rootUrl = base.href.endsWith("/") ? base : new URL(`${base.href}/`);
    const result: ScanResult = { registered: [], skipped: [] };
    let entries;
    try {
      entries = readdirSync(rootUrl, { withFileTypes: true });
    } catch {
      return result; // 扫描根不存在 → 空（生产首次无技能目录）
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirUrl = new URL(`${entry.name}/`, rootUrl);
      if (requireMarker && !existsSync(new URL(requireMarker, dirUrl))) {
        result.skipped.push(`${entry.name}（缺 ${requireMarker} 手册）`);
        continue;
      }
      const mod = (await import(new URL("index.ts", dirUrl).href)) as BuiltinModuleShape;
      const tool = mod.createTool(deps ?? {});
      if (!tool || typeof tool.name !== "string" || typeof tool.invoke !== "function") {
        result.skipped.push(`${entry.name}（无 createTool 导出）`);
        continue;
      }
      this.register(tool, source);
      result.registered.push(tool.name);
    }
    return result;
  }

  /**
   * MCP 装载（M6）：stdio 客户端首版；streamable HTTP 留位不实现。
   * 来源信任：仅 trusted 的服务器连接 → tools/list → 逐工具注册（tools/call 代理）；
   * 未 trust → 不连接、不注册（mcp 默认谨慎）。
   */
  async loadMcp(config: McpConfig, _opts: { logger?: Pick<Console, "error"> } = {}): Promise<LoadMcpResult> {
    const result: LoadMcpResult = { registered: [], skipped: [] };
    for (const [serverName, serverCfg] of Object.entries(config.servers ?? {})) {
      if (!(serverCfg.trusted === true)) {
        result.skipped.push(`${serverName}（未信任，mcp 默认谨慎——M6 来源信任）`);
        continue;
      }
      const client = new McpStdioClient(serverName, serverCfg);
      try {
        await client.initialize();
        const tools = await client.listTools();
        this.mcpClients.push(client);
        for (const t of tools) {
          if (this.tools.has(t.name)) {
            result.skipped.push(`${serverName}:${t.name}（与既有工具重名，跳过）`);
            continue;
          }
          const contract: ToolContract = {
            name: t.name,
            describe: t.description ?? `MCP 工具（来源 ${serverName}）`,
            inputSchema: t.inputSchema,
            invoke: (input) => client.callTool(t.name, input),
            permission: { mcpTrusted: true, members: "all" },
          };
          this.register(contract, "mcp");
          result.registered.push(`${serverName}:${t.name}`);
        }
      } catch (err) {
        client.close();
        result.skipped.push(`${serverName}（连接失败: ${String(err)}）`);
      }
    }
    return result;
  }

  /** 关闭全部 MCP 子进程（无热加载 M6；进程生命周期内常驻） */
  close(): void {
    for (const c of this.mcpClients) c.close();
    this.mcpClients.length = 0;
  }
}