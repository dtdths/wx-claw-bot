import type { Audience, MemberId, MessageEvent } from "./types.ts";

/** R2：`'self'`（缺省）→ 展开为发起者 id 列表；`MemberId[]` 原样返回。 */
export function expandAudience(audience: Audience, self: MemberId): MemberId[] {
  return audience === "self" ? [self] : audience;
}

/** R2：发送时剔除发起者本人（防自收/自转）。按 `(sourceAccountId, fromUserId)` 二元组判等。 */
export function withoutSender(audience: MemberId[], sender: MemberId): MemberId[] {
  return audience.filter(
    (m) => !(m.sourceAccountId === sender.sourceAccountId && m.fromUserId === sender.fromUserId),
  );
}

/**
 * R6：agent 幂等组合键 `(sourceAccountId, fromUserId, timestamp)`。
 * 分隔符用 NUL（协议 id/ISO 时间戳不可能含），防拼接歧义。
 */
export function dedupeKey(input: {
  sourceAccountId: string;
  fromUserId: string;
  timestamp: string;
}): string {
  return `${input.sourceAccountId}\u0000${input.fromUserId}\u0000${input.timestamp}`;
}

const MESSAGE_EVENT_FIELDS = [
  "sourceAccountId",
  "fromNick",
  "fromUserId",
  "text",
  "type",
  "timestamp",
  "sessionKey",
] as const;

/** D3：运行时形状守卫（inbound 边界用；空串不判非法，语义由调用方定）。 */
export function isMessageEvent(value: unknown): value is MessageEvent {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return MESSAGE_EVENT_FIELDS.every((f) => typeof record[f] === "string");
}