/**
 * invite_member：邀请新微信绑定为家庭账号（M4/M5——不是微信群二维码，协议无群聊 P4）。
 * 生产走 ilink get_bot_qrcode：只外发 qrcode_img_content（URL 文本，研报 §二），
 * qrcode 敏感凭据不外发、不落记忆。结果私发 asker（visibleTo:['self']）由 agent 编排；
 * 新人绑定后广播系统通知在 agent 层。
 * ⚠️ 接线位：D11 Ilink 无 get_bot_qrcode，经 deps.getInviteQr 宿主注入（见 report 评审点）。
 */
import type { ToolContract } from "@wx-claw-bot/contracts";
import type { ToolDeps } from "../../deps.ts";

export interface InviteMemberResult {
  qrUrl: string;
  hint: string;
}

export function createTool(deps: ToolDeps): ToolContract {
  return {
    name: "invite_member",
    describe: "生成新成员绑定二维码（邀请新微信绑定为家庭账号）；结果私发创建者（M5）",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    invoke: () => inviteMember(deps),
  };
}

export async function inviteMember(deps: ToolDeps): Promise<InviteMemberResult> {
  if (!deps.getInviteQr) {
    throw new Error("invite_member: 未注入 getInviteQr（D11 无 get_bot_qrcode，接线在宿主/深化票）");
  }
  const { url } = await deps.getInviteQr();
  return {
    qrUrl: url, // 只外发 URL 文本；getInviteQr 内部的 qrcode 敏感字段到此为止
    hint: "扫码即可绑定为新成员账号（v1 文本下发二维码链接，自行生成图片）",
  };
}