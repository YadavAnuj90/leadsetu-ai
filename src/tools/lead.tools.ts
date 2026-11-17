import { Injectable } from '@nestjs/common';
import type { AIToolCall, AIToolResult } from '../types/contracts';
import { ApprovalPolicy } from '../policies/approval.policy';
import { PermissionPolicy } from '../policies/permission.policy';

@Injectable()
export class LeadTools {
  constructor(
    private readonly approvalPolicy: ApprovalPolicy,
    private readonly permissionPolicy: PermissionPolicy,
  ) {}

  proposeLeadUpdate(
    role: string | undefined,
    args: {
      leadId: string;
      status?: string;
      aiScore?: number;
      city?: string;
      notes?: string;
    },
  ): AIToolCall {
    this.permissionPolicy.assertToolAllowed(role, 'update_lead');
    const decision = this.approvalPolicy.evaluateTool('update_lead', args);
    return {
      tool: 'update_lead',
      args,
      requiresApproval: decision.requiresApproval,
    };
  }

  executeSafeDraft(call: AIToolCall): AIToolResult {
    return {
      tool: call.tool,
      success: true,
      data: {
        status: call.requiresApproval ? 'pending_human_approval' : 'ready',
        payload: call.args,
      },
    };
  }
}
