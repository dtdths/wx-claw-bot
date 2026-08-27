/**
 * Agent 编排（D6/R6 七步；ADR-0001/0002/0003）：
 * 1. ilink.on('message') → 2. memory.appendChat（幂等，R6 组合键）→ 3. 受众轻规则
 * （私密前缀表 / 显式点名「私发给X,Y」/ 默认全员；不烧 token）→ 4. 需回话才过 LLM
 * （公→公 / 私→私 R3）→ 5. 出站 send（withoutSender / expandAudience 取自 contracts）→
 * 6. 首条绑定引导 R5 → 7. 幂等收尾（去重每条只处理一次）。
 * 多用户识别（D1 边界原则 b）：ilink 只传 (sourceAccountId, fromUserId)，映射在 agent。
 */
import { expandAudience, withoutSender } from "@wx-claw-bot/contracts";
import type { Audience, Ilink, IlinkEvent, MemberId, MessageEvent } from "@wx-claw-bot/contracts";
import type { LLMProvider, ChatMessage } from "./llm.ts";
import { MemoryLayer, type ReminderRecord } from "./memory.ts";
import { ToolRegistry, BUILTIN_SCAN_ROOT } from "./registry.ts";
import { loadMcpConfig } from "./mcp-client.ts";
import type { ToolDeps } from "./tools/deps.ts";

export interface AgentConfig {
  /** 私密前缀表（R6 第5步：命中 → 只回提问人）；缺省 ["问Agent","悄悄Agent","@Agent"] */
  privatePrefixes?: string[];
  /** R5 首绑引导文案（v1 固定文案走配置） */
  onboardingText?: string;
  /** 是否装载 MCP（启动扫描，无热加载 M6）；缺省 true（无配置文件时为空操作） */
  loadMcp?: boolean;
  /** 回话时注入的最近记忆条数（方案 A；缺省 20——连续追问的上下文窗口） */
  contextSize?: number;
}

export const DEFAULT_PRIVATE_PREFIXES = ["问Agent", "悄悄Agent", "@Agent"] as const;
export const DEFAULT_ONBOARDING_TEXT = "欢迎加入家庭中继！先告诉我你想设置的群昵称吧，这样我才能认识你哟～";
export const DEFAULT_CONTEXT_SIZE = 20;

export interface CreateAgentOptions {
  ilink: Ilink;
  memory: MemoryLayer;
  llm: LLMProvider;
  registry?: ToolRegistry;
  config?: AgentConfig;
  /** 工具依赖注入（M6 ②）：search/embed/getInviteQr/timer 等；memory 由本层固定注入 */
  toolDeps?: Partial<ToolDeps>;
  logger?: Pick<Console, "log" | "warn" | "error">;
}

const RELAY_PREFIX = "【";
const RELAY_SUFFIX = "】";

export class Agent {
  readonly memory: MemoryLayer;
  readonly registry: ToolRegistry;
  private readonly ilink: Ilink;
  private readonly llm: LLMProvider;
  private readonly config: Required<Pick<AgentConfig, "privatePrefixes" | "onboardingText">> & AgentConfig;
  private readonly logger: Pick<Console, "log" | "warn" | "error">;
  private readonly toolDeps: ToolDeps;
  /** P5：按「账号+用户」记忆最近 sessionKey（内存，不落库——D5 记忆永不出现 token） */
  private readonly recentSession = new Map<string, string>();
  /** R5：已发过首绑引导的成员（按 memberId 键；进程内存，重启后首条会再引导一次——可后续持久化） */
  private readonly onboarded = new Set<string>();
  /** 回话时注入的最近记忆条数（方案 A；缺省 20） */
  private readonly contextSize: number;

  constructor(opts: CreateAgentOptions) {
    this.ilink = opts.ilink;
    this.memory = opts.memory;
    this.llm = opts.llm;
    this.registry = opts.registry ?? new ToolRegistry();
    this.config = {
      privatePrefixes: opts.config?.privatePrefixes ?? [...DEFAULT_PRIVATE_PREFIXES],
      onboardingText: opts.config?.onboardingText ?? DEFAULT_ONBOARDING_TEXT,
      loadMcp: opts.config?.loadMcp ?? true,
    };
    this.contextSize = opts.config?.contextSize ?? DEFAULT_CONTEXT_SIZE;
    this.logger = opts.logger ?? console;
    this.toolDeps = { memory: this.memory, ...(opts.toolDeps ?? {}) };
  }

