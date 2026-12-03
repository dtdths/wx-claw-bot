import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mkdtempSync } from "node:fs";
import {
  loadAccounts,
  saveAccounts,
  loadCursors,
  saveCursors,
  setPaths,
  type StoredAccount,
} from "../src/storage.ts";

function tmpDir() {
  return mkdtempSync(path.join(os.tmpdir(), "ilink-storage-"));
}

const ACCOUNT: StoredAccount = {
  nick: "小明",
  botToken: "tok-1",
  accountId: "bot-1",
  baseUrl: "https://x",
  userId: "u-1",
  savedAt: "2026-08-26T00:00:00.000Z",
};

test("storage: 保存/读取账号，文件权限 0600", () => {
  const dir = tmpDir();
  setPaths(path.join(dir, "accounts.json"), path.join(dir, "cursors.json"));
  saveAccounts([ACCOUNT]);
  assert.deepEqual(loadAccounts(), [ACCOUNT]);
  const mode = fs.statSync(path.join(dir, "accounts.json")).mode & 0o777;
  assert.equal(mode, 0o600, "账号文件含 bot_token，必须 0600");
});

test("storage: 文件不存在时读为空（静默）", () => {
  const dir = tmpDir();
  setPaths(path.join(dir, "nope.json"), path.join(dir, "nope2.json"));
  assert.deepEqual(loadAccounts(), []);
  assert.deepEqual(loadCursors(), {});
});

test("storage: 游标持久化往返", () => {
  const dir = tmpDir();
  setPaths(path.join(dir, "a.json"), path.join(dir, "c.json"));
  saveCursors({ "bot-1": "cursor-1" });
  assert.deepEqual(loadCursors(), { "bot-1": "cursor-1" });
  const mode = fs.statSync(path.join(dir, "c.json")).mode & 0o777;
  assert.equal(mode, 0o600, "游标文件同样 0600");
});

test("storage: 默认路径可用（进程环境变量覆盖）", async () => {
  // 只验证导出存在且函数可调（默认路径由 env 决定，测试环境不落盘）
  const { accountsFile, cursorsFile } = await import("../src/storage.ts");
  assert.equal(typeof accountsFile(), "string");
  assert.equal(typeof cursorsFile(), "string");
  setPaths("", "");
});