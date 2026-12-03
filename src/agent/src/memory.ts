/**
 * 记忆层：SQLite（node:sqlite）+ sqlite-vec（D7/M1/M2/M5→R5/R6）。
 * - 三表 + 元信息 + 向量表；chat_log 唯一约束 (sourceAccountId, fromUserId, timestamp) 为 R6 幂等兜底。
 * - D5 敏感隔离：sessionKey/context_token 不落库（agent 记忆与日志永不出现 token）。
 * - M2 遗忘：chat_log 软上限 + compactIfOverLimit 摘要归档占位（真实 LLM 摘要归深化票 #7）。
 * - 坑：构造必须 { allowExtension: true }（研报坑①）；向量须转 Uint8Array(Float32Array) BLOB（坑②）。
 */
import { DatabaseSync } from "node:sqlite";
import * as sqliteVec from "sqlite-vec";
import type { MemberId, MessageEvent } from "@wx-claw-bot/contracts";

/** SQLITE_CONSTRAINT_UNIQUE（R6 兜底冲突识别） */
const SQLITE_CONSTRAINT_UNIQUE = 2067;

export interface MemoryOptions {
  /** 库路径；缺省 ":memory:"（seam 测试与临时场景） */
  dbPath?: string;
  /** M2 chat_log 软上限（默认 2000，可配置） */
  chatLogLimit?: number;
  /** vec0 嵌入维度（默认 512；bge-small-zh 见 D7 承诺①，接模型后核对） */
  embedDim?: number;
  /** D7 承诺③：当前嵌入模型 id（缺省 null = 未接入，深化票） */
  embedModel?: string | null;
}

export interface ChatLogRecord {
  id: number;
  sourceAccountId: string;
  fromUserId: string;
  fromNick: string;
  text: string;
  type: string;
  timestamp: string;
  createdAt: string;
}

export interface MemberProfile {
  sourceAccountId: string;
  fromUserId: string;
  nick: string;
  createdAt: string;
  updatedAt: string;
}

export interface FamilyMemoryRecord {
  id: number;
  member: string;
  kind: string;
  content: string;
  createdAt: string;
}

/** remind 工具落库记录（M4；到点触发在 agent 层，本层只管存查） */
export interface ReminderRecord {
  id: number;
  at: string; // ISO 触发时刻
  text: string;
  /** JSON 序列化的 Audience（'self' 或 MemberId[]，R2 契约） */
  visibleTo: string;
  creatorMember: string; // 创建者昵称（记录用）
  createdAt: string;
  firedAt: string | null; // null = 未触发
}

/** 检索候选（M4 recall 工具返回给 agent 的原始素材；LLM 提炼在 agent 层） */
export interface RecallHit {
  source: "chat_log" | "family_memory" | "reminders";
  id: number;
  text: string;
  fromNick?: string; // chat_log 来源的发送者昵称
  member?: string; // family_memory 的成员标签（M1）
  timestamp?: string;
  matchType: "exact" | "semantic";
  distance?: number;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const e = err as Error & { errcode?: number };
  return e.errcode === SQLITE_CONSTRAINT_UNIQUE || /UNIQUE constraint failed/i.test(e.message);
}

function toBlob(vector: number[]): Uint8Array {
  // 坑②：sqlite-vec 向量须为 Float32Array 的底层 buffer（BLOB），直接传数组会失败
  return new Uint8Array(new Float32Array(vector).buffer);
}

/** D7 承诺③：元信息表键（嵌入模型 id / 维度） */
export const META_EMBED_MODEL = "embed_model";
export const META_EMBED_DIM = "embed_dim";

export class MemoryLayer {
  readonly db: DatabaseSync;
  readonly chatLogLimit: number;
  readonly embedDim: number;

  constructor(opts: MemoryOptions = {}) {
    this.chatLogLimit = opts.chatLogLimit ?? 2000;
    this.embedDim = opts.embedDim ?? 512;
    // 坑①：allowExtension 是构造期开关，必须在这里打开，否则 sqlite-vec 无法 load
    this.db = new DatabaseSync(opts.dbPath ?? ":memory:", { allowExtension: true });
    sqliteVec.load(this.db);
    this.createSchema();
    this.initMeta(opts.embedModel ?? null, this.embedDim);
  }

