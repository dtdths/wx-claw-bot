#!/usr/bin/env node
/**
 * wx-claw-bot CLI（本地扫码实测入口）
 * ---------------------------------------------------------------
 * 用法：
 *   node bin/wx-claw-bot.ts add --nick 小明        # 扫码绑定账号（P7）
 *   node bin/wx-claw-bot.ts add --nick 小明 --relogin  # 同昵称重新扫码（换绑/失效后）
 *   node bin/wx-claw-bot.ts list                   # 列出账号与预热状态（P5）
 *   node bin/wx-claw-bot.ts remove --nick 小明     # 移除账号
 *   node bin/wx-claw-bot.ts run                    # 启动 agent 常驻（记忆/LLM/工具/轮询）
 *
 * 环境：默认经 `node --env-file=.env` 加载（见 package.json scripts）；也可直接 shell 注入。
 * 首次运行：add 每个家人账号 → 每人给自己的 bot 发一句任意话完成预热（P5）→ run。
 */
import { IlinkClient, loadAccounts, requestQr } from "@wx-claw-bot/ilink";
import { MemoryLayer, createAgent, createLLMProvider, deepseekResponsesSearch } from "@wx-claw-bot/agent";
import { createInterface } from "node:readline";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// ---- 参数解析 ----

function parseArgs(argv: string[]): { cmd: string; nick?: string; relogin: boolean } {
  const [cmd = "", ...rest] = argv;
  const getArg = (name: string) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const nick = getArg("--nick");
  return { cmd, ...(nick !== undefined ? { nick } : {}), relogin: rest.includes("--relogin") };
}

// ---- add / list / remove：账号管理（扫码走 IlinkClient 内置 CLI UIAdapter） ----

async function cmdAdd(nick: string, relogin: boolean) {
  const client = new IlinkClient();
  const existing = await client.accounts();
  const dup = existing.find((a) => a.nick === nick);
  if (dup && !relogin) {
    console.error(`[!] 昵称 ${nick} 已绑定 bot=${dup.accountId}。换绑请加 --relogin 重新扫码。`);
    process.exit(1);
  }
  if (dup && relogin) await client.logout(dup.accountId);
  const handle = await client.login(nick);
  const result = await handle.done;
  if (result.ok) {
    console.log(`\n[✓] ${nick} 绑定成功（bot=${result.accountId}）。`);
    console.log(`[i] 下一步：让 ${nick} 给自己的机器人联系人发一句任意话（如"上线"）完成预热（P5）。`);
  } else {
    console.error(`[!] 登录失败: ${result.error}`);
    process.exit(1);
  }
}

async function cmdList() {
  const client = new IlinkClient();
  const accounts = await client.accounts();
  if (accounts.length === 0) {
    console.log("(空) 先用 add --nick X 绑定账号");
    return;
  }
  for (const a of accounts) {
    console.log(`- ${a.nick}: bot=${a.accountId} 在线=${a.online ? "✅" : "❌（待预热）"} 绑定用户=${a.boundUser ?? "?"}`);
  }
  console.log(`\n总计 ${accounts.length} 个账号。`);
}

async function cmdRemove(nick: string) {
  const client = new IlinkClient();
  const accounts = await client.accounts();
  const target = accounts.find((a) => a.nick === nick);
  if (!target) {
    console.error(`[!] 没有昵称 ${nick}`);
    process.exit(1);
  }
  await client.logout(target.accountId);
  console.log(`[i] 已移除 ${nick}（bot=${target.accountId}）。`);
}

// ---- run：组装三层常驻（记忆 / LLM / 工具 / 轮询） ----

