/**
 * D11 Ilink 门面实现：组装存储 + 协议 + 扫码 + 轮询，向 agent 暴露
 * accounts/login/logout/send/on 事件订阅。
 * 边界（ADR-0001 D1）：本层只懂不透明 accountId，不做多用户识别；
 * context_token 留本层按「账号+用户」映射（P5），到 agent 的只有 MessageEvent。
 */
import type { AccountView, Ilink, IlinkEvent, IlinkEventHandler, LoginHandle, SendResult } from "@wx-claw-bot/contracts";
import { isMessageEvent, dedupeKey } from "@wx-claw-bot/contracts";
import { pollOnce } from "./poller.ts";
import { loginNewAccount, type UIAdapter, type StoredAccount as LoginStoredAccount } from "./login.ts";
import { loadCursors, saveCursors, loadAccounts, saveAccounts, type StoredAccount } from "./storage.ts";
import { sendTextMessage } from "./send.ts";
import type { FetchLike } from "./protocol.ts";

export interface ClientOptions {
  accounts?: StoredAccount[];
  cursors?: Record<string, string>;
  ui?: UIAdapter;
  /** 持久化注入位（测试 no-op / 环境替换；缺省走 storage.ts 真实文件） */
  storage?: { saveAccounts: typeof saveAccounts; saveCursors: typeof saveCursors };
}

type HandlerMap = Partial<Record<IlinkEvent["kind"], IlinkEventHandler[]>>;

export class IlinkClient implements Ilink {
  private accountsStore: StoredAccount[];
  private cursors: Record<string, string>;
  private ui: UIAdapter;
  private fetchImpl: FetchLike;
  private handlers: HandlerMap = {};
  private pollIntervalMs: number;
  /** P8：-14 后停手的账号（不无间隔重试；重登后恢复） */
  private stoppedAccounts = new Set<string>();
  /** 每账号采纳的服务端 longpolling_timeout_ms（#5：采纳后用于下一轮） */
  private nextTimeouts: Record<string, number> = {};
  /** 持久化（可注入）：测试 no-op / 环境替换 */
  private persist: { saveAccounts: typeof saveAccounts; saveCursors: typeof saveCursors };

  /** 供运维/测试观察：某账号当前采纳的轮询超时（ms） */
  getNextTimeoutMs(accountId: string): number | undefined {
    return this.nextTimeouts[accountId];
  }

  constructor(opts: ClientOptions = {}, fetchImpl: FetchLike = fetch, pollIntervalMs = 500) {
    this.accountsStore = opts.accounts ?? loadAccounts();
    this.cursors = opts.cursors ?? loadCursors();
    this.ui = opts.ui ?? createCliUI();
    this.fetchImpl = fetchImpl;
    this.pollIntervalMs = pollIntervalMs;
    this.persist = opts.storage ?? { saveAccounts, saveCursors };
  }

  // ---- D11 接口 ----
  async accounts(): Promise<AccountView[]> {
    return this.accountsStore.map((a) => ({
      accountId: a.accountId,
      nick: a.nick,
      online: Boolean(a.contextToken), // 预热后视为在线（P5）
      boundUser: a.userId || null,
    }));
  }

  async login(nick: string): Promise<LoginHandle> {
    const existingTokens = this.accountsStore.map((a) => a.botToken).filter(Boolean);
    const promise = loginNewAccount({ nick, existingTokens, adapter: this.ui, fetchImpl: this.fetchImpl })
      .then((acc: LoginStoredAccount) => {
        const idx = this.accountsStore.findIndex((a) => a.accountId === acc.accountId);
        if (idx >= 0) this.accountsStore[idx] = acc;
        else this.accountsStore.push(acc);
        // 重登成功 → 恢复该账号轮询（清除 P8 停手标记）
        this.stoppedAccounts.delete(acc.accountId);
        this.persist.saveAccounts(this.accountsStore);
        this.emit("notice", { kind: "notice", accountId: acc.accountId, text: `账号 ${nick} 绑定成功` });
        return { ok: true as const, accountId: acc.accountId };
      })
      .catch((err: Error) => {
        this.emit("notice", { kind: "notice", accountId: "", text: `登录失败: ${err.message}` });
        return { ok: false as const, error: "login-timeout" as const };
      });
    return { accountId: `pending-${nick}`, done: promise };
  }

  async logout(accountId: string): Promise<void> {
    this.accountsStore = this.accountsStore.filter((a) => a.accountId !== accountId);
    this.stoppedAccounts.delete(accountId);
    this.persist.saveAccounts(this.accountsStore);
  }

