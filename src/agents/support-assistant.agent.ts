import { Injectable } from '@nestjs/common';
import { ProviderRouterService } from '../providers/provider-router.service';
import type { GenerateResult } from '../providers/provider.types';
import type { AIProviderId } from '../types/contracts';

@Injectable()
export class SupportAssistantAgent {
  constructor(private readonly router: ProviderRouterService) {}

  async summarizeConversation(
    context: Record<string, unknown>,
    preferred?: AIProviderId,
  ): Promise<GenerateResult> {
    const messages = Array.isArray(context.messages) ? context.messages : [];
    const buyerName = String(context.buyerName || context.contactName || 'Buyer');
    const company = String(context.company || '').trim();
    const transcript =
      typeof context.transcript === 'string'
        ? context.transcript
        : messages
            .map((m) =>
              typeof m === 'string'
                ? m
                : `${(m as { sender?: string; senderName?: string }).sender || (m as { senderName?: string }).senderName || 'Buyer'}: ${(m as { content?: string; text?: string }).content || (m as { text?: string }).text || ''}`,
            )
            .join('\n');

    return this.router.generateWithFallback(
      {
        systemPrompt:
          'Summarize this Indian B2B customer WhatsApp conversation in 2 crisp sentences: (1) What the buyer wants / latest message status, (2) Immediate next commercial/SLA action.',
        userPrompt: transcript
          ? `Buyer: ${buyerName}${company ? ` (${company})` : ''}\n${transcript}`
          : JSON.stringify(context),
        maxTokens: 250,
      },
      preferred,
      () => {
        const snippet = transcript.replace(/\s+/g, ' ').trim().slice(0, 160);
        const hasCommercial = /gst|invoice|bill|rate|moq|dispatch|payment|quote|price/i.test(
          transcript,
        );
        return snippet
          ? `${buyerName}${company ? ` (${company})` : ''}: "${snippet}${transcript.length > 160 ? '...' : ''}" — ${
              hasCommercial
                ? 'Commercial pricing/GST/dispatch terms active; confirm quote & delivery SLA.'
                : 'Reply promptly on WhatsApp to qualify MOQ & next steps.'
            }`
          : `Thread open with ${buyerName}${company ? ` (${company})` : ''} — send an introductory WhatsApp message to qualify requirement.`;
      },
    );
  }
}
