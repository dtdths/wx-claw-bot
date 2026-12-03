/**
 * 首批 builtin 工具目录（M4 四工具；M6 纪律②：deps 注入、不碰 agent 全局状态）。
 * 每工具独立目录 src/agent/src/tools/builtin/<name>/，index.ts 导出 createTool(deps)→ToolContract
 * （单形态，见 registry 扫描器）。
 */
export type { ToolDeps, TimerDeps, SearchDeps, WebSearchResult } from "../deps.ts";