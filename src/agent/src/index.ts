/**
 * @wx-claw-bot/agent 公共 API（ADR-0001 D1/D9/D11、ADR-0002、ADR-0003）。
 * Agent 本体：共享记忆（SQLite + sqlite-vec，D7/M1/M2）、LLM_PROVIDER（D9/M3）、
 * 三来源工具注册表（M6）、多用户识别（D1 边界原则 b）。
 */
export {
  Agent,
  createAgent,
  DEFAULT_ONBOARDING_TEXT,
  DEFAULT_CONTEXT_SIZE,
  DEFAULT_PRIVATE_PREFIXES,
  determineAudience,
  parseNamedAudience,
  parseNickCommand,
} from "./agent-core.ts";
export type { AgentConfig, AudienceDecision, CreateAgentOptions } from "./agent-core.ts";

export { MemoryLayer, META_EMBED_DIM, META_EMBED_MODEL } from "./memory.ts";
export type {
  ChatLogRecord,
  FamilyMemoryRecord,
  MemberProfile,
  MemoryOptions,
  RecallHit,
  ReminderRecord,
} from "./memory.ts";

export { createLLMProvider, LLMError, LLMTimeoutError } from "./llm.ts";
export type { ChatMessage, ChatRole, CreateLLMOptions, LLMProvider, LLMResponse, LlmTool, ToolCall } from "./llm.ts";

export {
  BUILTIN_SCAN_ROOT,
  checkPermission,
  PermissionDeniedError,
  SKILLS_SCAN_ROOT,
  ToolRegistry,
  UnknownToolError,
} from "./registry.ts";
export type {
  CallContext,
  LoadMcpResult,
  PermissionCheckContext,
  PermissionDecision,
  ScanResult,
  ToolSource,
} from "./registry.ts";

export { loadMcpConfig, McpStdioClient, MCP_PROTOCOL_VERSION } from "./mcp-client.ts";
export type { McpConfig, McpInitializeResult, McpServerConfig, McpTool } from "./mcp-client.ts";

export type { SearchDeps, TimerDeps, ToolDeps, WebSearchResult } from "./tools/deps.ts";

export { createTool as createRemindTool, fireDueReminders, scheduleRemind } from "./tools/builtin/remind/index.ts";
export type { RemindInput, RemindResult } from "./tools/builtin/remind/index.ts";
export { createTool as createRecallTool, recall } from "./tools/builtin/recall/index.ts";
export type { RecallInput, RecallResult } from "./tools/builtin/recall/index.ts";
export {
  createTool as createWebSearchTool,
  deepseekResponsesSearch,
  invokeWebSearch,
  parseResponsesOutput,
} from "./tools/builtin/websearch/index.ts";
export type { DeepSeekResponsesOptions, WebSearchInput, WebSearchOutput } from "./tools/builtin/websearch/index.ts";
export { createTool as createInviteMemberTool, inviteMember } from "./tools/builtin/invite_member/index.ts";
export type { InviteMemberResult } from "./tools/builtin/invite_member/index.ts";