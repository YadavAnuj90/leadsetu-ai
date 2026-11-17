import { Injectable } from '@nestjs/common';
import { ProviderRouterService } from '../providers/provider-router.service';
import { RetrievalService, type KnowledgeChunk } from '../retrieval/retrieval.service';
import type { AIProviderId, AISource } from '../types/contracts';
import type { GenerateResult } from '../providers/provider.types';

@Injectable()
export class CrmAssistantAgent {
  constructor(
    private readonly router: ProviderRouterService,
    private readonly retrieval: RetrievalService,
  ) {}

  async answerQuestion(input: {
    tenantId: string;
    question: string;
    records?: unknown[];
    preferred?: AIProviderId;
  }): Promise<{ generation: GenerateResult; sources: AISource[] }> {
    const inlineChunks: KnowledgeChunk[] = Array.isArray(input.records)
      ? input.records.map((rec, idx) => {
          const obj = (rec && typeof rec === 'object' ? rec : {}) as Record<
            string,
            unknown
          >;
          return {
            entityType: String(obj.entityType || obj.type || 'crm_record'),
            entityId: String(obj.entityId || obj.id || idx + 1),
            text:
              typeof obj.text === 'string' ? obj.text : JSON.stringify(obj),
          };
        })
      : [];

    const sources = await this.retrieval.retrieve(
      input.tenantId,
      input.question,
      inlineChunks,
      5,
    );

    const groundedContext = sources
      .map((s, idx) => `[${idx + 1}] (${s.entityType}#${s.entityId}) ${s.excerpt}`)
      .join('\n');

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt:
          'You are Leadsetu CRM Q&A Copilot. Answer strictly using the grounded tenant records provided below. Never fabricate figures, GSTINs, or balances. If records are insufficient, state what is missing.',
        userPrompt: `Question: ${input.question}\n\nGrounded Workspace Records:\n${
          groundedContext || '(No indexed workspace records provided.)'
        }`,
        maxTokens: 450,
      },
      input.preferred,
      () =>
        sources.length > 0
          ? `Based on ${sources.length} matching workspace record(s) for "${input.question}":\n` +
            sources
              .map((s) => `• [${s.entityType} #${s.entityId}] ${s.excerpt}`)
              .join('\n')
          : `No workspace records matched "${input.question}" yet. Pass workspace records in context or index them first.`,
    );

    return { generation, sources };
  }

  async draftWorkflow(
    context: Record<string, unknown>,
    preferred?: AIProviderId,
  ): Promise<{
    generation: GenerateResult;
    structured: {
      name: string;
      trigger: string;
      conditions: string[];
      actions: string[];
    };
  }> {
    const goal = String(
      context.goal || context.prompt || 'Auto-follow up overdue GST invoice via WhatsApp',
    );
    const fallbackWorkflow = {
      name: `Auto Workflow: ${goal.slice(0, 48)}`,
      trigger: /overdue|udhaar|invoice|payment/i.test(goal)
        ? 'invoice.overdue_days >= 7'
        : /voice|call/i.test(goal)
          ? 'call.transcript_logged'
          : 'lead.created',
      conditions: ['tenant.active == true', 'aiScore >= 65'],
      actions: [
        'generate_hinglish_whatsapp_draft',
        'create_rep_followup_task(dueInHours: 4)',
      ],
    };

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt:
          'Convert this CRM automation request into JSON: {"name":string,"trigger":string,"conditions":string[],"actions":string[]}.',
        userPrompt: goal,
        jsonMode: true,
        maxTokens: 320,
      },
      preferred,
      () => JSON.stringify(fallbackWorkflow),
    );

    let structured = fallbackWorkflow;
    try {
      const cleaned = generation.text
        .replace(/^```json\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      const parsed = JSON.parse(cleaned) as Partial<typeof fallbackWorkflow>;
      if (parsed.name && parsed.trigger && Array.isArray(parsed.actions)) {
        structured = {
          name: parsed.name,
          trigger: parsed.trigger,
          conditions: Array.isArray(parsed.conditions)
            ? parsed.conditions
            : fallbackWorkflow.conditions,
          actions: parsed.actions,
        };
      }
    } catch {
      // keep fallback
    }

    return { generation, structured };
  }
}