  /** 启动：装载三来源工具（内置 + MCP）并订阅 ilink 事件（D2 inbound） */
  async start(): Promise<void> {
    await this.registry.loadBuiltin({ root: BUILTIN_SCAN_ROOT, deps: this.toolDeps });
    if (this.config.loadMcp) {
      const r = await this.registry.loadMcp(loadMcpConfig());
      if (r.skipped.length > 0) this.logger.warn("[agent] MCP skipped:", r.skipped);
      if (r.registered.length > 0) this.logger.log("[agent] MCP 装载:", r.registered);
    }
    const on = (payload: IlinkEvent): Promise<void> | void => {
      if (payload.kind === "message") {
        return this.onMessage(payload.event).catch((err) => this.logger.error("[agent] message 处理异常:", String(err)));
      }
      this.routeEvent(payload);
    };
    this.ilink.on("message", on);
    this.ilink.on("scan-state", on);
    this.ilink.on("session-expired", on);
    this.ilink.on("notice", on);
  }

  /** 常驻提醒检查（M4 到点触发回路）：到点未触发 → 按 visibleTo 发送给对应成员 */
  async runReminderTick(now: string = new Date().toISOString()): Promise<void> {
    const due = this.memory.listDueReminders(now);
    for (const rec of due) {
      const targets = this.resolveReminderAudience(rec);
      if (targets.length === 0) {
        this.logger.warn(`[agent] 提醒 ${rec.id} 无可见成员（缺创建者 or 空受众），跳过发送`);
      } else {
        const text = `⏰ 提醒：${rec.text}`;
        await this.sendTo(targets, text, this.sessionKeyOf, "answer");
      }
      this.memory.markReminderFired(rec.id);
    }
  }

  /** reminders.visibleTo（'self' / 'family' / MemberId[] JSON）→ MemberId[]；'self' 按 creatorMember 展开 */
  private resolveReminderAudience(rec: ReminderRecord): MemberId[] {
    let parsed: Audience | "family";
    try {
      parsed = JSON.parse(rec.visibleTo) as Audience | "family";
    } catch {
      parsed = "self"; // 非法 JSON：fail-safe 仅创建者
    }
    if (parsed === "self") {
      const creator = parseMemberKey(rec.creatorMember);
      return creator ? [creator] : [];
    }
    if (parsed === "family") {
      // 存量兜底：契约升级前的 'family' 字面量 → 展开当前全家
      return this.familyIds();
    }
    // MemberId[] 显式受众（R2：可见集合）
    return parsed.filter((m) => typeof m.sourceAccountId === "string" && typeof m.fromUserId === "string");
  }

  private routeEvent(payload: IlinkEvent): void {
    switch (payload.kind) {
      case "scan-state":
        this.logger.log(`[agent] scan-state ${payload.accountId}: ${payload.state}${payload.detail ? ` (${payload.detail})` : ""}`);
        break;
      case "session-expired":
        // D4：ilink 已停该账号请求并提示重登（P8），agent 记日志即可
        this.logger.error(`[agent] session-expired ${payload.accountId}：请该账号重新扫码登录（P8 停手不重试）`);
        break;
      case "notice":
        this.logger.log(`[agent] notice ${payload.accountId}: ${payload.text}`);
        break;
      case "message":
        break; // 已在上方处理
    }
  }

  // ---- R6 七步 ----

