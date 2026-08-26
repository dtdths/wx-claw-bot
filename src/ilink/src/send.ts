/**
 * sendmessage 发送（照搬 code-bot service/lib/ilink.mjs sendTextMessage）。
 * P1：BOT 完整模板（message_type=2 / message_state=2 / client_id 必带，缺了被静默丢弃）。
 * P2：受理即有 message_id，不代表送达；仅当 ret 为显式非 0 数字视为失败。
 */
import crypto from "node:crypto";
import { apiPost, parseJson, CHANNEL_VERSION, BOT_AGENT, type FetchLike } from "./protocol.ts";

export interface SendParams {
  baseUrl: string;
  token: string;
  toUserId: string;
  contextToken?: string | undefined;
  text: string;
  clientId?: string | undefined;
}

export type SendOutcome = { ok: boolean; resp: unknown };

export async function sendTextMessage(
  p: SendParams,
  fetchImpl: FetchLike = fetch,
): Promise<SendOutcome> {
  const body = {
    msg: {
      from_user_id: "",
      to_user_id: p.toUserId,
      client_id: p.clientId ?? `ilink-bot-${crypto.randomUUID()}`,
      message_type: 2, // BOT
      message_state: 2, // FINISH
      context_token: p.contextToken ?? undefined,
      item_list: p.text ? [{ type: 1, text_item: { text: p.text } }] : undefined,
    },
    base_info: { channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT },
  };
  const res = await apiPost(p.baseUrl, "ilink/bot/sendmessage", body, p.token, 20_000, fetchImpl);
  const sr = parseJson<{ ret?: number; errmsg?: string; message_id?: string }>(res.body, "sendmessage");
  const ok = sr == null || sr.ret === 0 || (sr.ret === undefined && sr.message_id !== undefined);
  return { ok, resp: sr };
}