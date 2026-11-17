import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AITask, AIUsageRecord } from '../types/contracts';

export class BudgetExceededError extends HttpException {
  constructor(message: string) {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        error: 'BudgetExceededError',
        message,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

interface TenantUsageBucket {
  dayKey: string;
  monthKey: string;
  dailyTokens: number;
  monthlyTokens: number;
  dailyCalls: number;
  monthlyCalls: number;
  estimatedCostUsd: number;
  recent: AIUsageRecord[];
}

const MODEL_USD_PER_1K: Record<string, number> = {
  'gemini-3.8-flash': 0.0004,
  'gemini-3.6-flash': 0.00035,
  'gemini-3.5-flash': 0.00035,
  'gemini-3.5-flash-lite': 0.00015,
  'gemini-3.1-flash-lite-preview': 0.00015,
  'gemini-flash-lite-latest': 0.00015,
  'gemini-3-flash-preview': 0.00035,
  'gemini-1.5-pro': 0.0025,
  'gemini-1.5-flash': 0.00035,
  'gpt-4o-mini': 0.00045,
  'claude-3-5-haiku-latest': 0.001,
  'leadsetu-heuristic-v1': 0,
};

@Injectable()
export class BudgetPolicy {
  private readonly defaultDailyBudget: number;
  private readonly defaultMonthlyBudget: number;
  private readonly usageByTenant = new Map<string, TenantUsageBucket>();

  constructor(private readonly configService: ConfigService) {
    this.defaultDailyBudget = Number(
      this.configService.get<string>('DEFAULT_DAILY_TOKEN_BUDGET') || 50000,
    );
    this.defaultMonthlyBudget = Number(
      this.configService.get<string>('DEFAULT_MONTHLY_TOKEN_BUDGET') || 500000,
    );
  }

  private getKeys() {
    const now = new Date();
    const dayKey = now.toISOString().slice(0, 10);
    const monthKey = now.toISOString().slice(0, 7);
    return { dayKey, monthKey };
  }

  private getOrResetBucket(tenantId: string): TenantUsageBucket {
    const { dayKey, monthKey } = this.getKeys();
    const existing = this.usageByTenant.get(tenantId);
    if (!existing) {
      const fresh: TenantUsageBucket = {
        dayKey,
        monthKey,
        dailyTokens: 0,
        monthlyTokens: 0,
        dailyCalls: 0,
        monthlyCalls: 0,
        estimatedCostUsd: 0,
        recent: [],
      };
      this.usageByTenant.set(tenantId, fresh);
      return fresh;
    }
    if (existing.dayKey !== dayKey) {
      existing.dayKey = dayKey;
      existing.dailyTokens = 0;
      existing.dailyCalls = 0;
    }
    if (existing.monthKey !== monthKey) {
      existing.monthKey = monthKey;
      existing.monthlyTokens = 0;
      existing.monthlyCalls = 0;
      existing.estimatedCostUsd = 0;
      existing.recent = [];
    }
    return existing;
  }

  assertWithinBudget(tenantId: string, requestedMaxTokens = 1000): void {
    const bucket = this.getOrResetBucket(tenantId);
    if (bucket.dailyTokens + requestedMaxTokens > this.defaultDailyBudget) {
      throw new BudgetExceededError(
        `Daily AI token budget exceeded for workspace (${bucket.dailyTokens}/${this.defaultDailyBudget} tokens).`,
      );
    }
    if (bucket.monthlyTokens + requestedMaxTokens > this.defaultMonthlyBudget) {
      throw new BudgetExceededError(
        `Monthly AI token budget exceeded for workspace (${bucket.monthlyTokens}/${this.defaultMonthlyBudget} tokens).`,
      );
    }
  }

  recordUsage(input: {
    tenantId: string;
    userId: string;
    task: AITask;
    model: string;
    promptTokens: number;
    completionTokens: number;
  }): AIUsageRecord {
    const bucket = this.getOrResetBucket(input.tenantId);
    const totalTokens = input.promptTokens + input.completionTokens;
    const ratePer1k = MODEL_USD_PER_1K[input.model] ?? 0.0005;
    const costEstimateUsd = Number(((totalTokens / 1000) * ratePer1k).toFixed(6));

    bucket.dailyTokens += totalTokens;
    bucket.monthlyTokens += totalTokens;
    bucket.dailyCalls += 1;
    bucket.monthlyCalls += 1;
    bucket.estimatedCostUsd = Number(
      (bucket.estimatedCostUsd + costEstimateUsd).toFixed(6),
    );

    const record: AIUsageRecord = {
      tenantId: input.tenantId,
      userId: input.userId,
      task: input.task,
      model: input.model,
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
      totalTokens,
      costEstimateUsd,
      createdAt: new Date().toISOString(),
    };
    bucket.recent = [record, ...bucket.recent].slice(0, 50);
    return record;
  }

  getTenantUsage(tenantId: string) {
    const bucket = this.getOrResetBucket(tenantId);
    return {
      tenantId,
      dayKey: bucket.dayKey,
      monthKey: bucket.monthKey,
      dailyTokensUsed: bucket.dailyTokens,
      dailyTokenLimit: this.defaultDailyBudget,
      monthlyTokensUsed: bucket.monthlyTokens,
      monthlyTokenLimit: this.defaultMonthlyBudget,
      dailyCalls: bucket.dailyCalls,
      monthlyCalls: bucket.monthlyCalls,
      estimatedCostUsd: bucket.estimatedCostUsd,
      recentRecords: bucket.recent,
    };
  }
}
