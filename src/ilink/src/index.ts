export { IlinkClient, createCliUI } from "./client.ts";
export { loginNewAccount, requestQr, type UIAdapter, type StoredAccount as LoginStoredAccount } from "./login.ts";
export { pollOnce, type InboundTextMessage, type PollOnceParams, type PollOnceResult } from "./poller.ts";
export { sendTextMessage, type SendParams, type SendOutcome } from "./send.ts";
export {
  loadAccounts,
  saveAccounts,
  loadCursors,
  saveCursors,
  accountsFile,
  cursorsFile,
  type StoredAccount,
} from "./storage.ts";
export { apiGet, apiPost, parseJson, buildHeaders, buildClientVersion, sleep, FIXED_BASE_URL } from "./protocol.ts";