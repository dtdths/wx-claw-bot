/**
 * wx-claw-bot 共享类型契约——类型唯一事实源（ADR-0004 L1）。
 * 只放跨层共享的领域类型；实现细节归各包内部。
 */

/**
 * 成员身份键（ADR-0002 附录）：`(sourceAccountId, fromUserId)` 二元组。
 * - 不变性：一个账号的 inbound 只来自其绑定者本人 → 同一账号内 fromUserId 恒定。
 * - fromUserId 是协议内部不透明 ID：仅作键，不做语义假设。
 */
export interface MemberId {
  sourceAccountId: string;
  fromUserId: string;
}

/**
 * R2 可见性受众：可见集合**含发起者本人**。
 * - `'self'`：缺省 = 仅发起者（fail-safe），由 agent 展开为发起者的 MemberId。
 * - `MemberId[]`：显式 id 列表（不用群昵称，协议 id 才是契约身份）。
 */
export type Audience = "self" | MemberId[];

/**
 * 消息对象（ADR-0001 D3，agent 可见形态）。
 * - `sessionKey`：不透明小票；`context_token` 留在 ilink 层按「账号+用户」映射（P5）。
 * - `fromNick`：记忆层昵称（映射在 agent），协议无昵称字段（#5 复核）。
 */
export interface MessageEvent {
  sourceAccountId: string; // 哪个 bot 账号收的
  fromNick: string; // 记忆层昵称（映射在 agent）
  fromUserId: string; // 协议原始 ID
  text: string;
  type: string; // 消息类型（含 voice 转写文本等）
  timestamp: string;
  sessionKey: string; // 不透明小票
}

/** 账号视图（D11 accounts() 返回，agent 可见；boundUser 为空 = 尚未预热/绑定者未知） */
export interface AccountView {
  accountId: string;
  nick: string;
  online: boolean;
  boundUser: string | null;
}

/** D4 最小错误码集——ilink 层 */
export type IlinkErrorCode =
  | "session-expired"
  | "not-logged-in"
  | "send-failed"
  | "rate-limited";

/** D11 outbound send() 返回值：成败体现在返回值/异常（P1/P2 语义收进 ilink） */
export type SendResult =
  | { ok: true }
  | { ok: false; error: IlinkErrorCode; /** 诊断细节（服务端 ret/errmsg 等；仅增强诊断，不改错误码语义） */ detail?: string };

/** D2 inbound 事件订阅 */
export type IlinkEvent =
  | { kind: "message"; event: MessageEvent }
  | { kind: "scan-state"; accountId: string; state: string; detail?: string }
  | { kind: "session-expired"; accountId: string }
  | { kind: "notice"; accountId: string; text: string };

/** D2 inbound：事件订阅 handler */
export type IlinkEventHandler = (payload: IlinkEvent) => void;

/** D11 Ilink 接口（agent 可见的链接层门面；实现细节归 src/ilink） */
export interface Ilink {
  accounts(): Promise<AccountView[]>;
  /** 触发扫码登录；扫码期间 UI 经注入的 UIAdapter 呈现 */
  login(nick: string): Promise<LoginHandle>;
  logout(accountId: string): Promise<void>;
  send(
    accountId: string,
    toUserId: string,
    text: string,
    sessionKey: string,
  ): Promise<SendResult>;
  on(event: IlinkEvent["kind"], handler: IlinkEventHandler): void;
}

/** D11 login() 返回句柄：登录流程已启动，等待其结束（扫码确认/失败/超时） */
export interface LoginHandle {
  accountId: string;
  done: Promise<{ ok: true; accountId: string } | { ok: false; error: IlinkErrorCode | "login-timeout" }>;
}

/**
 * M6 权限双层 · 成员权限：谁能调用该工具（M4「默认家庭成员均可调用」）。
 * - `'all'`（缺省）：全部成员（含未绑定用户？否——调用方须是已识别成员）均可调用。
 * - `'family'`：仅已绑定家庭成员（member_profiles 中有画像）可调用。
 * - `MemberId[]`：仅显式列出的成员可调用。
 */
export type ToolMemberScope = "all" | "family" | MemberId[];

/**
 * M6 权限双层 · 工具权限声明：
 * - `mcpTrusted`：来源信任（mcp 来源默认谨慎——未显式 trust 的工具不注册/不可调；
 *   builtin/skills 来源默认信任，可忽略该字段）。
 * - `members`：成员权限（M4 原有），缺省 `'all'`。
 */
export interface ToolPermission {
  mcpTrusted?: boolean;
  members?: ToolMemberScope;
}

/**
 * M6 统一工具契约（契约即外契约：inputSchema 与 MCP tool schema 同构，
 * 拆 MCP server 仅需 ~20 行 adapter）。
 * - 注册表对 LLM 只暴露一个 tools 数组（toToolsArray → MCP 同构 `{type:"function",...}`）。
 * - 实现侧注意：builtin 按「待拆独立单元」组织，工具不碰 agent 全局状态，
 *   所需能力（记忆/定时器/ilink/fetch）经 deps 注入（M6 纪律②）。
 */
export interface ToolContract<Input = unknown> {
  name: string;
  describe: string;
  /** JSON Schema 同构的入参声明（MCP tools/list 的 inputSchema 语义） */
  inputSchema: Record<string, unknown>;
  invoke(input: Input): Promise<unknown> | unknown;
  permission?: ToolPermission;
}