  private createSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chat_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sourceAccountId TEXT NOT NULL,
        fromUserId TEXT NOT NULL,
        fromNick TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL,
        type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        UNIQUE (sourceAccountId, fromUserId, timestamp)
      );
      CREATE TABLE IF NOT EXISTS family_memory (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        member TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'summary',
        content TEXT NOT NULL,
        createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE TABLE IF NOT EXISTS member_profiles (
        sourceAccountId TEXT NOT NULL,
        fromUserId TEXT NOT NULL,
        nick TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        PRIMARY KEY (sourceAccountId, fromUserId)
      );
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        text TEXT NOT NULL,
        visibleTo TEXT NOT NULL,
        creatorMember TEXT NOT NULL DEFAULT '',
        createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        firedAt TEXT
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS vec_chat_log USING vec0(
        embedding float[${this.embedDim}],
        chat_log_id INTEGER PRIMARY KEY
      );
    `);
  }

  private initMeta(embedModel: string | null, dim: number): void {
    this.setMeta(META_EMBED_MODEL, embedModel ?? "(未接入，深化票 #7)");
    this.setMeta(META_EMBED_DIM, String(dim));
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value?: string } | undefined;
    return row?.value;
  }

  /**
   * R6 幂等写入：组合键 (sourceAccountId, fromUserId, timestamp) 唯一约束兜底
   * （与契约 dedupeKey 同语义，见 D3/helpers.dedupeKey）。
   * 同键再次写入返回 { inserted: false }（不抛、不重复）；D5：sessionKey 不落库。
   */
  appendChat(event: MessageEvent): { inserted: boolean } {
    const stmt = this.db.prepare(
      `INSERT INTO chat_log (sourceAccountId, fromUserId, fromNick, text, type, timestamp)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    try {
      stmt.run(event.sourceAccountId, event.fromUserId, event.fromNick, event.text, event.type, event.timestamp);
      return { inserted: true };
    } catch (err) {
      if (isUniqueConstraintError(err)) return { inserted: false }; // R6 兜底：同键已存在
      throw err;
    }
  }

  getChatLogCount(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM chat_log").get() as { n: number };
    return row.n;
  }

  /** 最近 N 条（按时间序 旧→新；供 LLM 上下文） */
  recallRecent(limit: number): ChatLogRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM chat_log ORDER BY id DESC LIMIT ?")
      .all(limit) as unknown as ChatLogRecord[];
    return rows.reverse();
  }

  // ---- 成员画像（R5：nick ↔ sourceAccountId ↔ fromUserId；「我是X」解析在 agent 层） ----

  upsertProfile(input: { sourceAccountId: string; fromUserId: string; nick: string }): MemberProfile {
    const now = new Date().toISOString();
    const existing = this.getProfile({ sourceAccountId: input.sourceAccountId, fromUserId: input.fromUserId });
    if (existing) {
      this.db
        .prepare("UPDATE member_profiles SET nick = ?, updatedAt = ? WHERE sourceAccountId = ? AND fromUserId = ?")
        .run(input.nick, now, input.sourceAccountId, input.fromUserId);
    } else {
      this.db
        .prepare("INSERT INTO member_profiles (sourceAccountId, fromUserId, nick, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)")
        .run(input.sourceAccountId, input.fromUserId, input.nick, now, now);
    }
    return this.getProfile({ sourceAccountId: input.sourceAccountId, fromUserId: input.fromUserId })!;
  }

  getProfile(memberId: MemberId): MemberProfile | undefined {
    const row = this.db
      .prepare("SELECT * FROM member_profiles WHERE sourceAccountId = ? AND fromUserId = ?")
      .get(memberId.sourceAccountId, memberId.fromUserId) as unknown as MemberProfile | undefined;
    return row;
  }

  /**
   * 改昵称（R5 随时改）：画像 + 该成员历史记录全量替换——
   * chat_log.fromNick 与 family_memory.member 同步更新，保证 LLM 上下文/检索昵称一致。
   * （诊断：改昵称后若不改历史，旧记录残留旧名/兜底名）
   */
  renameMember(memberId: MemberId, newNick: string): MemberProfile {
    const old = this.getProfile(memberId);
    this.upsertProfile({ sourceAccountId: memberId.sourceAccountId, fromUserId: memberId.fromUserId, nick: newNick });
    this.db
      .prepare("UPDATE chat_log SET fromNick = ? WHERE sourceAccountId = ? AND fromUserId = ?")
      .run(newNick, memberId.sourceAccountId, memberId.fromUserId);
    // family_memory 的 member 标签：只替换该成员此前的旧昵称（无法用 id 关联，按旧昵称替换）
    if (old && old.nick !== newNick) {
      this.db.prepare("UPDATE family_memory SET member = ? WHERE member = ?").run(newNick, old.nick);
    }
    return this.getProfile(memberId)!;
  }

  listProfiles(): MemberProfile[] {
    return this.db.prepare("SELECT * FROM member_profiles ORDER BY nick").all() as unknown as MemberProfile[];
  }

  /**
   * 兜底昵称分配（R5 未报昵称成员；诊断遗留修复——原实现在 agent 层用 listProfiles().length+1，
   * 未报昵称者不占画像，导致多人撞「成员1」）。
   * 规则：① 稳定性——同成员已有兜底名（chat_log 历史）则复用，不因人数变化重编号；
   * ② 唯一性——新成员取「全库 chat_log 中已出现的 成员N 编号最大值 + 1」，
   * 已报昵称成员不占编号（他们用真名，编号只数兜底名持有者）。
   */
  assignFallbackNick(memberId: MemberId): string {
    // ① 已有兜底名（含历史）→ 复用
    const existing = this.db
      .prepare(
        `SELECT fromNick FROM chat_log
         WHERE sourceAccountId = ? AND fromUserId = ? AND fromNick LIKE '成员%' ESCAPE '\\'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(memberId.sourceAccountId, memberId.fromUserId) as { fromNick: string } | undefined;
    if (existing) return existing.fromNick;
    // ② 新分配：全库最大「成员N」编号 + 1
    const row = this.db
      .prepare(
        `SELECT MAX(CAST(substr(fromNick, 3) AS INTEGER)) AS maxN FROM chat_log
         WHERE fromNick LIKE '成员%' ESCAPE '\\'`,
      )
      .get() as { maxN: number | null };
    return `成员${(row.maxN ?? 0) + 1}`;
  }

  // ---- 家庭记忆（M1：每条带 member 标签；摘要归档的落点，见 M2） ----

  rememberFamily(input: { member: string; content: string; kind?: string }): FamilyMemoryRecord {
    const kind = input.kind ?? "summary";
    const info = this.db
      .prepare("INSERT INTO family_memory (member, kind, content) VALUES (?, ?, ?)")
      .run(input.member, kind, input.content);
    const row = this.db.prepare("SELECT * FROM family_memory WHERE id = ?").get(info.lastInsertRowid) as unknown as FamilyMemoryRecord;
    return row;
  }

  // ---- 检索（M4 recall 素材） ----

  /** 精确检索：chat_log + family_memory 的 LIKE 匹配（支持 member 标签过滤，M1） */
  searchPrecise(query: string, opts: { member?: string; limit?: number } = {}): RecallHit[] {
    const limit = opts.limit ?? 10;
    const esc = `%${escapeLike(query)}%`;
    const chatRows = this.db
      .prepare(
        `SELECT id, text, fromNick, timestamp FROM chat_log
         WHERE text LIKE ? ESCAPE '\\' ${opts.member ? "AND fromNick = ?" : ""}
         ORDER BY id DESC LIMIT ?`,
      )
      .all(...(opts.member ? [esc, opts.member, limit] : [esc, limit])) as Array<{
      id: number;
      text: string;
      fromNick: string;
      timestamp: string;
    }>;
    const memRows = this.db
      .prepare(
        `SELECT id, member, content, createdAt FROM family_memory
         WHERE content LIKE ? ESCAPE '\\' ${opts.member ? "AND member = ?" : ""}
         ORDER BY id DESC LIMIT ?`,
      )
      .all(...(opts.member ? [esc, opts.member, limit] : [esc, limit])) as Array<{
      id: number;
      member: string;
      content: string;
      createdAt: string;
    }>;
    // 提醒也纳入召回（M4 追问「你提醒了吗」时 LLM 要有真实记忆可查）
    const remindRows = this.db
      .prepare(
        `SELECT id, text, at, firedAt FROM reminders
         WHERE text LIKE ? ESCAPE '\\' ORDER BY at DESC LIMIT ?`,
      )
      .all(esc, limit) as Array<{ id: number; text: string; at: string; firedAt: string | null }>;
    const hits: RecallHit[] = [
      ...chatRows.map((r) => ({
        source: "chat_log" as const,
        id: r.id,
        text: r.text,
        fromNick: r.fromNick,
        timestamp: r.timestamp,
        matchType: "exact" as const,
      })),
      ...memRows.map((r) => ({
        source: "family_memory" as const,
        id: r.id,
        text: r.content,
        member: r.member,
        timestamp: r.createdAt,
        matchType: "exact" as const,
      })),
      ...remindRows.map((r) => ({
        source: "reminders" as const,
        id: r.id,
        text: `⏰ ${r.text}（触发于 ${r.at}${r.firedAt ? "，已触发" : "，未触发"}）`,
        timestamp: r.at,
        matchType: "exact" as const,
      })),
    ];
    return hits.slice(0, limit);
  }

  /** 语义检索：vec0 top-K（坑② 向量 BLOB；distance 升序） */
  searchSemantic(queryVector: number[], k: number): RecallHit[] {
    const blob = toBlob(queryVector);
    const rows = this.db
      .prepare(
        `SELECT c.id AS chatId, c.text, c.fromNick, c.timestamp, v.distance
         FROM vec_chat_log v JOIN chat_log c ON c.id = v.chat_log_id
         WHERE v.embedding MATCH ? AND k = ?
         ORDER BY v.distance`,
      )
      .all(blob, k) as Array<{ chatId: number; text: string; fromNick: string; timestamp: string; distance: number }>;
    return rows.map((r) => ({
      source: "chat_log" as const,
      id: r.chatId,
      text: r.text,
      fromNick: r.fromNick,
      timestamp: r.timestamp,
      matchType: "semantic" as const,
      distance: r.distance,
    }));
  }

  /** D7 承诺②：消息常驻、向量可空——嵌入与消息写入解耦，失败不影响消息 */
  insertEmbedding(chatLogId: number, vector: number[]): void {
    // vec0 主键只收整数（node:sqlite 数字绑定为 REAL → 须转 bigint）
    this.db
      .prepare("INSERT OR REPLACE INTO vec_chat_log (chat_log_id, embedding) VALUES (?, ?)")
      .run(BigInt(chatLogId), toBlob(vector));
  }

  // ---- 提醒（remind 工具落点；M4：到点触发在 agent 层，本层只管存查） ----

  createReminder(input: { at: string; text: string; visibleTo: string; creatorMember?: string }): ReminderRecord {
    const info = this.db
      .prepare("INSERT INTO reminders (at, text, visibleTo, creatorMember) VALUES (?, ?, ?, ?)")
      .run(input.at, input.text, input.visibleTo, normalizeMemberRef(input.creatorMember));
    const row = this.db.prepare("SELECT * FROM reminders WHERE id = ?").get(info.lastInsertRowid) as unknown as ReminderRecord;
    return row;
  }

  /** 补记创建者（agent 编排层在工具调用后补 creatorMember；remind 工具本身无状态，M6 ②） */
  setReminderCreator(id: number, creatorMember: string): void {
    this.db
      .prepare("UPDATE reminders SET creatorMember = ? WHERE id = ?")
      .run(normalizeMemberRef(creatorMember), id);
  }

  /** 全部提醒（recall 检索用，含未触发/已触发） */
  listReminders(): ReminderRecord[] {
    return this.db.prepare("SELECT * FROM reminders ORDER BY at").all() as unknown as ReminderRecord[];
  }

  /** 到点未触发（firedAt IS NULL 且 at <= now）——agent 轮询/消息驱动触发用 */
  listDueReminders(now: string): ReminderRecord[] {
    return this.db
      .prepare("SELECT * FROM reminders WHERE firedAt IS NULL AND at <= ? ORDER BY at").all(now) as unknown as ReminderRecord[];
  }

  markReminderFired(id: number): void {
    this.db.prepare("UPDATE reminders SET firedAt = ? WHERE id = ?").run(new Date().toISOString(), id);
  }

  // ---- M2 遗忘：软上限检查 + 摘要归档占位接口 ----

  /**
   * 超限检查 + 摘要归档占位。
   * 真实行为（超限部分压缩为周/月摘要进 family_memory + 向量同步更新）归深化票 #7；
   * 本轮只实现上限检查函数与占位接口，返回超限条数。
   */
  compactIfOverLimit(): { overLimit: number; archived: number } {
    const total = this.getChatLogCount();
    return { overLimit: Math.max(0, total - this.chatLogLimit), archived: 0 };
  }
}

function escapeLike(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

/**
 * 创建者引用规范化：统一存 JSON 数组 `["<accountId>","<userId>"]`。
 * ⚠️ NUL 分隔键（'a\u0000b'）在 node:sqlite 绑定中被截断为 'a'（诊断 #2 实锤），
 * 此处兜底把 NUL 键转成 JSON，防止存量/误传数据丢 userId。
 */
function normalizeMemberRef(raw?: string): string {
  if (!raw) return "";
  if (!raw.includes("\u0000")) return raw; // 已是 JSON 或空
  const idx = raw.indexOf("\u0000");
  const acct = raw.slice(0, idx);
  const user = raw.slice(idx + 1);
  return JSON.stringify([acct, user]);
}