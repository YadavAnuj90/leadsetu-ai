import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { ForbiddenException } from '@nestjs/common';
import { AiGatewayModule } from '../src/gateway/ai-gateway.module';
import { AiGatewayService } from '../src/gateway/ai-gateway.service';
import { BudgetExceededError, BudgetPolicy } from '../src/policies/budget.policy';
import { ApprovalPolicy } from '../src/policies/approval.policy';
import { runEvaluationSuite } from '../src/evaluation/eval-runner';
import type {
  BeatPlanResult,
  CallAuditResult,
  CreditRiskResult,
  DealerRfqResult,
  VoiceToCrmResult,
} from '../src/types/contracts';

describe('Leadsetu AI Gateway & 3 Pillars Suite', () => {
  let gateway: AiGatewayService;
  let approvalPolicy: ApprovalPolicy;
  let budgetPolicy: BudgetPolicy;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        AiGatewayModule,
      ],
    }).compile();

    gateway = mod.get(AiGatewayService);
    approvalPolicy = mod.get(ApprovalPolicy);
    budgetPolicy = mod.get(BudgetPolicy);
  });

  it('reports healthy gateway status & all 3 pillars', () => {
    const health = gateway.getHealth();
    expect(health.status).toBe('ok');
    expect(health.service).toBe('leadsetu-ai');
    expect(health.pillars).toHaveLength(3);
  });

  it('Pillar 1: computes credit risk score, Hinglish vaada extraction, and Udhaar reminder', async () => {
    const riskRes = await gateway.executeTask({
      tenantId: 't-pillar1',
      userId: 'u-owner',
      userRole: 'owner',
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
    });

    const structured = riskRes.structured as unknown as CreditRiskResult;
    expect(structured.riskScore).toBeGreaterThanOrEqual(55);
    expect(['HIGH', 'CRITICAL']).toContain(structured.riskTier);
    expect(structured.extractedPromise.hasPromise).toBe(true);
    expect(structured.extractedPromise.promisedAmountInr).toBe(50000);
    expect(structured.extractedPromise.promisedTimeline?.toLowerCase()).toBe('monday');

    const reminderRes = await gateway.executeTask({
      tenantId: 't-pillar1',
      userId: 'u-owner',
      userRole: 'owner',
      task: 'udhaar_reminder_draft',
      context: {
        dealerName: 'Shree Ganesh Hardware',
        invoiceNumber: 'INV-2026-104',
        overdueInr: 190000,
        overdueDays: 38,
        language: 'hinglish',
      },
    });
    expect(reminderRes.result).toContain('1,90,000');
    expect(reminderRes.result).toContain('INV-2026-104');
    expect(reminderRes.structured?.requiresApproval).toBe(true);
  });

  it('Pillar 2: extracts Hinglish voice-to-CRM fields and catches call compliance risks', async () => {
    const voiceRes = await gateway.executeTask({
      tenantId: 't-pillar2',
      userId: 'u-rep1',
      userRole: 'agent',
      task: 'voice_to_crm_extract',
      context: {
        leadId: 'lead-101',
        leadOrDealerName: 'Rajesh Gupta',
        transcript:
          'Aaj Sector 62 mein Rajesh Gupta ji se baat hui. Unhe 200 box corrugated sheets chahiye GST bill ke saath, 1.8 lakh ka quote diya, 15 din credit maang rahe hain, kal subah 11 baje order confirm karenge.',
      },
    });

    const voiceData = voiceRes.structured as unknown as VoiceToCrmResult;
    expect(voiceData.languageDetected).toBe('hinglish');
    expect(voiceData.leadUpdate.moqUnits).toBe(200);
    expect(voiceData.leadUpdate.quotedValueInr).toBe(180000);
    expect(voiceData.leadUpdate.gstIncluded).toBe(true);
    expect(voiceData.leadUpdate.paymentTerms).toMatch(/15 din credit/i);

    const auditRes = await gateway.executeTask({
      tenantId: 't-pillar2',
      userId: 'u-mgr',
      userRole: 'manager',
      task: 'call_audit_score',
      context: {
        repName: 'Rohit',
        transcript:
          'Sir 50 box de denge, aap chahe toh kacha bill le lo cash adjustment mein, kal phone karte hain.',
      },
    });
    const audit = auditRes.structured as unknown as CallAuditResult;
    expect(audit.verdict).toBe('COMPLIANCE_FLAG');
    expect(audit.complianceFlags.length).toBeGreaterThan(0);
  });

  it('Pillar 3: parses WhatsApp dealer RFQ multi-SKU lines and builds prioritized field beat route', async () => {
    const rfqRes = await gateway.executeTask({
      tenantId: 't-pillar3',
      userId: 'u-rep2',
      userRole: 'agent',
      task: 'dealer_rfq_parse',
      context: {
        dealerName: 'Mahalaxmi Traders',
        message:
          'Bhai urgent 50 box 12mm ply aur 20 sheet laminate bhej do Noida Sec 62, GST bill ke saath rate batao.',
      },
    });
    const rfq = rfqRes.structured as unknown as DealerRfqResult;
    expect(rfq.isRfq).toBe(true);
    expect(rfq.urgency).toBe('urgent');
    expect(rfq.gstInvoiceRequested).toBe(true);
    expect(rfq.lineItems.length).toBeGreaterThanOrEqual(2);
    expect(rfq.deliveryCity).toMatch(/Noida/i);

    const beatRes = await gateway.executeTask({
      tenantId: 't-pillar3',
      userId: 'u-rep2',
      userRole: 'agent',
      task: 'beat_route_plan',
      context: {
        dateLabel: '2026-11-16',
        stops: [
          {
            id: 'd1',
            dealerName: 'Small Routine Shop',
            areaCluster: 'Ghaziabad',
            overdueInr: 0,
            openDealValueInr: 15000,
          },
          {
            id: 'd2',
            dealerName: 'High Recovery Dealer',
            areaCluster: 'Noida Sec 62',
            overdueInr: 320000,
            overdueDays: 42,
            openDealValueInr: 150000,
          },
        ],
      },
    });
    const plan = beatRes.structured as unknown as BeatPlanResult;
    expect(plan.orderedStops[0].id).toBe('d2');
    expect(plan.totalRecoverableInr).toBe(320000);
  });

  it('enforces tenant-isolated RAG Q&A, RBAC policies, ApprovalPolicy, and BudgetPolicy', async () => {
    await gateway.indexKnowledge('t-rag-a', [
      {
        entityType: 'lead',
        entityId: 'L-901',
        text: 'Apex Auto Components Gurugram needs 500 CNC spare kits, GSTIN 06AABCA1234D1Z5.',
      },
    ]);
    await gateway.indexKnowledge('t-rag-b', [
      {
        entityType: 'lead',
        entityId: 'L-902',
        text: 'Secret Competitor Account in Pune with ₹99,00,000 deal.',
      },
    ]);

    const qaA = await gateway.executeTask({
      tenantId: 't-rag-a',
      userId: 'u-1',
      userRole: 'owner',
      task: 'crm_qa',
      context: { question: 'Which buyer in Gurugram needs CNC spare kits?' },
    });
    expect(qaA.sources?.some((s) => s.entityId === 'L-901')).toBe(true);
    expect(qaA.sources?.some((s) => s.entityId === 'L-902')).toBe(false);

    // Agent cannot execute admin workflow_draft
    await expect(
      gateway.executeTask({
        tenantId: 't-rag-a',
        userId: 'u-agent',
        userRole: 'agent',
        task: 'workflow_draft',
        context: { goal: 'Send daily overdue alert' },
      }),
    ).rejects.toThrow(ForbiddenException);

    // High-risk actions require human approval
    expect(approvalPolicy.evaluateTool('send_whatsapp_broadcast').requiresApproval).toBe(true);
    expect(approvalPolicy.evaluateTool('create_task', { amountInr: 10000 }).requiresApproval).toBe(false);

    // Budget enforcement blocks oversized requests
    expect(() => budgetPolicy.assertWithinBudget('t-rag-a', 9999999)).toThrow(
      BudgetExceededError,
    );
  });

  it('passes default evaluation suite across core + 3 pillars', async () => {
    const evalResult = await runEvaluationSuite(gateway, 't-eval-suite');
    expect(evalResult.passed).toBe(evalResult.total);
  });
});
