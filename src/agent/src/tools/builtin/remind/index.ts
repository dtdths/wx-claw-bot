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
        at: { type: "string", description: "ISO 8601 触发时刻" },
        text: { type: "string", description: "提醒内容" },
        visibleTo: { type: ["string", "array"], description: "R2 受众：'self' 或 MemberId 数组，缺省 'self'" },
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
  const visibleTo = validateAudience(input.visibleTo);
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

function parseAt(raw: unknown): Date {
  if (typeof raw !== "string") throw new Error("remind: at 必须是 ISO 8601 时刻字符串");
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new Error(`remind: 无法解析时间 ${raw}`);
  return d;
}

function validateAudience(raw: unknown): Audience {
  if (raw === undefined) return "self"; // R2 fail-safe
  if (raw === "self") return "self";
  if (Array.isArray(raw) && raw.every((m) => typeof m === "object" && m !== null)) return raw as MemberId[];
  throw new Error("remind: visibleTo 必须是 'self' 或 MemberId 数组（R2）");
}