  private async onMessage(event: MessageEvent): Promise<void> {
    // 0. 身份识别（D1 边界原则 b）：(sourceAccountId, fromUserId) → 画像昵称；未报前用兜底名（R5）
    const memberId: MemberId = { sourceAccountId: event.sourceAccountId, fromUserId: event.fromUserId };
    const profile = this.memory.getProfile(memberId);
    const fallbackNick = `成员${this.memory.listProfiles().length + 1}`;
    const nick = profile?.nick ?? fallbackNick;
    const enriched: MessageEvent = { ...event, fromNick: nick };

    // 1. 幂等写记忆（R6 第 2/7 步：再收到同键消息只处理一次）
    const { inserted } = this.memory.appendChat(enriched);
    if (!inserted) {
      this.logger.log("[agent] 重复消息（R6 组合键），跳过");
      return;
    }
    // P5：登记该会话最近 sessionKey（回复/转发用；不落库）
    if (enriched.sessionKey) this.recentSession.set(sessionKeyFor(memberId), enriched.sessionKey);

    // 2. 首条 = 绑定信号（R5）：该成员首次出现才回引导语/首标；
    //    首条即报昵称 → 落库+广播；首条未报 → 引导语（仅提问人）
    const memberKey = sessionKeyFor(memberId);
    // 首条 = 该成员「既无画像、本会话也未引导过」（R5）；
    // 有画像 = 已绑定老成员，直接走正常处理（不重复引导）
    const isFirst = profile === undefined && !this.onboarded.has(memberKey);
    const nickCommand = parseNickCommand(enriched.text);
    if (isFirst) {
      this.onboarded.add(memberKey); // 首标：无论是否报昵称只记一次
      if (nickCommand) {
        this.memory.upsertProfile({ sourceAccountId: memberId.sourceAccountId, fromUserId: memberId.fromUserId, nick: nickCommand });
        await this.broadcast(`🔔 系统：新成员加入：${nickCommand}`, "system-notice", memberId);
      } else {
        await this.sendTo(expandAudience("self", memberId), this.config.onboardingText, enriched.sessionKey, "answer");
      }
      return;
    }

    // 3. 「我是X / 改昵称：X」→ 画像落库 + 强制广播（R3 谁受影响谁看见；R5 随时改昵称）
    if (nickCommand) {
      this.memory.upsertProfile({ sourceAccountId: memberId.sourceAccountId, fromUserId: memberId.fromUserId, nick: nickCommand });
      const notice = `🔔 系统：${nick} 的群昵称已改为 ${nickCommand}`;
      await this.broadcast(notice, "system-notice", memberId);
      return; // 昵称命令不回 LLM
    }

    // 4. 受众轻规则（R6 第5步；不烧 token）+ 是否回话
    const decision = determineAudience(enriched.text, memberId, this.memory, this.config.privatePrefixes);
    const { recipients, shouldReply } = decision;

    // 5. 公共消息 → 全量进记忆 + 转发其他成员（R1 全员互见；「X说」不过 LLM，D6）
    if (!shouldReply) {
      if (recipients.length > 0) {
        await this.sendTo(recipients, `${RELAY_PREFIX}${nick}${RELAY_SUFFIX}${enriched.text}`, this.sessionKeyOf, "relay");
      }
      return;
    }

    // 6. 需回话才过 LLM（R3 公→公 / 私→私）：
    //    公开提问（公→公）先把问题转发给除提问人外的成员（B 能看见 A 问了什么），再回答
    if (decision.publicQuestion) {
      const others = withoutSender(recipients, memberId);
      if (others.length > 0) {
        await this.sendTo(others, `${RELAY_PREFIX}${nick}${RELAY_SUFFIX}${enriched.text}`, this.sessionKeyOf, "relay");
      }
    }
    const answer = await this.answerQuestion({ memberId, nick }, enriched.text);
    await this.sendTo(recipients, answer, this.sessionKeyOf, "answer");
  }

  private sessionKeyOf = (member: MemberId): string => this.recentSession.get(sessionKeyFor(member)) ?? "";

  private async sendTo(
    recipients: MemberId[],
    text: string,
    sessionKeyFor: ((m: MemberId) => string) | string,
    type: "relay" | "answer" | "system-notice",
  ): Promise<void> {
    for (const r of recipients) {
      const sk = typeof sessionKeyFor === "function" ? sessionKeyFor(r) : sessionKeyFor;
      const result = await this.ilink.send(r.sourceAccountId, r.fromUserId, text, sk);
      if (!result.ok) this.logger.warn(`[agent] send ${type} 失败 ${r.sourceAccountId}/${r.fromUserId}: ${result.error}${result.detail ? `（${result.detail}）` : ""}`);
    }
  }

