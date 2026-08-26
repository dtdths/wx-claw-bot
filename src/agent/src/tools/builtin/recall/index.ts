/**
 * recall：家庭记忆检索（M4/M1）。`{question, target?}` → 先精确（SQL LIKE）再语义（向量），
 * 返回候选素材；LLM 提炼回答在 agent 层（本工具只返回检索结果）。
 * target 为成员昵称过滤（R5 昵称 → 只查该成员的，M1「只查小明的」）。
 */
import type { ToolContract } from "@wx-claw-bot/contracts";
import type { RecallHit } from "../../../memory.ts";
import type { ToolDeps } from "../../deps.ts";

export interface RecallInput {
  question: string;
  /** 成员昵称过滤（可选） */
  target?: string;
}

export interface RecallResult {
  question: string;
  target?: string;
  precise: RecallHit[];
  semantic: RecallHit[];
  /** 语义检索缺模型/失败说明（D7：嵌入模型接深化票；LLM 提炼时应知悉） */
  note?: string;
}

export function createTool(deps: ToolDeps): ToolContract {
  return {
    name: "recall",
    describe: "检索家庭记忆：先精确（聊天记录+家庭档案 LIKE）再语义（向量 top-K），返回候选；回答提炼在 agent 层",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", description: "要回忆的关键内容" },
        target: { type: "string", description: "成员昵称（只查该成员的，M1）" },
      },
      required: ["question"],
    },
    invoke: (input) => recall(deps, input as RecallInput),
  };
}

export async function recall(deps: ToolDeps, input: RecallInput): Promise<RecallResult> {
  const question = String(input.question ?? "").trim();
  if (!question) throw new Error("recall: question 不能为空");
  if (!deps.memory) throw new Error("recall: 未注入 memory（工具依赖经 deps 注入，M6 ②）");
  const precise = input.target
    ? deps.memory.searchPrecise(question, { member: input.target })
    : deps.memory.searchPrecise(question);
  let semantic: RecallHit[] = [];
  let note: string | undefined;
  if (deps.embed) {
    try {
      semantic = deps.memory.searchSemantic(await deps.embed(question), 5);
    } catch (err) {
      note = `语义检索失败（嵌入出错，已降级仅精确）：${String(err)}`;
    }
  } else {
    note = "未接入嵌入模型（D7 深化票），仅精确检索";
  }
  return {
    question,
    ...(input.target ? { target: input.target } : {}),
    precise,
    semantic,
    ...(note ? { note } : {}),
  };
}