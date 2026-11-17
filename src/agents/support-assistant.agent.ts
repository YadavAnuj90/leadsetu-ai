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
    const transcript =
      typeof context.transcript === 'string'
        ? context.transcript
        : messages
            .map((m) =>
              typeof m === 'string'
                ? m
                : `${(m as { sender?: string }).sender || 'Buyer'}: ${(m as { content?: string; text?: string }).content || (m as { text?: string }).text || ''}`,
            )
            .join('\n');

    return this.router.generateWithFallback(
      {
        systemPrompt:
          'Summarize this customer WhatsApp/SLA conversation into 2 crisp bullet points: (1) Buyer ask / issue, (2) Pending commitment or SLA action.',
        userPrompt: transcript || JSON.stringify(context),
        maxTokens: 250,
      },
      preferred,
      () => {
        const snippet = transcript.replace(/\s+/g, ' ').trim().slice(0, 180);
        const hasGstOrInvoice = /gst|invoice|bill|rate|moq|dispatch|payment/i.test(
          transcript,
        );
        return snippet
          ? `Buyer conversation highlights: "${snippet}${transcript.length > 180 ? '...' : ''}". ${
              hasGstOrInvoice
                ? 'Commercial GST/dispatch terms discussed — confirm delivery date and invoice follow-up.'
                : 'Follow up with clear ETA and next-step confirmation.'
            }`
          : 'No conversation transcript supplied — review recent WhatsApp messages before replying.';
      },
    );
  }
}