  /** R3：改昵称/名单变更等影响全家的 → 强制广播（含发起者本人，system-notice） */
  private async broadcast(text: string, type: "system-notice", _actor: MemberId): Promise<void> {
    const all = this.familyIds();
    if (all.length === 0) return;
    await this.sendTo(all, text, this.sessionKeyOf, type);
  }

  private familyIds(): MemberId[] {
    return this.memory.listProfiles().map((p) => ({ sourceAccountId: p.sourceAccountId, fromUserId: p.fromUserId }));
  }

  /** 过 LLM：工具调用循环（M6 内部接线：进程内函数调用 + provider function calling） */
  private async answerQuestion(asker: { memberId: MemberId; nick: string }, text: string): Promise<string> {
    const tools = this.registry.toToolsArray();
    // R6 第4步延伸：回话时注入最近家庭记忆（方案 A）——LLM 才有连续上下文，
    // 「刚才说的提醒/火锅/谁谁」这类同会话追问能"记得"
    const recent = this.memory.recallRecent(this.contextSize).map((r) => {
      const who = r.fromNick || r.sourceAccountId;
      return `[${r.timestamp}] ${who}: ${r.text}`;
    });
    // 时间锚点（诊断 #2）：LLM 必须知道"现在几点"，才能把「五分钟后」「下午3点」
    // 这类相对/口语时间换算成 remind 工具的绝对 ISO at（否则只能编，导致到点不触发）
    const timeAnchor = currentTimeAnchor();
    const messages: ChatMessage[] = [
      {
        role: "system",
        content:
          `你是「家庭中继 Agent」：把家里每个人的私聊消息汇聚成共享记忆，按需回答问题、调用工具。` +
          `当前提问成员昵称：${asker.nick}。` +
          `${timeAnchor}\n` +
          `【工具纪律】设定/查询提醒等动作必须实际调用对应工具（remind/recall 等），一切以工具返回结果为准；` +
          `工具未调用或返回失败时，不得自称"已设定/已补上"。` +
          (recent.length > 0
            ? `以下是最近的聊天记忆（成员昵称可能未报、用账号标识）：\n${recent.slice(-this.contextSize).join("\n")}\n`
            : "") +
          `记忆/画像/工具已注入，直接使用。`,
      },
      { role: "user", content: text },
    ];
    for (let round = 0; round < 3; round++) {
      let res;
      try {
        res = await this.llm.chat(messages, tools);
      } catch (err) {
        // D4：agent 自治降级（llm-timeout / llm-error → 稍后重试类提示）
        this.logger.warn("[agent] LLM 调用失败:", String(err));
        return "我这边暂时处理不了（模型出错了），稍后再问我一次吧～";
      }
      if (!res.toolCalls || res.toolCalls.length === 0) return res.text;
      messages.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls });
      for (const tc of res.toolCalls) {
        try {
          const result = await this.registry.call(tc.name, tc.input, {
            memberId: asker.memberId,
            familyIds: this.familyIds(),
          });
          // M6 ②：remind 工具本身无状态，创建者由编排层补记（到点触发需要知道发给谁；
          // 落库用 encodeMemberRef——NUL 分隔键会被 node:sqlite 截断，诊断 #2）
          if (tc.name === "remind" && isRemindResult(result)) {
            this.memory.setReminderCreator(result.reminderId, encodeMemberRef(asker.memberId));
          }
          // M4：invite_member 结果必须私发 asker（visibleTo:['self']）——二维码属敏感物，
          // 不随 LLM 回复流进广播；私发后给 LLM 的是「已私发」摘要
          if (tc.name === "invite_member" && isInviteResult(result)) {
            await this.sendTo(
              [asker.memberId],
              `新成员绑定二维码：${result.qrUrl}\n${result.hint}`,
              this.sessionKeyOf,
              "answer",
            );
            messages.push({ role: "tool", toolCallId: tc.id, content: "已私发新成员绑定二维码给提问人" });
            continue;
          }
          messages.push({ role: "tool", toolCallId: tc.id, content: JSON.stringify(result) });
        } catch (err) {
          messages.push({ role: "tool", toolCallId: tc.id, content: `工具错误: ${String(err)}` });
        }
      }
    }
    return "我处理了好几轮还没完成，请稍后再试～";
  }
}

