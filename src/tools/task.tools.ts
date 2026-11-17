import { Injectable } from '@nestjs/common';
import type { AIToolCall, AIToolResult } from '../types/contracts';
import { ApprovalPolicy } from '../policies/approval.policy';
import { PermissionPolicy } from '../policies/permission.policy';

@Injectable()
export class TaskTools {
  constructor(
    private readonly approvalPolicy: ApprovalPolicy,
    private readonly permissionPolicy: PermissionPolicy,
  ) {}

  proposeFollowUpTask(
    role: string | undefined,
    args: {
      title: string;
      dueHint?: string;
      priority?: 'high' | 'medium' | 'low';
      entityType?: string;
      entityId?: string;
    },
  ): AIToolCall {
    this.permissionPolicy.assertToolAllowed(role, 'create_task');
    const decision = this.approvalPolicy.evaluateTool('create_task', args);
    return {
      tool: 'create_task',
      args,
      requiresApproval: decision.requiresApproval,
    };
  }

  toResult(call: AIToolCall): AIToolResult {
    return {
      tool: call.tool,
      success: true,
      data: call.args,
    };
  }
}
