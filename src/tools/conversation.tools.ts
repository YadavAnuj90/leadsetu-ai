import { Injectable } from '@nestjs/common';
import type { AIToolCall, AIToolResult } from '../types/contracts';
import { ApprovalPolicy } from '../policies/approval.policy';
import { PermissionPolicy } from '../policies/permission.policy';

@Injectable()
export class ConversationTools {
  constructor(
    private readonly approvalPolicy: ApprovalPolicy,
    private readonly permissionPolicy: PermissionPolicy,
  ) {}

  proposeWhatsAppSend(
    role: string | undefined,
    args: {
      conversationId?: string;
      phone?: string;
      message: string;
      isBroadcast?: boolean;
      amountInr?: number;
    },
  ): AIToolCall {
    const toolName = args.isBroadcast
      ? 'send_whatsapp_broadcast'
      : 'draft_whatsapp_reply';
    this.permissionPolicy.assertToolAllowed(role, toolName);
    const decision = this.approvalPolicy.evaluateTool(toolName, args);
    return {
      tool: toolName,
      args,
      requiresApproval: decision.requiresApproval,
    };
  }

  toResult(call: AIToolCall): AIToolResult {
    return {
      tool: call.tool,
      success: true,
      data: {
        requiresApproval: call.requiresApproval,
        draft: call.args,
      },
    };
  }
}
