/**
 * 扫码登录状态机（P7：wait/scaned/need_verifycode/expired/verify_code_blocked/binded_redirect/
 * scaned_but_redirect/confirmed，照搬 code-bot service/lib/ilink.mjs loginNewAccount）。
 * 终端 IO 抽成可注入 UIAdapter（D11：二维码渲染/配对码输入的注入插口，CLI / 未来管理页共用）。
 */
import {
  apiGet,
  apiPost,
  parseJson,
  sleep,
  FIXED_BASE_URL,
  type FetchLike,
} from "./protocol.ts";

/** 登录期 UI 插口（D11；CLI 实现见 ./cli-ui.ts） */
export interface UIAdapter {
  renderQr(contentUrl: string): Promise<void>;
  readVerifyCode(prompt: string): Promise<string>;
}

export interface StoredAccount {
  nick: string;
  botToken: string;
  accountId: string;
  baseUrl: string;
  userId: string;
  contextToken?: string;
  savedAt: string;
}

export interface LoginParams {
  nick: string;
  existingTokens: string[]; // local_token_list（≤10 个本地 bot_token，P7 上送识别已绑定端）
  adapter: UIAdapter;
  fetchImpl?: FetchLike;
}

const QR_EXPIRY_MS = 8 * 60_000;
const MAX_QR_REFRESH = 3;

/** 申请登录二维码（POST + body local_token_list，核对 #5 §3：旧 GET 已过时） */
export async function requestQr(existingTokens: string[], fetchImpl: FetchLike = fetch) {
  const resp = await apiPost(
    FIXED_BASE_URL,
    "ilink/bot/get_bot_qrcode?bot_type=3",
    { local_token_list: existingTokens.slice(0, 10) },
    null,
    20_000,
    fetchImpl,
  );
  const qr = parseJson<{ qrcode?: string; qrcode_img_content?: string }>(resp.body, "get_bot_qrcode");
  if (!qr?.qrcode) throw new Error(`获取二维码失败: HTTP ${resp.status} ${resp.body.slice(0, 300)}`);
  return qr as { qrcode: string; qrcode_img_content?: string };
}

export async function loginNewAccount(p: LoginParams): Promise<StoredAccount> {
  const fetchImpl = p.fetchImpl ?? fetch;
  const qr = await requestQr(p.existingTokens, fetchImpl);
  let qrcode = qr.qrcode!;
  await p.adapter.renderQr(qr.qrcode_img_content ?? qr.qrcode);

  let currentBase = FIXED_BASE_URL;
  let pendingVerifyCode: string | undefined;
  let qrRefreshCount = 1;
  const deadline = Date.now() + QR_EXPIRY_MS;

  while (Date.now() < deadline) {
    let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`;
    if (pendingVerifyCode) endpoint += `&verify_code=${encodeURIComponent(pendingVerifyCode)}`;
    const st = parseJson<Record<string, unknown>>((await apiGet(currentBase, endpoint, null, 35_000, fetchImpl)).body, "get_qrcode_status") ?? {};

    switch (st.status) {
      case "wait":
      case "scaned":
        break;
      case "need_verifycode": {
        const code = await p.adapter.readVerifyCode(
          pendingVerifyCode ? "❌ 配对码不匹配，请重新输入: " : "请输入手机微信显示的数字配对码: ",
        );
        pendingVerifyCode = code;
        continue;
      }
      case "expired":
      case "verify_code_blocked": {
        if (++qrRefreshCount > MAX_QR_REFRESH) throw new Error("二维码多次失效，登录中止，请稍后再试。");
        const r2 = await requestQr(p.existingTokens, fetchImpl);
        qrcode = r2.qrcode!;
        await p.adapter.renderQr(r2.qrcode_img_content ?? r2.qrcode);
        pendingVerifyCode = undefined;
        break;
      }
      case "binded_redirect":
        throw new Error("该微信号已绑定过 bot，请换一个微信号。");
      case "scaned_but_redirect": {
        const host = st.redirect_host as string | undefined;
        if (host) currentBase = `https://${host}`;
        break;
      }
      case "confirmed": {
        if (!st.ilink_bot_id) throw new Error("登录确认但缺少 ilink_bot_id");
        return {
          nick: p.nick,
          botToken: String(st.bot_token),
          accountId: String(st.ilink_bot_id),
          baseUrl: (st.baseurl as string) || currentBase,
          userId: String(st.ilink_user_id),
          savedAt: new Date().toISOString(),
        };
      }
      default:
        if (st.ret !== undefined && st.ret !== 0) {
          console.error("[!] 登录接口返回异常:", JSON.stringify(st).slice(0, 300));
        }
    }
    await sleep(1500);
  }
  throw new Error("登录超时（8 分钟），请重新运行。");
}