export function createAgent(opts: CreateAgentOptions): Agent {
  return new Agent(opts);
}

// ---- 轻规则（纯函数，便于单测） ----

/** R6 第5步受众判定结果：recipients 即可见集合（含提问人；发送时按用途剔除） */
export interface AudienceDecision {
  recipients: MemberId[];
  shouldReply: boolean;
  /**
   * 公开提问（公→公，R3）：问题与回答都全家可见。
   * 回答发给 recipients（全体含提问人）；问题原话须转发给除提问人外的成员（B 能看见 A 问了什么）。
   */
  publicQuestion?: boolean;
}

/**
 * 轻规则（不烧 token）：
 * - 私密前缀命中 → 只回提问人（R2 仅自己，私→私）；
 * - 显式点名「私发给X,Y」→ 提问人 + 被点名成员（R2 定向小群）；
 * - 默认全员 → 进记忆不烧 token、转发（回话与否由调用方按 R6 判定）。
 */
export function determineAudience(
  rawText: string,
  asker: MemberId,
  memory: MemoryLayer,
  privatePrefixes: readonly string[],
): AudienceDecision {
  const text = rawText.trim();
  for (const prefix of privatePrefixes) {
    if (text.startsWith(prefix)) return { recipients: [asker], shouldReply: true };
  }
  const named = parseNamedAudience(text, memory);
  if (named !== null) {
    // 点名语法命中：仅提问人 + 已解析成员；语义上必须私密（R2 定向小群）——
    // 全员未知名时 fail-safe 只回提问人，绝不落「全家转发」导致隐私泄露（Spec c1）
    return { recipients: [asker, ...named], shouldReply: true };
  }
  // 默认全员：转发给除发言者外的所有已绑定成员（R1）
  // R6-5「疑似提问才过 LLM（公→公）」最小落地：末尾疑问语气 → 全家可见回答（含提问人）
  const all = memory.listProfiles().map((p) => ({ sourceAccountId: p.sourceAccountId, fromUserId: p.fromUserId }));
  if (looksLikeQuestion(text) || looksLikeAction(text)) {
    // R3 公→公：公开提问/动作请求 → 问题+回答全家可见（recipients 含提问人）
    return { recipients: all, shouldReply: true, publicQuestion: true };
  }
  return {
    recipients: withoutSender(all, asker),
    shouldReply: false, // 非提问：只转发、不进 LLM（D6 不烧 token）
  };
}

/** 最小疑问语气启发（R6-5「疑似提问」；保守——句末疑问词/句尾问号；误判成本低，可配置扩展） */
export function looksLikeQuestion(text: string): boolean {
  const t = text.trim();
  if (t.endsWith("？") || t.endsWith("?")) return true;
  return /(什么|怎么|为什么|多少|如何|几|能否|能不能|帮|吗|呢|哪|谁)$/.test(t);
}

/**
 * 动作意图启发（诊断 #2）：提醒/设定类明确动作请求（常无问句语气）也须过 LLM——
 * 「五分钟后提醒我睡觉」「帮我设个提醒」要能触发 remind 工具，而不是被当普通消息转发。
 * 保守白名单：以「提醒」开头的动作 + 「帮/麻烦 X 提醒/设提醒」。
 */
export function looksLikeAction(text: string): boolean {
  const t = text.trim();
  if (/^(提醒|帮我提醒|请提醒|设个提醒|帮我设)/.test(t)) return true;
  return /提醒.*(?:一下|一下|我|明天|今天|五分钟后|几点|八点|12点)/.test(t);
}

