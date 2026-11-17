import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import type { AITask } from '../types/contracts';

const ADMIN_ONLY_TASKS = new Set<AITask>(['workflow_draft']);
const RESTRICTED_TOOL_BY_ROLE: Record<string, string[]> = {
  agent: ['credit_hold_override', 'bulk_campaign_launch', 'delete_lead'],
  manager: ['delete_lead'],
};

@Injectable()
export class PermissionPolicy {
  private readonly logger = new Logger(PermissionPolicy.name);

  constructor(private readonly configService: ConfigService) {}

  async assertTaskAllowed(input: {
    tenantId: string;
    userId: string;
    userRole?: string;
    task: AITask;
  }): Promise<void> {
    const role = input.userRole || 'agent';
    if (ADMIN_ONLY_TASKS.has(input.task) && role === 'agent') {
      throw new ForbiddenException(
        `Role '${role}' is not permitted to run AI task '${input.task}'.`,
      );
    }

    // Optional live RBAC verification against leadsetu-api when configured
    const apiBase = this.configService.get<string>('LEADSETU_API_URL')?.trim();
    const apiSecret = this.configService
      .get<string>('LEADSETU_API_INTERNAL_SECRET')
      ?.trim();
    if (apiBase && apiSecret && apiSecret !== 'change_me_same_as_api_side') {
      try {
        const normalizedBase = apiBase.replace(/\/+$/, '');
        const checkUrl = normalizedBase.endsWith('/v1')
          ? `${normalizedBase}/internal/permissions/check`
          : `${normalizedBase}/v1/internal/permissions/check`;
        const res = await axios.post<{ allowed: boolean; reason?: string }>(
          checkUrl,
          { tenantId: input.tenantId, userId: input.userId, task: input.task },
          { headers: { 'x-internal-secret': apiSecret }, timeout: 1500 },
        );
        if (res.data && res.data.allowed === false) {
          throw new ForbiddenException(
            res.data.reason || 'Permission denied by leadsetu-api policy.',
          );
        }
      } catch (err) {
        if (err instanceof ForbiddenException) throw err;
        this.logger.debug(
          `Remote permission check skipped (${err instanceof Error ? err.message : 'unavailable'})`,
        );
      }
    }
  }

  assertToolAllowed(role: string | undefined, toolName: string): void {
    const effectiveRole = role || 'agent';
    const denied = RESTRICTED_TOOL_BY_ROLE[effectiveRole] || [];
    if (denied.includes(toolName)) {
      throw new ForbiddenException(
        `Role '${effectiveRole}' cannot execute AI tool '${toolName}'.`,
      );
    }
  }
}
