/**
 * inbound 长轮询（照搬 code-bot prototype/ilink-echo|relay.mjs 的 getupdates 循环，按 #5 报告 §4.5 升级）。
 * P6：游标成功且非空才替换（防清空/防漏）；35s 超时静默续轮。
 * #5：采纳服务端 longpolling_timeout_ms 用于下一轮。
 * P8：-14 视为 token 失效 → 停该账号请求、返回 sessionExpired（由上层决定重登提示）。
 */
import { apiPost, parseJson, CHANNEL_VERSION, BOT_AGENT, type FetchLike } from "./protocol.ts";

export interface InboundTextMessage {
  fromUserId: string;
  text: string;
  contextToken?: string;
  raw: unknown;
}

export interface PollOnceParams {
  baseUrl: string;
  token: string;
  cursor: string;
  timeoutMs: number;
  accountId: string;
  boundUserId: string;
  fetchImpl?: FetchLike;
}

export interface PollOnceResult {
  cursor: string; // 新游标（仅成功且非空时替换）
  nextTimeoutMs: number; // 采纳服务端 longpolling_timeout_ms，缺省保持原值
  messages: InboundTextMessage[];
  sessionExpired: boolean; // -14
  failed: boolean; // 网络/解析失败
}

export async function pollOnce(p: PollOnceParams): Promise<PollOnceResult> {
  let body: string;
  try {
    const res = await apiPost(
      p.baseUrl,
      "ilink/bot/getupdates",
      {
        get_updates_buf: p.cursor,
        base_info: { channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT },
      },
      p.token,
      p.timeoutMs,
      p.fetchImpl,
    );
    body = res.body;
  } catch (err) {
    // P6：35s 长轮询超时（AbortError）是正常控制流，静默续轮、不视为失败
    if (err instanceof Error && err.name === "AbortError") {
      return { cursor: p.cursor, nextTimeoutMs: p.timeoutMs, messages: [], sessionExpired: false, failed: false };
    }
    console.error("[!] 轮询出错:", String(err));
    return { cursor: p.cursor, nextTimeoutMs: p.timeoutMs, messages: [], sessionExpired: false, failed: true };
  }
  const resp = parseJson<Record<string, unknown>>(body, "getupdates") as
    | (Record<string, unknown> & { msgs?: unknown[]; get_updates_buf?: unknown; longpolling_timeout_ms?: unknown; ret?: unknown; errcode?: unknown })
    | null;

  if (resp == null) return { cursor: p.cursor, nextTimeoutMs: p.timeoutMs, messages: [], sessionExpired: false, failed: true };

  if (resp.errcode === -14) {
    return { cursor: p.cursor, nextTimeoutMs: p.timeoutMs, messages: [], sessionExpired: true, failed: false };
  }

  // 业务码非 0 视作一次异常响应（不替换游标）
  const ret = resp.ret;
  if (ret !== undefined && ret !== 0) {
    console.error("[!] getupdates ret 异常:", JSON.stringify(resp).slice(0, 300));
    return { cursor: p.cursor, nextTimeoutMs: p.timeoutMs, messages: [], sessionExpired: false, failed: true };
  }

  const newCursor = typeof resp.get_updates_buf === "string" && resp.get_updates_buf !== ""
    ? resp.get_updates_buf
    : p.cursor;
  const nextTimeoutMs =
    typeof resp.longpolling_timeout_ms === "number" && resp.longpolling_timeout_ms > 0
      ? resp.longpolling_timeout_ms
      : p.timeoutMs;

  const messages: InboundTextMessage[] = [];
  for (const rawMsg of resp.msgs ?? []) {
    const msg = rawMsg as Record<string, any>;
    // 只收绑定者本人的用户消息（P3：私聊私有；防群聊误收）
    if (msg.message_type !== 1) continue;
    if (msg.from_user_id !== p.boundUserId) continue;
    const item = msg.item_list?.[0];
    if (!item || item.type !== 1 || !item.text_item?.text) continue;
    messages.push({
      fromUserId: msg.from_user_id,
      text: item.text_item.text,
      contextToken: msg.context_token,
      raw: msg,
    });
  }

  return { cursor: newCursor, nextTimeoutMs, messages, sessionExpired: false, failed: false };
}