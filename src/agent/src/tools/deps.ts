/**
 * builtin 工具依赖注入契约（M6 纪律②：工具不碰 agent 全局/内部状态，
 * 所需能力经 deps 注入）。各工具 createTool(deps) 返回 ToolContract。
 */
import type { MemoryLayer, ReminderRecord } from "../memory.ts";

export interface TimerDeps {
  /** 真实定时器留位（首版不做）：注册提醒回调；深化票实现 */
  schedule?: (reminder: ReminderRecord) => void;
  /** 到点触发回调（agent 绑定广播；测试用手动触发 fireDueReminders） */
  fire?: (reminder: ReminderRecord) => void;
}

export interface WebSearchResult {
  url: string;
  title: string;
  snippet?: string;
}

/** websearch 数据源插口（M4：数据源可插拔；生产实现 deepseekResponsesSearch） */
export type SearchDeps = (query: string) => Promise<{ results: WebSearchResult[] }>;

export interface ToolDeps {
  /** 记忆层：builtin 工具读写记忆的入口（缺省由调用方在调用期校验） */
  memory?: MemoryLayer;
  timer?: TimerDeps;
  search?: SearchDeps;
  /** D7 嵌入接口（深化票接模型；缺失时 recall 仅精确检索） */
  embed?: (text: string) => Promise<number[]> | number[];
  /** invite_member：新成员绑定二维码（生产走 ilink get_bot_qrcode 的 URL 文本，见研报 §二） */
  getInviteQr?: () => Promise<{ url: string }>;
}