  async send(accountId: string, toUserId: string, text: string, sessionKey: string): Promise<SendResult> {
    const acc = this.accountsStore.find((a) => a.accountId === accountId);
    if (!acc) return { ok: false, error: "not-logged-in" };
    // P8：该账号 -14 失效停手中，拒绝发送（D4 错误码最小集）
    if (this.stoppedAccounts.has(accountId)) return { ok: false, error: "session-expired" };
    // P5：sessionKey = 该会话最近 context_token（agent 只拿不透明小票，不跨账号/用户复用）
    const contextToken = sessionKey || acc.contextToken;
    const r = await sendTextMessage(
      {
        baseUrl: acc.baseUrl,
        token: acc.botToken,
        toUserId,
        ...(contextToken ? { contextToken } : {}),
        text,
      },
      this.fetchImpl,
    );
    if (r.ok) return { ok: true };
    // 诊断增强：携带服务端 errmsg/ret（不改 D4 错误码语义；send-failed 具体原因由此可见）
    const resp = r.resp as { ret?: unknown; errmsg?: unknown } | null | undefined;
    const detail = [
      ...(resp?.ret !== undefined ? [`ret=${String(resp.ret)}`] : []),
      ...(typeof resp?.errmsg === "string" && resp.errmsg ? [resp.errmsg] : []),
    ].join("; ");
    return { ok: false, error: "send-failed", ...(detail ? { detail } : {}) };
  }

  on(event: IlinkEvent["kind"], handler: IlinkEventHandler): void {
    (this.handlers[event] ??= []).push(handler);
  }

  // ---- 内部：轮询循环 ----
  /** 轮询一轮所有账号（测试用；生产走 startPolling 循环） */
  async pollOnceAll(): Promise<void> {
    const changedCursors: Record<string, string> = {};
    for (const acc of this.accountsStore) {
      if (this.stoppedAccounts.has(acc.accountId)) continue; // P8：-14 后停手等人工重登
      const cursor = this.cursors[acc.accountId] ?? "";
      const timeoutMs = this.nextTimeouts[acc.accountId] ?? 45_000;
      const r = await pollOnce({
        baseUrl: acc.baseUrl,
        token: acc.botToken,
        cursor,
        timeoutMs,
        accountId: acc.accountId,
        boundUserId: acc.userId,
        fetchImpl: this.fetchImpl,
      });
      if (r.nextTimeoutMs !== timeoutMs) this.nextTimeouts[acc.accountId] = r.nextTimeoutMs;
      if (r.sessionExpired) {
        // P8：停该账号请求 + 提示重登（不无间隔重试）
        this.stoppedAccounts.add(acc.accountId);
        this.emit("session-expired", { kind: "session-expired", accountId: acc.accountId });
        continue;
      }
      if (r.failed) continue; // 静默，下一轮再试
      if (r.cursor !== cursor) changedCursors[acc.accountId] = r.cursor;
      for (const m of r.messages) {
        // P5：更新按「账号+用户」的最近 context_token 并持久化
        if (m.contextToken && m.contextToken !== acc.contextToken) {
          acc.contextToken = m.contextToken;
          this.persist.saveAccounts(this.accountsStore);
        }
        const event: MessageEventContract = {
          sourceAccountId: acc.accountId,
          fromNick: "", // 昵称映射在 agent（D3）
          fromUserId: m.fromUserId,
          text: m.text,
          type: "text",
          timestamp: new Date().toISOString(),
          sessionKey: m.contextToken ?? "",
        };
        if (isMessageEvent(event)) {
          this.emit("message", { kind: "message", event });
        }
      }
    }
    if (Object.keys(changedCursors).length > 0) {
      this.cursors = { ...this.cursors, ...changedCursors };
      this.persist.saveCursors(this.cursors);
    }
  }

  /** 常驻轮询：每个账号独立 catch，单账号异常不影响他号 */
  async startPolling(): Promise<never> {
    // eslint-disable-next-line no-constant-condition
    while (true) {
      try {
        await this.pollOnceAll();
      } catch (err) {
        console.error("[!] 轮询循环异常:", String(err));
      }
      await new Promise((r) => setTimeout(r, this.pollIntervalMs));
    }
  }

  private emit(kind: IlinkEvent["kind"], payload: IlinkEvent) {
    for (const h of this.handlers[kind] ?? []) {
      try {
        h(payload);
      } catch (err) {
        console.error(`[!] ${kind} handler 异常:`, String(err));
      }
    }
  }
}

// 避免在类型位循环引用：MessageEvent 契约形状（D3）
import type { MessageEvent as MessageEventContract } from "@wx-claw-bot/contracts";

/** CLI 默认 UIAdapter（D11：二维码渲染/配对码输入的注入插口，CLI 实现；未来管理页另实现注入） */
export function createCliUI(): UIAdapter {
  return {
    async renderQr(content) {
      try {
        const { default: qrterm } = await import("qrcode-terminal");
        qrterm.generate(content, { small: true });
      } catch {
        console.log("[i] 未安装 qrcode-terminal，请手动打开以下链接生成二维码后扫描：");
      }
      console.log(`\n[i] 二维码内容链接: ${content}\n`);
    },
    async readVerifyCode(prompt) {
      // 复用 code-bot readStdinLine 语义
      return new Promise((resolve) => {
        process.stdout.write(prompt);
        let buf = "";
        const onData = (chunk: Buffer | string) => {
          buf += chunk.toString();
          if (buf.includes("\n")) {
            process.stdin.removeListener("data", onData);
            process.stdin.pause();
            resolve(buf.trim());
          }
        };
        process.stdin.resume();
        process.stdin.setEncoding("utf-8");
        process.stdin.on("data", onData);
      });
    },
  };
}