import { Injectable } from '@nestjs/common';
import type { AIToolCall, AIToolResult } from '../types/contracts';
import { ApprovalPolicy } from '../policies/approval.policy';
import { PermissionPolicy } from '../policies/permission.policy';

@Injectable()
export class DealTools {
  constructor(
    private readonly approvalPolicy: ApprovalPolicy,
    private readonly permissionPolicy: PermissionPolicy,
  ) {}

  proposeDealStageMove(
    role: string | undefined,
    args: {
      dealId: string;
      stage: string;
      amountInr?: number;
      reason?: string;
    },
  ): AIToolCall {
    const toolName = args.stage === 'won' ? 'update_deal_won' : 'move_deal_stage';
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
        proposed: call.args,
      },
    };
  }
}
