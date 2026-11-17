import type { AiGatewayService } from '../gateway/ai-gateway.service';
import type { AITask } from '../types/contracts';

export interface EvalCase {
  id: string;
  task: AITask;
  context: Record<string, unknown>;
  expectContains?: string;
}

export interface EvalCaseResult {
  id: string;
  task: AITask;
  passed: boolean;
  durationMs: number;
  tokensUsed: number;
  preview: string;
}

export const DEFAULT_EVAL_CASES: EvalCase[] = [
  {
    id: 'eval_lead_score_indiamart',
    task: 'lead_score',
    context: {
      name: 'Vikramjit Singh',
      company: 'Apex Auto Components',
      source: 'indiamart',
      estimatedValue: 620000,
      notes: 'Urgent annual CNC spare parts supply, GST bill required',
    },
  },
  {
    id: 'eval_pillar1_credit_risk',
    task: 'credit_risk_score',
    context: {
      dealerName: 'Shree Ganesh Hardware',
      creditLimitInr: 300000,
      outstandingInr: 285000,
      overdueInr: 190000,
      maxOverdueDays: 38,
      orderValueInr: 65000,
      recentPromiseText: 'Bhai Monday tak 50k NEFT kar dunga',
    },
  },
  {
    id: 'eval_pillar2_hinglish_voice',
    task: 'voice_to_crm_extract',
    context: {
      leadOrDealerName: 'Rajesh Gupta',
      transcript:
        'Aaj Noida Sector 62 mein Rajesh Gupta ji se baat hui. Unhe 200 box corrugated sheets chahiye GST bill ke saath. 1.8 lakh ka quote diya hai, 15 din credit maang rahe hain, kal subah 11 baje order confirm karenge.',
    },
  },
  {
    id: 'eval_pillar3_dealer_rfq',
    task: 'dealer_rfq_parse',
    context: {
      dealerName: 'Mahalaxmi Traders',
      message:
        'Bhai urgent 50 box 12mm ply aur 20 sheet laminate bhej do Noida Sec 62, GST bill ke saath rate batao.',
    },
  },
];

export async function runEvaluationSuite(
  gateway: AiGatewayService,
  tenantId = 'eval-tenant',
): Promise<{
  total: number;
  passed: number;
  totalDurationMs: number;
  results: EvalCaseResult[];
}> {
  const results: EvalCaseResult[] = [];
  for (const tc of DEFAULT_EVAL_CASES) {
    const res = await gateway.executeTask({
      tenantId,
      userId: 'eval-runner',
      userRole: 'owner',
      task: tc.task,
      context: tc.context,
    });
    const passed =
      Boolean(res.result && res.result.length > 10) &&
      (!tc.expectContains ||
        res.result.toLowerCase().includes(tc.expectContains.toLowerCase()));
    results.push({
      id: tc.id,
      task: tc.task,
      passed,
      durationMs: res.durationMs,
      tokensUsed: res.tokensUsed,
      preview: res.result.slice(0, 120),
    });
  }

  return {
    total: results.length,
    passed: results.filter((r) => r.passed).length,
    totalDurationMs: results.reduce((s, r) => s + r.durationMs, 0),
    results,
  };
}
