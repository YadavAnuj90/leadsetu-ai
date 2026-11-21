import { Injectable } from '@nestjs/common';
import { ProviderRouterService } from '../providers/provider-router.service';
import { RetrievalService, type KnowledgeChunk } from '../retrieval/retrieval.service';
import type { AIProviderId, AISource } from '../types/contracts';
import type { GenerateResult } from '../providers/provider.types';

export interface CopilotProposedAction {
  actionId: string;
  type: 'create_task' | 'schedule_call' | 'create_quotation' | 'send_whatsapp_draft';
  label: string;
  summary: string;
  payload: Record<string, unknown>;
}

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
  }): Promise<{
    generation: GenerateResult;
    sources: AISource[];
    proposedActions: CopilotProposedAction[];
  }> {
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
            metadata:
              obj.metadata && typeof obj.metadata === 'object'
                ? (obj.metadata as Record<string, unknown>)
                : obj,
          };
        })
      : [];

    const sources = await this.retrieval.retrieve(
      input.tenantId,
      input.question,
      inlineChunks,
      8,
    );

    const groundedContext = sources
      .map((s, idx) => `[${idx + 1}] (${s.entityType}#${s.entityId}) ${s.excerpt}`)
      .join('\n');

    const proposedActions = this.buildProposedCopilotActions(
      input.question,
      sources,
      inlineChunks,
    );

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt:
          'You are Leadsetu CRM & Product Catalogue RAG Copilot. Answer strictly using the grounded tenant records provided below (including Product Catalogue SKUs/HSN/MOQ/prices, Document Vault brochures/certificates, leads, deals, invoices, and tasks). Quote exact SKUs, HSN codes, INR prices, GST percentages, and document codes when present. Never fabricate figures, GSTINs, or balances.',
        userPrompt: `Question: ${input.question}\n\nGrounded Workspace Records:\n${
          groundedContext || '(No indexed workspace records provided.)'
        }`,
        maxTokens: 480,
      },
      input.preferred,
      () =>
        sources.length > 0
          ? `Based on ${sources.length} matching workspace record(s) for "${input.question}":\n` +
            sources
              .map((s) => `• [${s.entityType} #${s.entityId}] ${s.excerpt}`)
              .join('\n')
          : `No workspace records matched "${input.question}" yet. Sync your Product Catalogue & Document Vault or add records first.`,
    );

    return { generation, sources, proposedActions };
  }

  private buildProposedCopilotActions(
    question: string,
    sources: AISource[],
    inlineChunks: KnowledgeChunk[],
  ): CopilotProposedAction[] {
    const lowerQ = question.toLowerCase();
    const actions: CopilotProposedAction[] = [];

    // Locate best product chunk and best lead/deal/contact chunk
    const allChunks: Array<{ entityType: string; entityId: string; text: string }> = [
      ...sources.map((s) => ({
        entityType: s.entityType,
        entityId: s.entityId,
        text: s.excerpt,
      })),
      ...inlineChunks.map((c) => ({
        entityType: c.entityType,
        entityId: c.entityId,
        text: c.text,
      })),
    ];

    const productChunk = allChunks.find((c) => c.entityType === 'product');
    const leadOrDealChunk = allChunks.find(
      (c) =>
        c.entityType === 'lead' ||
        c.entityType === 'deal' ||
        c.entityType === 'contact',
    );
    const docChunk = allChunks.find((c) => c.entityType === 'document');

    // Parse SKU, HSN, Price, and Name from productChunk text if present
    let sku = 'LS-SKU-101';
    let productName = 'Industrial B2B Supply Item';
    let hsnSac = '850440';
    let unitPrice = 100000;
    let gstRate = 18;
    let moq = 1;

    if (productChunk) {
      const skuMatch = productChunk.text.match(/SKU\s+([A-Z0-9_-]+)/i);
      if (skuMatch) sku = skuMatch[1].toUpperCase();
      const nameMatch = productChunk.text.match(/SKU\s+[A-Z0-9_-]+\s*[—\-:]\s*([^|]+)/i);
      if (nameMatch) productName = nameMatch[1].trim();
      const hsnMatch = productChunk.text.match(/HSN(?:\/SAC)?:\s*([0-9]{4,8})/i);
      if (hsnMatch) hsnSac = hsnMatch[1];
      const priceMatch = productChunk.text.match(/₹\s*([0-9,]+)/);
      if (priceMatch) {
        const parsedPrice = Number(priceMatch[1].replace(/,/g, ''));
        if (parsedPrice > 0) unitPrice = parsedPrice;
      }
      const gstMatch = productChunk.text.match(/(\d+)%\s*GST/i);
      if (gstMatch) gstRate = Number(gstMatch[1]);
      const moqMatch = productChunk.text.match(/MOQ:\s*(\d+)/i);
      if (moqMatch) moq = Math.max(1, Number(moqMatch[1]));
    }

    let buyerName = 'Prospective Buyer';
    let companyName = 'B2B Client Account';
    if (leadOrDealChunk) {
      const leadMatch = leadOrDealChunk.text.match(
        /^(?:Lead|Deal|Contact)\s+([^|(]+)(?:\(([^)]+)\))?/i,
      );
      if (leadMatch) {
        buyerName = leadMatch[1].trim() || buyerName;
        companyName = (leadMatch[2] || leadMatch[1]).trim() || companyName;
      }
      const compMatch = leadOrDealChunk.text.match(/Company:\s*([^|]+)/i);
      if (compMatch && compMatch[1].trim() !== 'N/A') {
        companyName = compMatch[1].trim();
      }
    }

    const tomorrowIso = new Date(Date.now() + 86400000)
      .toISOString()
      .slice(0, 10);

    // 1. Proforma Quotation Action (always offered when product or quote/price/sku mentioned)
    if (
      productChunk ||
      /quote|quotation|price|sku|hsn|product|stabilizer|catalog|proforma/i.test(
        lowerQ,
      )
    ) {
      const totalBase = unitPrice * moq;
      const totalWithGst = Math.round(totalBase * (1 + gstRate / 100));
      actions.push({
        actionId: 'act_create_quotation',
        type: 'create_quotation',
        label: `Draft Proforma Quote (${sku})`,
        summary: `Create ${gstRate}% GST Proforma Quote for ${companyName}: ${moq}x ${productName} (SKU ${sku}, HSN ${hsnSac}) @ ₹${unitPrice.toLocaleString('en-IN')} (Total ₹${totalWithGst.toLocaleString('en-IN')} incl. GST)`,
        payload: {
          clientName: companyName,
          contactPerson: buyerName,
          gstRate,
          items: [
            {
              description: `${productName} (SKU: ${sku})`,
              sku,
              hsnSac,
              quantity: moq,
              unitPrice,
            },
          ],
        },
      });
    }

    // 2. Follow-Up Task Action
    actions.push({
      actionId: 'act_create_task',
      type: 'create_task',
      label: 'Create Follow-Up Task',
      summary: `Create high-priority follow-up task for ${companyName}${
        docChunk ? ` & share ${docChunk.text.split('|')[0].trim()}` : ''
      } (Due ${tomorrowIso})`,
      payload: {
        title: `Follow up with ${buyerName} (${companyName}) — ${
          productChunk ? `${sku} (${productName})` : 'CRM Copilot Action'
        }`,
        description: `Generated from SetuAI Copilot query: "${question.slice(0, 140)}". Confirm MOQ, HSN ${hsnSac}, and GST billing details.`,
        priority: 'high',
        dueDate: tomorrowIso,
        relatedName: buyerName,
        relatedCompany: companyName,
        category: 'follow_up',
      },
    });

    // 3. Schedule Call Action
    actions.push({
      actionId: 'act_schedule_call',
      type: 'schedule_call',
      label: 'Schedule Discovery Call',
      summary: `Schedule 15-min B2B closing call with ${buyerName} (${companyName}) for ${tomorrowIso} 11:00 AM`,
      payload: {
        title: `Call ${buyerName} (${companyName}) — Commercial & Dispatch Confirmation`,
        description: `Discuss ${productName} (SKU ${sku}, HSN ${hsnSac}, ₹${unitPrice.toLocaleString('en-IN')} + ${gstRate}% GST) and lock PO timeline.`,
        priority: 'high',
        dueDate: tomorrowIso,
        relatedName: buyerName,
        relatedCompany: companyName,
        category: 'call',
      },
    });

    return actions;
  }

  async draftWorkflow(
    context: Record<string, unknown>,
    preferred?: AIProviderId,
  ): Promise<{
    generation: GenerateResult;
    structured: {
      name: string;
      description: string;
      triggerType:
        | 'lead.created'
        | 'lead.hot_scored'
        | 'lead.stale_followup'
        | 'deal.stage_changed'
        | 'invoice.overdue'
        | 'whatsapp.inbound';
      sourceFilter: string;
      staleStage: string;
      staleHours: number;
      conditionSummary: string;
      actionType:
        | 'send_whatsapp_create_task'
        | 'assign_senior_closer'
        | 'generate_gst_invoice'
        | 'send_payment_reminder';
      actionSummary: string;
      whatsappTemplateBody: string;
      trigger: string;
      conditions: string[];
      actions: string[];
    };
  }> {
    const goal = String(
      context.goal ||
        context.prompt ||
        'Auto-send GST brochure on WhatsApp when an IndiaMART lead in Noida arrives and nudge after 24h',
    ).trim();
    const fallbackWorkflow = this.buildDeterministicWorkflowDraft(goal);

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt:
          'You are Leadsetu Zero-Code CRM Workflow Architect for Indian B2B sales teams. Convert the user natural-language automation instruction (English or Hinglish) into strict JSON with keys: ' +
          '{"name":string,"description":string,"triggerType":"lead.created"|"lead.hot_scored"|"lead.stale_followup"|"deal.stage_changed"|"invoice.overdue"|"whatsapp.inbound","sourceFilter":"all"|"indiamart"|"website"|"meta_ads"|"whatsapp"|"justdial","staleStage":"new"|"proposal"|"contacted"|"qualified"|"any","staleHours":number,"conditionSummary":string,"actionType":"send_whatsapp_create_task"|"assign_senior_closer"|"generate_gst_invoice"|"send_payment_reminder","actionSummary":string,"whatsappTemplateBody":string,"trigger":string,"conditions":string[],"actions":string[]}. ' +
          'Use placeholders {{buyer_name}}, {{company}}, {{city}}, {{deal_value}} inside whatsappTemplateBody.',
        userPrompt: goal,
        jsonMode: true,
        maxTokens: 420,
      },
      preferred,
      () => JSON.stringify(fallbackWorkflow),
    );

    const validTriggers = new Set([
      'lead.created',
      'lead.hot_scored',
      'lead.stale_followup',
      'deal.stage_changed',
      'invoice.overdue',
      'whatsapp.inbound',
    ]);
    const validSources = new Set([
      'all',
      'indiamart',
      'website',
      'meta_ads',
      'whatsapp',
      'justdial',
    ]);
    const validStaleStages = new Set([
      'new',
      'proposal',
      'contacted',
      'qualified',
      'any',
    ]);
    const validActions = new Set([
      'send_whatsapp_create_task',
      'assign_senior_closer',
      'generate_gst_invoice',
      'send_payment_reminder',
    ]);

    let structured = fallbackWorkflow;
    try {
      const cleaned = generation.text
        .replace(/^```json\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      const parsed = JSON.parse(cleaned) as Partial<typeof fallbackWorkflow>;
      const triggerType =
        parsed.triggerType && validTriggers.has(parsed.triggerType)
          ? parsed.triggerType
          : fallbackWorkflow.triggerType;
      const sourceFilter =
        parsed.sourceFilter && validSources.has(parsed.sourceFilter)
          ? parsed.sourceFilter
          : fallbackWorkflow.sourceFilter;
      const staleStage =
        parsed.staleStage && validStaleStages.has(parsed.staleStage)
          ? parsed.staleStage
          : fallbackWorkflow.staleStage;
      const actionType =
        parsed.actionType && validActions.has(parsed.actionType)
          ? parsed.actionType
          : fallbackWorkflow.actionType;
      const staleHours =
        typeof parsed.staleHours === 'number' && parsed.staleHours >= 0
          ? Math.min(720, Math.round(parsed.staleHours))
          : fallbackWorkflow.staleHours;

      structured = {
        name: parsed.name?.trim() || fallbackWorkflow.name,
        description: parsed.description?.trim() || fallbackWorkflow.description,
        triggerType,
        sourceFilter,
        staleStage,
        staleHours,
        conditionSummary:
          parsed.conditionSummary?.trim() || fallbackWorkflow.conditionSummary,
        actionType,
        actionSummary:
          parsed.actionSummary?.trim() || fallbackWorkflow.actionSummary,
        whatsappTemplateBody:
          parsed.whatsappTemplateBody?.trim() ||
          fallbackWorkflow.whatsappTemplateBody,
        trigger: parsed.trigger?.trim() || triggerType,
        conditions:
          Array.isArray(parsed.conditions) && parsed.conditions.length > 0
            ? parsed.conditions.map((c) => String(c))
            : fallbackWorkflow.conditions,
        actions:
          Array.isArray(parsed.actions) && parsed.actions.length > 0
            ? parsed.actions.map((a) => String(a))
            : fallbackWorkflow.actions,
      };
    } catch {
      // keep fallback
    }

    return { generation, structured };
  }

  private buildDeterministicWorkflowDraft(goal: string) {
    const lower = goal.toLowerCase();

    const sourceFilter = /indiamart/i.test(lower)
      ? 'indiamart'
      : /justdial/i.test(lower)
        ? 'justdial'
        : /meta|facebook|instagram/i.test(lower)
          ? 'meta_ads'
          : /website|web form/i.test(lower)
            ? 'website'
            : /whatsapp/i.test(lower) && !/send.*whatsapp|on whatsapp|via whatsapp/i.test(lower)
              ? 'whatsapp'
              : 'all';

    const hourMatch = lower.match(/(\d+)\s*(?:h|hr|hrs|hour|hours)/i);
    const dayMatch = lower.match(/(\d+)\s*(?:d|day|days)/i);
    const staleHours = hourMatch
      ? Math.min(720, Math.max(1, Number(hourMatch[1])))
      : dayMatch
        ? Math.min(720, Math.max(1, Number(dayMatch[1]) * 24))
        : 24;

    const cityMatch = goal.match(
      /\b(Noida|Delhi-NCR|Delhi|Gurugram|Gurgaon|Pune|Mumbai|Ahmedabad|Bengaluru|Bangalore|Chennai|Hyderabad|Surat|Jaipur)\b/i,
    );
    const cityLabel = cityMatch ? cityMatch[1] : '';

    let triggerType:
      | 'lead.created'
      | 'lead.hot_scored'
      | 'lead.stale_followup'
      | 'deal.stage_changed'
      | 'invoice.overdue'
      | 'whatsapp.inbound' = 'lead.created';

    if (/overdue|udhaar|due date|payment pending|unpaid invoice/i.test(lower)) {
      triggerType = 'invoice.overdue';
    } else if (
      /stays in|stale|no reply for|uncontacted for|inactive for|sit in/i.test(
        lower,
      ) &&
      !/when.*arrives|new.*lead/i.test(lower)
    ) {
      triggerType = 'lead.stale_followup';
    } else if (/hot|score.*80|high intent|ai score/i.test(lower)) {
      triggerType = 'lead.hot_scored';
    } else if (/deal.*stage|kanban|moved to|closed won/i.test(lower)) {
      triggerType = 'deal.stage_changed';
    } else if (/inbound.*whatsapp|buyer replies|incoming whatsapp/i.test(lower)) {
      triggerType = 'whatsapp.inbound';
    }

    const staleStage = /proposal|quote/i.test(lower)
      ? 'proposal'
      : /qualified/i.test(lower)
        ? 'qualified'
        : /contacted/i.test(lower)
          ? 'contacted'
          : 'new';

    let actionType:
      | 'send_whatsapp_create_task'
      | 'assign_senior_closer'
      | 'generate_gst_invoice'
      | 'send_payment_reminder' = 'send_whatsapp_create_task';

    if (
      triggerType === 'invoice.overdue' ||
      /payment reminder|udhaar|razorpay reminder/i.test(lower)
    ) {
      actionType = 'send_payment_reminder';
    } else if (/generate.*invoice|tax invoice|18% gst invoice/i.test(lower)) {
      actionType = 'generate_gst_invoice';
    } else if (/senior closer|assign.*closer|escalate/i.test(lower)) {
      actionType = 'assign_senior_closer';
    }

    const sourceLabel =
      sourceFilter === 'indiamart'
        ? 'IndiaMART'
        : sourceFilter === 'justdial'
          ? 'Justdial'
          : sourceFilter === 'meta_ads'
            ? 'Meta Lead Ads'
            : sourceFilter === 'website'
              ? 'Website'
              : 'All Channels';

    const conditionParts: string[] = [];
    if (sourceFilter !== 'all') {
      conditionParts.push(`Lead Source = ${sourceLabel}`);
    } else {
      conditionParts.push('Lead Source IN [IndiaMART, WhatsApp, Meta Ads]');
    }
    if (cityLabel) {
      conditionParts.push(`City = ${cityLabel}`);
    }
    if (triggerType === 'lead.hot_scored') {
      conditionParts.push('SetuAI Score >= 80 (Hot)');
    }
    if (triggerType === 'lead.stale_followup') {
      conditionParts.push(
        `Stage = ${staleStage.toUpperCase()} for >= ${staleHours}h`,
      );
    }
    const conditionSummary = conditionParts.join(' AND ');

    const nudgeClause =
      hourMatch || dayMatch || /nudge|follow[- ]?up/i.test(lower)
        ? ` + Schedule ${staleHours}h Follow-Up Nudge Task`
        : ' + Create 15-Min Call Reminder Task';

    const actionSummary =
      actionType === 'send_payment_reminder'
        ? 'Send Hinglish WhatsApp Payment Reminder with Razorpay Link + Notify Accounts Team'
        : actionType === 'generate_gst_invoice'
          ? 'Auto-Generate 18% GST Tax Invoice Draft + Share Razorpay Link on WhatsApp'
          : actionType === 'assign_senior_closer'
            ? `Assign to Senior Closer + High-Priority Alert${nudgeClause}`
            : `Send GST Brochure & Catalogue on WhatsApp${nudgeClause}`;

    const whatsappTemplateBody =
      actionType === 'send_payment_reminder'
        ? 'Namaste {{buyer_name}} ji 🙏, gentle reminder regarding your pending GST invoice for {{company}} ({{deal_value}}). You can complete payment directly via the Razorpay link shared. Reply if you need assistance!'
        : triggerType === 'lead.stale_followup'
          ? `Namaste {{buyer_name}} ji 👋, checking in on your requirement for {{company}}${cityLabel ? ` (${cityLabel})` : ''} ({{deal_value}}). Let us know if you need our GST proforma quotation or priority dispatch!`
          : `Namaste {{buyer_name}} ji 👋, thank you for your ${sourceFilter !== 'all' ? `${sourceLabel} ` : ''}inquiry for {{company}} ({{city}}). Sharing our GST brochure, product catalogue & quotation details right away!`;

    const name =
      triggerType === 'invoice.overdue'
        ? 'Overdue GST Invoice -> WhatsApp Razorpay Payment Nudge'
        : triggerType === 'lead.stale_followup'
          ? `${staleHours}h Stale ${staleStage.toUpperCase()} Lead -> Auto WhatsApp Follow-Up`
          : `${sourceFilter !== 'all' ? sourceLabel : 'New'}${cityLabel ? ` ${cityLabel}` : ''} Lead -> Instant WhatsApp GST Brochure & ${staleHours}h Nudge`;

    return {
      name,
      description: `AI-generated rule from: "${goal.slice(0, 140)}"`,
      triggerType,
      sourceFilter,
      staleStage,
      staleHours,
      conditionSummary,
      actionType,
      actionSummary,
      whatsappTemplateBody,
      trigger: triggerType as string,
      conditions: conditionParts,
      actions: [actionType as string, actionSummary],
    };
  }
}
