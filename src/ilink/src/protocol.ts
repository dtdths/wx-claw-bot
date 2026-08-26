/**
 * iLink 协议层 HTTP 封装（照搬 code-bot service/lib/ilink.mjs + prototype/ilink-echo.mjs）。
 * 依赖：仅 node 内置 fetch（Node ≥24 全局）。零第三方运行时依赖（ADR-0004 L1）。
 * 依据：官方插件 openclaw-weixin@2.4.6 源码；避坑见 docs/research/ilink-pitfalls-recheck.md（P1/P2/P5/P6/P7/P8）。
 */
import crypto from "node:crypto";

export const FIXED_BASE_URL = "https://ilinkai.weixin.qq.com";
export const ILINK_APP_ID = "bot";
export const CHANNEL_VERSION = "2.4.6";
export const BOT_AGENT = "wx-claw-bot/0.1.0";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** iLink-App-ClientVersion: uint32 0x00MMNNPP（高位 8bit 固定 0），缺段补 0 */
export function buildClientVersion(v: string): number {
  const [major = 0, minor = 0, patch = 0] = v.split(".").map(Number);
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff);
}

/** X-WECHAT-UIN：随机 uint32 → 十进制字符串 → base64（每次请求随机，防重放） */
export function randomWechatUin(): string {
  const uint32 = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf-8").toString("base64");
}

export type HttpResult = { status: number; body: string };

/** 请求头（P1 语义依赖完整模板，头不含 token 时留空 Authorization） */
export function buildHeaders(token?: string | null): Record<string, string> {
  const h: Record<string, string> = {
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": randomWechatUin(),
    "iLink-App-Id": ILINK_APP_ID,
    "iLink-App-ClientVersion": String(buildClientVersion(CHANNEL_VERSION)),
  };
  if (token?.trim()) h.Authorization = `Bearer ${token.trim()}`;
  return h;
}

/** fetch 注入位（测试/未来代理用；默认全局 fetch） */
export type FetchLike = typeof fetch;

/** GET：长轮询响应可能被服务器 hold，默认 35s（P6），支持 abort */
export async function apiGet(
  baseUrl: string,
  endpoint: string,
  token?: string | null,
  timeoutMs = 35_000,
  fetchImpl: FetchLike = fetch,
): Promise<HttpResult> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${baseUrl}/${endpoint}`, {
      headers: buildHeaders(token),
      signal: ctl.signal,
    });
    return { status: res.status, body: await res.text() };
  } finally {
    clearTimeout(t);
  }
}

/** POST：短请求默认 20s */
export async function apiPost(
  baseUrl: string,
  endpoint: string,
  body: unknown,
  token?: string | null,
  timeoutMs = 20_000,
  fetchImpl: FetchLike = fetch,
): Promise<HttpResult> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${baseUrl}/${endpoint}`, {
      method: "POST",
      headers: buildHeaders(token),
      body: JSON.stringify(body),
      signal: ctl.signal,
    });
    return { status: res.status, body: await res.text() };
  } finally {
    clearTimeout(t);
  }
}

/** 响应 JSON 解析：非 JSON 返回 null（调用方按协议语义处理） */
export function parseJson<T = unknown>(text: string, label: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    console.error(`[!] ${label} 响应非 JSON:`, String(text).slice(0, 200));
    return null;
  }
}