async function cmdRun() {
  const ilink = new IlinkClient();
  const accounts = await ilink.accounts();
  if (accounts.length === 0) {
    console.error("[!] 尚未绑定任何账号。先跑 add --nick X 扫码绑定，再 run。");
    process.exit(1);
  }
  console.log(`[*] 家庭账号：${accounts.map((a) => a.nick).join(", ")}`);
  const unbound = accounts.filter((a) => !a.online);
  if (unbound.length > 0) {
    console.log(`[i] 未预热账号（无 context_token，P5）：${unbound.map((a) => a.nick).join(", ")} —— 让他们先给自己的 bot 发一句任意话`);
  }

  // 记忆：默认 <repo>/src/agent/data/memory.db（*.db 已 gitignore）；可经 AGENT_DATA_DIR 改目录
  const dataDir = process.env.AGENT_DATA_DIR
    ? path.resolve(process.env.AGENT_DATA_DIR)
    : path.join(REPO_ROOT, "src", "agent", "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const memory = new MemoryLayer({ dbPath: path.join(dataDir, "memory.db") });

  // LLM：LLM_PROVIDER（deepseek 默认）/ DEEPSEEK_API_KEY（key 只从 env 读）
  let llm;
  try {
    llm = createLLMProvider();
  } catch (err) {
    console.error(`[!] LLM 初始化失败: ${String(err)}`);
    console.error("[i] 检查 .env 里的 DEEPSEEK_API_KEY（node --env-file=.env ...）");
    process.exit(1);
  }

  // 工具依赖（M6 ② 宿主注入；deepseekResponsesSearch 从 env 读 key 与模型）
  const toolDeps = {
    search: (q: string) => deepseekResponsesSearch(q),
    // invite_member：生成新成员绑定二维码（requestQr 用现有 bot_token 上送 local_token_list，
    // 只外发 qrcode_img_content URL；qrcode 敏感凭据不外发不落库——研报 §二）
    getInviteQr: async () => {
      const qr = await requestQr(loadAccounts().map((a) => a.botToken).filter(Boolean));
      return { url: qr.qrcode_img_content ?? qr.qrcode };
    },
  };

  const agent = createAgent({
    ilink,
    memory,
    llm,
    toolDeps,
    logger: console,
    config: { loadMcp: true },
  });
  await agent.start();
  console.log("[*] agent 已启动：全量记忆 → 轻规则受众 → 按需 LLM → 转发/回答。Ctrl+C 退出。\n");

  // 提醒触发回路（M4）：每 10s 检查到点提醒 → 按可见范围发送（agent 无自起计时器，宿主驱动）
  const reminderTickMs = Number(process.env.REMINDER_TICK_MS ?? 10_000);
  const reminderTimer = setInterval(() => {
    agent.runReminderTick().catch((err) => console.error("[!] reminder tick 异常:", String(err)));
  }, reminderTickMs);
  reminderTimer.unref();

  // 生命周期提示（P8：-14 需人工重登）
  ilink.on("session-expired", async (payload) => {
    if (payload.kind === "session-expired") {
      console.error(`\n[!] 账号 ${payload.accountId} token 失效（P8）。请跑 add --nick <对应昵称> --relogin 重新扫码。`);
    }
  });

  // 常驻轮询（含 35s 长轮询静默续轮；-14 自动停该账号，见 ilink client）
  await ilink.startPolling();
}

// ---- main ----

async function main() {
  const { cmd, nick, relogin } = parseArgs(process.argv.slice(2));
  switch (cmd) {
    case "add":
      if (!nick) {
        console.error("用法: node bin/wx-claw-bot.ts add --nick <昵称> [--relogin]");
        process.exit(1);
      }
      await cmdAdd(nick, relogin);
      break;
    case "list":
      await cmdList();
      break;
    case "remove":
      if (!nick) {
        console.error("用法: node bin/wx-claw-bot.ts remove --nick <昵称>");
        process.exit(1);
      }
      await cmdRemove(nick);
      break;
    case "run":
      await cmdRun();
      break;
    default:
      console.log(`用法:
  node bin/wx-claw-bot.ts add --nick X [--relogin]  # 扫码绑定（换绑加 --relogin）
  node bin/wx-claw-bot.ts list                      # 查看账号与预热状态
  node bin/wx-claw-bot.ts remove --nick X           # 移除账号
  node bin/wx-claw-bot.ts run                       # 启动常驻（记忆/LLM/工具/轮询）
建议经 pnpm scripts 运行（自动 --env-file=.env）：
  pnpm account:add|account:list|account:remove|start`);
      process.exit(1);
  }
}

main().catch((err: unknown) => {
  console.error("[!] 意外错误:", err instanceof Error ? err.stack ?? err.message : err);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.question("按回车退出…", () => process.exit(1));
});