/** 显式点名「私发给 小明、小李」→ 按昵称解析成 MemberId；语法命中但无人解析返回 []（fail-safe 仅提问人） */
export function parseNamedAudience(text: string, memory: MemoryLayer): MemberId[] | null {
  const m = text.match(/私发给\s*(.+)$/);
  if (!m) return null; // 语法未命中
  const names = m[1]!.split(/[，,、\s]+/).map((n) => n.trim()).filter(Boolean);
  const resolved: MemberId[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const profile = memory.listProfiles().find((p) => p.nick === name);
    if (!profile) continue;
    const key = `${profile.sourceAccountId}\u0000${profile.fromUserId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    resolved.push({ sourceAccountId: profile.sourceAccountId, fromUserId: profile.fromUserId });
  }
  return resolved; // 命中语法（点名语义存在），未知名忽略；可能为空
}

/** R5：「我是X / 改昵称：X」→ 昵称；非命令返回 null（随时改昵称 = 「我是X」重报） */
export function parseNickCommand(text: string): string | null {
  const m = text.trim().match(/^(?:我是|改昵称[:：]?)\s*(.+)$/);
  if (!m) return null;
  const nick = m[1]!.trim();
  return nick.length > 0 ? nick : null;
}

export function sessionKeyFor(member: MemberId): string {
  return `${member.sourceAccountId}\u0000${member.fromUserId}`;
}

/**
 * memberKey（用于内存 Map 键——NUL 分隔无妨，不落库）。
 * ⚠️ 落库用 encodeMemberRef（JSON）；NUL 会被 node:sqlite 截断（诊断 #2 实锤）。
 */
export function encodeMemberRef(member: MemberId): string {
  return JSON.stringify([member.sourceAccountId, member.fromUserId]);
}

/** 解析 memberRef（JSON 或旧的 NUL 分隔键）；非法返回 null */
export function parseMemberKey(key: string): MemberId | null {
  if (!key) return null;
  // 新格式：JSON [sourceAccountId, fromUserId]
  try {
    const arr = JSON.parse(key) as unknown;
    if (Array.isArray(arr) && arr.length === 2 && typeof arr[0] === "string" && typeof arr[1] === "string") {
      return { sourceAccountId: arr[0], fromUserId: arr[1] };
    }
  } catch {
    // 落到旧格式解析
  }
  // 旧格式：NUL 分隔（兼容存量数据）
  const idx = key.indexOf("\u0000");
  if (idx <= 0 || idx === key.length - 1) return null;
  return { sourceAccountId: key.slice(0, idx), fromUserId: key.slice(idx + 1) };
}

/** invite_member 工具结果形状判定（M4：{qrUrl, hint}） */
function isInviteResult(v: unknown): v is { qrUrl: string; hint?: string } {
  return typeof v === "object" && v !== null && "qrUrl" in v && typeof (v as { qrUrl: unknown }).qrUrl === "string";
}

/** 当前时间锚点（诊断 #2）：用户时区（REMINDER_TZ 缺省 Asia/Shanghai）本地时间 + UTC ISO。
 *  LLM 据此换算「五分钟后」「下午 3 点」为绝对时刻，而不是靠编。 */
export function currentTimeAnchor(now: Date = new Date(), tz: string = process.env.REMINDER_TZ ?? "Asia/Shanghai"): string {
  const local = new Intl.DateTimeFormat("zh-CN", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(now);
  return `现在是用户本地时间（${tz}）：${local}；UTC：${now.toISOString()}。请据此把口语/相对时间换算成绝对 ISO 8601 时刻（如 at="2026-08-26T12:38:00" 表示用户本地时刻）。`;
}

/** remind 工具结果形状判定（M4：{ok, reminderId}） */
function isRemindResult(v: unknown): v is { reminderId: number } {
  return typeof v === "object" && v !== null && typeof (v as { reminderId?: unknown }).reminderId === "number";
}

/**
 * 触发检查（测试/宿主驱动；生产由 Agent 内部 tick 调用）：到点提醒发送后标记已触发。
 * 测试 seam：传入显式 now 以模拟时间流逝。
 */
export async function scheduleAgentReminders(agent: Agent, now?: string): Promise<void> {
  await agent.runReminderTick(now);
}