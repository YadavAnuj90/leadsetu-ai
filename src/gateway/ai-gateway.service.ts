import { BadRequestException, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type {
  AIRequest,
  AIResponse,
  AISource,
  BeatStopInput,
  CallAuditInput,
  CreditRiskInput,
  DealerRfqInput,
  UdhaarReminderInput,
  VoiceNoteRfqQuoteInput,
  VoiceToCrmInput,
  WhatsappCallPostprocessInput,
} from '../types/contracts';
import { BudgetPolicy } from '../policies/budget.policy';
import { PermissionPolicy } from '../policies/permission.policy';
import { ApprovalPolicy } from '../policies/approval.policy';
import { ProviderRouterService } from '../providers/provider-router.service';
import { SalesAssistantAgent } from '../agents/sales-assistant.agent';
import { SupportAssistantAgent } from '../agents/support-assistant.agent';
import { CrmAssistantAgent } from '../agents/crm-assistant.agent';
import { CreditUdhaarService } from '../pillars/credit-udhaar.service';
import { VoiceCrmService } from '../pillars/voice-crm.service';
import { DealerDeskService } from '../pillars/dealer-desk.service';
import { RetrievalService, type KnowledgeChunk } from '../retrieval/retrieval.service';
import { LeadTools } from '../tools/lead.tools';
import { aiRuntimeKeysStorage } from '../providers/ai-runtime-keys.context';
import { DealTools } from '../tools/deal.tools';
import { TaskTools } from '../tools/task.tools';
import { ConversationTools } from '../tools/conversation.tools';

@Injectable()
export class AiGatewayService {
  constructor(
    private readonly budgetPolicy: BudgetPolicy,
    private readonly permissionPolicy: PermissionPolicy,
    private readonly approvalPolicy: ApprovalPolicy,
    private readonly providerRouter: ProviderRouterService,
    private readonly salesAgent: SalesAssistantAgent,
    private readonly supportAgent: SupportAssistantAgent,
    private readonly crmAgent: CrmAssistantAgent,
    private readonly creditUdhaar: CreditUdhaarService,
    private readonly voiceCrm: VoiceCrmService,
    private readonly dealerDesk: DealerDeskService,
    private readonly retrieval: RetrievalService,
    private readonly leadTools: LeadTools,
    private readonly dealTools: DealTools,
    private readonly taskTools: TaskTools,
    private readonly conversationTools: ConversationTools,
  ) {}

  getHealth() {
    return {
      status: 'ok',
      service: 'leadsetu-ai',
      providers: this.providerRouter.getConfiguredProviders(),
      liveLlmConfigured: this.providerRouter.hasLiveLlm(),
      pillars: [
        'pillar_1_credit_control_udhaar_recovery',
        'pillar_2_hinglish_voice_to_crm_call_audit',
        'pillar_3_whatsapp_dealer_desk_field_beats',
      ],
      timestamp: new Date().toISOString(),
    };
  }

  getTenantUsage(tenantId: string) {
    return this.budgetPolicy.getTenantUsage(tenantId);
  }

  async indexKnowledge(tenantId: string, chunks: KnowledgeChunk[]) {
    if (!tenantId) throw new BadRequestException('tenantId is required.');
    const indexedCount = await this.retrieval.indexTenantChunks(
      tenantId,
      chunks || [],
    );
    return { tenantId, totalIndexedChunks: indexedCount };
  }

  async executeTask(req: AIRequest): Promise<AIResponse> {
    return aiRuntimeKeysStorage.run(req.providerKeys || {}, () =>
      this.executeTaskWithRuntimeKeys(req),
    );
  }

  private async executeTaskWithRuntimeKeys(req: AIRequest): Promise<AIResponse> {
    if (!req.tenantId || !req.userId || !req.task) {
      throw new BadRequestException('tenantId, userId, and task are required.');
    }

    const startedAt = Date.now();
    await this.permissionPolicy.assertTaskAllowed({
      tenantId: req.tenantId,
      userId: req.userId,
      userRole: req.userRole,
      task: req.task,
    });
    this.budgetPolicy.assertWithinBudget(req.tenantId, req.maxTokens ?? 700);

    const ctx = req.context || {};
    let resultText = '';
    let structured: Record<string, unknown> | undefined;
    let sources: AISource[] | undefined;
    let model = 'leadsetu-heuristic-v1';
    let provider: AIResponse['provider'] = 'fallback';
    let promptTokens = 20;
    let completionTokens = 20;

    switch (req.task) {
      case 'lead_score': {
        const res = await this.salesAgent.scoreLead(ctx, req.preferredProvider);
        resultText = res.structured.aiInsight;
        structured = res.structured;
        model = res.generation.model;
        provider = res.generation.provider;
        promptTokens = res.generation.promptTokens;
        completionTokens = res.generation.completionTokens;
        break;
      }

      case 'lead_summary': {
        const gen = await this.salesAgent.summarizeLead(
          ctx,
          req.preferredProvider,
        );
        resultText = gen.text;
        model = gen.model;
        provider = gen.provider;
        promptTokens = gen.promptTokens;
        completionTokens = gen.completionTokens;
        break;
      }

      case 'conversation_summary': {
        const gen = await this.supportAgent.summarizeConversation(
          ctx,
          req.preferredProvider,
        );
        resultText = gen.text;
        model = gen.model;
        provider = gen.provider;
        promptTokens = gen.promptTokens;
        completionTokens = gen.completionTokens;
        break;
      }

      case 'reply_draft': {
        const gen = await this.salesAgent.draftReply(
          ctx,
          req.preferredProvider,
        );
        const call = this.conversationTools.proposeWhatsAppSend(req.userRole, {
          conversationId: ctx.conversationId as string | undefined,
          phone: ctx.phone as string | undefined,
          message: gen.text,
          isBroadcast: Boolean(ctx.isBroadcast),
        });
        resultText = gen.text;
        structured = { proposedToolCall: call };
        model = gen.model;
        provider = gen.provider;
        promptTokens = gen.promptTokens;
        completionTokens = gen.completionTokens;
        break;
      }

      case 'next_action': {
        const gen = await this.salesAgent.recommendNextAction(
          ctx,
          req.preferredProvider,
        );
        const taskCall = this.taskTools.proposeFollowUpTask(req.userRole, {
          title: gen.text.slice(0, 120),
          priority: Number(ctx.aiScore || 0) >= 80 ? 'high' : 'medium',
          dueHint: 'Today',
        });
        resultText = gen.text;
        structured = { proposedToolCall: taskCall };
        model = gen.model;
        provider = gen.provider;
        promptTokens = gen.promptTokens;
        completionTokens = gen.completionTokens;
        break;
      }

      case 'crm_qa': {
        const question = String(ctx.question || ctx.query || '').trim();
        if (!question) {
          throw new BadRequestException('context.question is required for crm_qa.');
        }
        const qa = await this.crmAgent.answerQuestion({
          tenantId: req.tenantId,
          question,
          records: Array.isArray(ctx.records) ? ctx.records : undefined,
          preferred: req.preferredProvider,
        });
        resultText = qa.generation.text;
        sources = qa.sources;
        structured = { proposedActions: qa.proposedActions };
        model = qa.generation.model;
        provider = qa.generation.provider;
        promptTokens = qa.generation.promptTokens;
        completionTokens = qa.generation.completionTokens;
        break;
      }

      case 'workflow_draft': {
        const wf = await this.crmAgent.draftWorkflow(ctx, req.preferredProvider);
        resultText = wf.structured.name;
        structured = wf.structured;
        model = wf.generation.model;
        provider = wf.generation.provider;
        promptTokens = wf.generation.promptTokens;
        completionTokens = wf.generation.completionTokens;
        break;
      }

      case 'credit_risk_score': {
        const res = await this.creditUdhaar.scoreCreditRisk(
          ctx as unknown as CreditRiskInput,
          req.preferredProvider,
        );
        const approval = this.approvalPolicy.evaluateTool(
          res.result.recommendedAction === 'hold_dispatch'
            ? 'credit_hold_override'
            : 'credit_check',
          { amountInr: res.result.projectedExposureInr },
        );
        resultText = res.result.summary;
        structured = { ...res.result, approval };
        model = res.generation.model;
        provider = res.generation.provider;
        promptTokens = res.generation.promptTokens;
        completionTokens = res.generation.completionTokens;
        break;
      }

      case 'udhaar_reminder_draft': {
        const res = await this.creditUdhaar.draftUdhaarReminder(
          ctx as unknown as UdhaarReminderInput,
          req.preferredProvider,
        );
        const approval = this.approvalPolicy.evaluateTool('issue_udhaar_reminder', {
          amountInr: Number(ctx.overdueInr || 0),
        });
        resultText = res.message;
        structured = {
          tone: res.tone,
          language: res.language,
          requiresApproval: approval.requiresApproval,
          approvalReason: approval.reason,
        };
        model = res.generation.model;
        provider = res.generation.provider;
        promptTokens = res.generation.promptTokens;
        completionTokens = res.generation.completionTokens;
        break;
      }

      case 'voice_to_crm_extract': {
        const res = await this.voiceCrm.extractVoiceToCrm(
          ctx as unknown as VoiceToCrmInput,
          req.preferredProvider,
        );
        const leadCall = ctx.leadId
          ? this.leadTools.proposeLeadUpdate(req.userRole, {
              leadId: String(ctx.leadId),
              city: res.result.leadUpdate.city,
              notes: res.result.summary,
            })
          : undefined;
        const taskCall = this.taskTools.proposeFollowUpTask(
          req.userRole,
          res.result.nextTask,
        );
        resultText = res.result.summary;
        structured = {
          ...res.result,
          proposedTools: [leadCall, taskCall].filter(Boolean),
        };
        model = res.generation.model;
        provider = res.generation.provider;
        promptTokens = res.generation.promptTokens;
        completionTokens = res.generation.completionTokens;
        break;
      }

      case 'call_audit_score': {
        const res = await this.voiceCrm.auditCall(
          ctx as unknown as CallAuditInput,
          req.preferredProvider,
        );
        resultText = res.result.coachingTip;
        structured = res.result as unknown as Record<string, unknown>;
        model = res.generation.model;
        provider = res.generation.provider;
        promptTokens = res.generation.promptTokens;
        completionTokens = res.generation.completionTokens;
        break;
      }

      case 'whatsapp_call_postprocess': {
        const res = await this.voiceCrm.processWhatsappCall(
          ctx as unknown as WhatsappCallPostprocessInput,
          req.preferredProvider,
        );
        resultText = res.result.aiSummary;
        structured = res.result as unknown as Record<string, unknown>;
        model = res.generation.model;
        provider = res.generation.provider;
        promptTokens = res.generation.promptTokens;
        completionTokens = res.generation.completionTokens;
        break;
      }

      case 'dealer_rfq_parse': {
        const res = await this.dealerDesk.parseDealerRfq(
          ctx as unknown as DealerRfqInput,
          req.preferredProvider,
        );
        const dealCall = ctx.dealId
          ? this.dealTools.proposeDealStageMove(req.userRole, {
              dealId: String(ctx.dealId),
              stage: 'proposal',
            })
          : undefined;
        resultText = res.result.suggestedHinglishReply;
        structured = {
          ...res.result,
          ...(dealCall ? { proposedDealAction: dealCall } : {}),
        };
        model = res.generation.model;
        provider = res.generation.provider;
        promptTokens = res.generation.promptTokens;
        completionTokens = res.generation.completionTokens;
        break;
      }

      case 'voice_note_rfq_quote': {
        const res = await this.dealerDesk.parseVoiceNoteToQuote(
          ctx as unknown as VoiceNoteRfqQuoteInput,
          req.preferredProvider,
        );
        resultText = res.result.suggestedHinglishReply;
        structured = res.result as unknown as Record<string, unknown>;
        model = res.generation.model;
        provider = res.generation.provider;
        promptTokens = res.generation.promptTokens;
        completionTokens = res.generation.completionTokens;
        break;
      }

      case 'beat_route_plan': {
        const stops = Array.isArray(ctx.stops)
          ? (ctx.stops as BeatStopInput[])
          : [];
        const plan = this.dealerDesk.buildBeatPlan(
          stops,
          ctx.dateLabel as string | undefined,
        );
        resultText = plan.routeSummary;
        structured = plan as unknown as Record<string, unknown>;
        promptTokens = Math.max(15, stops.length * 18);
        completionTokens = Math.max(20, plan.orderedStops.length * 22);
        break;
      }

      default:
        throw new BadRequestException(`Unsupported AI task: ${String(req.task)}`);
    }

    const usage = this.budgetPolicy.recordUsage({
      tenantId: req.tenantId,
      userId: req.userId,
      task: req.task,
      model,
      promptTokens,
      completionTokens,
    });

    return {
      requestId: randomUUID(),
      task: req.task,
      result: resultText,
      structured,
      sources,
      model,
      provider,
      tokensUsed: usage.totalTokens,
      durationMs: Math.max(1, Date.now() - startedAt),
    };
  }
}
