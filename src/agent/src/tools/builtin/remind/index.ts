/**
 * remind：定时提醒（M4）。`{at, text, visibleTo?}` → 落记忆表 reminders。
 * 首版不做真实定时器：到点触发经 deps.timer 回调接口（fireDueReminders，测试手动触发）；
 * 生产定时器/tick 留位深化票。
 */
import type { Audience, MemberId, ToolContract } from "@wx-claw-bot/contracts";
import type { ReminderRecord } from "../../../memory.ts";
import type { ToolDeps } from "../../deps.ts";

export interface RemindInput {
  /** ISO 8601 触发时刻 */
  at: string;
  text: string;
  /** R2 受众；缺省 'self'（仅创建者，fail-safe） */
  visibleTo?: Audience;
}

export interface RemindResult {
  ok: true;
  reminderId: number;
  at: string;
  text: string;
}

export function createTool(deps: ToolDeps): ToolContract {
  return {
    name: "remind",
    describe: "设定定时提醒，到点按可见范围广播（首版落库，到点触发经 timer 回调）",
    inputSchema: {
      type: "object",
      properties: {
        at: { type: "string", description: "触发时刻（ISO 8601，用户本地时区语义，如 2026-08-26T12:38:00）" },
        text: { type: "string", description: "提醒内容" },
        visibleTo: {
          type: ["string", "array"],
          description:
            "R2 受众：'self'（仅创建者，缺省）| 'family'（全家成员）| 昵称数组如 ['小李','妈妈']；不需要也不要有协议 ID——agent 会用成员画像自动展开",
        },
      },
      required: ["at", "text"],
    },
    invoke: (input) => scheduleRemind(deps, input as RemindInput),
  };
}

/** 落表 + 通知 timer 接口（真实定时器首版留位） */
export async function scheduleRemind(deps: ToolDeps, input: RemindInput): Promise<RemindResult> {
  const at = parseAt(input.at);
  const text = String(input.text ?? "").trim();
  if (!text) throw new Error("remind: text 不能为空");
  if (!deps.memory) throw new Error("remind: 未注入 memory（工具依赖经 deps 注入，M6 ②）");
  const visibleTo = validateAudience(input.visibleTo, deps);
  const rec = deps.memory.createReminder({
    at: at.toISOString(),
    text,
    visibleTo: JSON.stringify(visibleTo),
  });
  deps.timer?.schedule?.(rec);
  return { ok: true, reminderId: rec.id, at: rec.at, text: rec.text };
}

/** 到点触发：取到期未触发提醒 → deps.timer.fire 回调 → 标记已触发（幂等，不重复播报） */
export async function fireDueReminders(
  deps: ToolDeps,
  now: string = new Date().toISOString(),
): Promise<{ fired: ReminderRecord[] }> {
  if (!deps.memory) throw new Error("remind: 未注入 memory（工具依赖经 deps 注入，M6 ②）");
  const due = deps.memory.listDueReminders(now);
  for (const rec of due) {
    deps.timer?.fire?.(rec);
    deps.memory.markReminderFired(rec.id);
  }
  return { fired: due };
}

/**
 * 解析提醒时刻——用户时区与服务器时区分离（诊断 #1：差 8 小时）。
 * - 无时区后缀（'2026-08-26T12:00:00'）→ 视为**用户本地时区**，
 *   按 REMINDER_TZ（'Asia/Shanghai' 等）来解析，绝不按服务器时区（可能是 UTC）。 
 * - 带 Z / ±HH:MM → 按原时区（绝对时刻）解析。
 * 输出统一转 UTC ISO 存储，触发比较全在 UTC 上进行（避免二次偏移）。
 */
/** 时区配置（无时区输入按此解析；用户本地时区默认 Asia/Shanghai——与服务器时区解耦） */
export const REMINDER_TZ = process.env.REMINDER_TZ ?? "Asia/Shanghai";

/** 解析提醒时刻（导出供测试/单测时区语义） */
export function parseAt(raw: unknown): Date {
  if (typeof raw !== "string") throw new Error("remind: at 必须是 ISO 8601 时刻字符串");
  const trimmed = raw.trim();
  // 带时区标识（Z 或 ±HH:MM 后缀）→ 绝对时刻，直接按 ISO 解析
  if (/[zZ]$/.test(trimmed) || /[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    const d = new Date(trimmed);
    if (Number.isNaN(d.getTime())) throw new Error(`remind: 无法解析时间 ${raw}`);
    return d;
  }
  // 无时区后缀（LLM 常见输出）→ 用户本地时区（REMINDER_TZ），绝不用服务器时区
  const d = parseAsZone(trimmed, REMINDER_TZ);
  if (Number.isNaN(d.getTime())) throw new Error(`remind: 无法解析时间 ${raw}`);
  return d;
}

/** 把无时区时间按指定 IANA 时区解析成绝对时刻（Date） */
function parseAsZone(localTime: string, tz: string): Date {
  // 不以 Z 结尾的无时区 ISO → 手动附上时区偏移再解析（避免 Date 用服务器本地时区）
  const offset = tzOffsetMinutes(tz, localTime);
  if (offset === null) return new Date(localTime); // 时区未知：退回系统解析（尽力）
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return new Date(`${localTime}${sign}${hh}:${mm}`);
}

/** IANA 时区当月偏移分钟数（用 Intl 计算该时区在给定时刻的真实 UTC 偏移） */
function tzOffsetMinutes(tz: string, dateStr: string): number | null {
  try {
    const d = new Date(dateStr.includes("T") ? dateStr : `${dateStr}T00:00:00`);
    if (Number.isNaN(d.getTime())) return null; // 非法日期 → 退回系统解析
    const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" });
    const parts = fmt.formatToParts(d);
    const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
    // 形如 "GMT+08:00" / "GMT-05:30" / "GMT"（0 偏移）
    const m = name.match(/GMT([+-])(\d{2}):(\d{2})/);
    if (!m) return name === "GMT" ? 0 : null;
    const sign = m[1] === "-" ? -1 : 1;
    return sign * (Number(m[2]) * 60 + Number(m[3]));
  } catch {
    return null;
  }
}

/**
 * 受众解析（诊断 #3 修复）：LLM 只给口语受众，agent 层用画像展开——LLM 没有也不该有协议 ID。
 * - undefined → 'self'（R2 fail-safe，创建者本人）
 * - 'self' / MemberId[] → 原样（协议级受众，兼容直接传入）
 * - 'family' → 全部已绑定成员（「提醒全家」）
 * - 昵称数组（['小李','妈妈']）→ 逐个查画像展开成 MemberId（未知名跳过；LLM 无需知道数字 ID）
 */
function validateAudience(raw: unknown, deps: ToolDeps): Audience {
  if (raw === undefined) return "self";
  if (raw === "self") return "self";
  if (Array.isArray(raw) && raw.every((m) => typeof m === "object" && m !== null)) return raw as MemberId[];
  if (raw === "family") {
    return deps.memory!.listProfiles().map((p) => ({ sourceAccountId: p.sourceAccountId, fromUserId: p.fromUserId }));
  }
  if (Array.isArray(raw) && raw.every((m) => typeof m === "string")) {
    const nicks = raw as string[];
    const profiles = deps.memory!.listProfiles();
    return nicks
      .map((n) => profiles.find((p) => p.nick === n))
      .filter((p): p is NonNullable<typeof p> => Boolean(p))
      .map((p) => ({ sourceAccountId: p.sourceAccountId, fromUserId: p.fromUserId }));
  }
  throw new Error("remind: visibleTo 必须是 'self' / 'family' / MemberId[] / 昵称数组（R2）");
}