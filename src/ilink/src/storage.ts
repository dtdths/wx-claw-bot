/**
 * 账号/游标持久化（照搬 code-bot service/lib/accounts.mjs + ADR-0004 L3）。
 * - 账号含 bot_token（敏感）：文件 0600，默认 .ilink-accounts.json，必须 gitignore。
 * - 游标默认 .ilink-cursors.json（P6：丢失会重复/漏收）。
 * - 路径可用 ILINK_ACCOUNTS_FILE / ILINK_CURSORS_FILE 覆盖（部署改数据目录不改代码）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface StoredAccount {
  nick: string;
  botToken: string;
  accountId: string;
  baseUrl: string;
  userId: string;
  contextToken?: string;
  savedAt: string;
}

const PKG_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// 测试注入位：默认从 env / 包目录解析
let _accountsFile: string | null = null;
let _cursorsFile: string | null = null;

export function setPaths(accounts: string, cursors: string) {
  _accountsFile = accounts;
  _cursorsFile = cursors;
}

export function accountsFile(): string {
  if (_accountsFile) return _accountsFile;
  return process.env.ILINK_ACCOUNTS_FILE || path.join(PKG_DIR, ".ilink-accounts.json");
}
export function cursorsFile(): string {
  if (_cursorsFile) return _cursorsFile;
  return process.env.ILINK_CURSORS_FILE || path.join(PKG_DIR, ".ilink-cursors.json");
}

function writeFile0600(file: string, data: string) {
  fs.writeFileSync(file, data);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // 某些平台 chmod 不可用；尽力而为
  }
}

export function loadAccounts(): StoredAccount[] {
  try {
    return JSON.parse(fs.readFileSync(accountsFile(), "utf-8"));
  } catch {
    return [];
  }
}
export function saveAccounts(accounts: StoredAccount[]) {
  writeFile0600(accountsFile(), JSON.stringify(accounts, null, 2));
}

/** 游标：accountId → get_updates_buf */
export function loadCursors(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(cursorsFile(), "utf-8"));
  } catch {
    return {};
  }
}
export function saveCursors(cursors: Record<string, string>) {
  writeFile0600(cursorsFile(), JSON.stringify(cursors, null, 2));
}