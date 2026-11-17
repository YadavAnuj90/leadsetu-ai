import { Injectable } from '@nestjs/common';

const ALWAYS_REQUIRE_APPROVAL_TOOLS = new Set<string>([
  'send_whatsapp_broadcast',
  'create_gst_invoice',
  'issue_udhaar_reminder',
  'credit_hold_override',
  'update_deal_won',
  'bulk_campaign_launch',
]);

export interface ApprovalDecision {
  requiresApproval: boolean;
  reason: string;
}

@Injectable()
export class ApprovalPolicy {
  evaluateTool(
    toolName: string,
    args: Record<string, unknown> = {},
  ): ApprovalDecision {
    if (ALWAYS_REQUIRE_APPROVAL_TOOLS.has(toolName)) {
      return {
        requiresApproval: true,
        reason: `Tool '${toolName}' modifies customer-facing financial or messaging state and requires human confirmation.`,
      };
    }

    const amount = Number(args.amountInr ?? args.estimatedValue ?? 0);
    if (Number.isFinite(amount) && amount >= 250000) {
      return {
        requiresApproval: true,
        reason: `High-value operation (₹${amount.toLocaleString('en-IN')}) requires human review before execution.`,
      };
    }

    return {
      requiresApproval: false,
      reason: 'Read-only or low-risk CRM draft/update approved automatically.',
    };
  }
}
