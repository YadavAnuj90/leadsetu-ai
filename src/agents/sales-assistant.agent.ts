import { Injectable } from '@nestjs/common';
import { ProviderRouterService } from '../providers/provider-router.service';
import type { GenerateResult } from '../providers/provider.types';
import type { AIProviderId } from '../types/contracts';

@Injectable()
export class SalesAssistantAgent {
  constructor(private readonly router: ProviderRouterService) {}

  async scoreLead(
    context: Record<string, unknown>,
    preferred?: AIProviderId,
  ): Promise<{
    generation: GenerateResult;
    structured: {
      aiScore: number;
      aiLabel: 'Hot' | 'Warm' | 'Cold';
      aiInsight: string;
      reasons: string[];
    };
  }> {
    const computed = this.computeDeterministicLeadScore(context);

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt:
          'You are Leadsetu B2B India Sales AI. Score this buyer lead 1-100 and give a 1-sentence actionable insight mentioning GST/MOQ/city/urgency when present. Return strict JSON: {"aiScore":number,"aiLabel":"Hot"|"Warm"|"Cold","aiInsight":string,"reasons":string[]}.',
        userPrompt: JSON.stringify(context),
        jsonMode: true,
        maxTokens: 320,
      },
      preferred,
      () => JSON.stringify(computed),
    );

    const parsed = this.tryParseJson<typeof computed>(generation.text);
    const structured =
      parsed && typeof parsed.aiScore === 'number'
        ? {
            aiScore: Math.min(99, Math.max(15, Math.round(parsed.aiScore))),
            aiLabel:
              parsed.aiLabel === 'Hot' ||
              parsed.aiLabel === 'Warm' ||
              parsed.aiLabel === 'Cold'
                ? parsed.aiLabel
                : computed.aiLabel,
            aiInsight: parsed.aiInsight || computed.aiInsight,
            reasons: Array.isArray(parsed.reasons)
              ? parsed.reasons.slice(0, 4)
              : computed.reasons,
          }
        : computed;

    return { generation, structured };
  }

  async summarizeLead(
    context: Record<string, unknown>,
    preferred?: AIProviderId,
  ): Promise<GenerateResult> {
    const name = String(context.name || 'Buyer');
    const company = String(context.company || 'Direct Account');
    const city = String(context.city || 'India');
    const value = Number(context.estimatedValue || 0);
    const source = String(context.source || 'whatsapp');
    const notes = String(context.notes || '');

    return this.router.generateWithFallback(
      {
        systemPrompt:
          'Summarize this Indian B2B CRM lead cleanly in 2 crisp sentences covering requirement, deal value (INR), city, and recommended next step.',
        userPrompt: JSON.stringify(context),
        maxTokens: 250,
      },
      preferred,
      () =>
        `${name} (${company}, ${city}) enquired via ${source.toUpperCase()} for ~₹${value.toLocaleString('en-IN')}. ${
          notes
            ? `Key requirement: ${notes.slice(0, 140)}.`
            : 'Verify MOQ, GST billing details, and share proforma quote.'
        }`,
    );
  }

  async draftReply(
    context: Record<string, unknown>,
    preferred?: AIProviderId,
  ): Promise<GenerateResult> {
    const buyerName = String(context.buyerName || context.name || 'Sir/Maam');
    const company = String(context.company || '');
    const product = String(context.product || context.requirement || 'your requirement');
    const language = String(context.language || 'hinglish').toLowerCase();
    const city = String(context.city || '');

    return this.router.generateWithFallback(
      {
        systemPrompt: `Draft a crisp, polite, B2B-ready WhatsApp reply in ${language} (Indian trade tone, mention proforma GST quote / MOQ / dispatch check without inventing prices). Under 65 words.`,
        userPrompt: JSON.stringify(context),
        maxTokens: 220,
      },
      preferred,
      () => {
        if (language === 'english') {
          return `Hello ${buyerName}${company ? ` (${company})` : ''}, thank you for contacting us regarding ${product}. We can support GST invoicing and dispatch${city ? ` to ${city}` : ''}. Please share your required quantity/MOQ so we can send our proforma quotation right away.`;
        }
        return `Namaste ${buyerName} ji! ${product} ki requirement share karne ke liye dhanyavaad. Hum GST bill ke saath dispatch${city ? ` (${city})` : ''} arrange kar sakte hain — kripya exact quantity/MOQ confirm kar dein taaki hum turant best rate aur proforma quote bhej sakein.`;
      },
    );
  }

  async recommendNextAction(
    context: Record<string, unknown>,
    preferred?: AIProviderId,
  ): Promise<GenerateResult> {
    const stage = String(context.status || context.stage || 'new').toLowerCase();
    const score = Number(context.aiScore || 70);
    const overdueDays = Number(context.overdueDays || 0);

    return this.router.generateWithFallback(
      {
        systemPrompt:
          'Recommend the single highest-ROI next action for an Indian B2B sales rep. Be concrete and concise (1-2 sentences).',
        userPrompt: JSON.stringify(context),
        maxTokens: 180,
      },
      preferred,
      () => {
        if (overdueDays > 15) {
          return `Pause new credit dispatch and send a firm WhatsApp Udhaar reminder before confirming fresh stock.`;
        }
        if (score >= 80 || stage === 'qualified' || stage === 'proposal') {
          return `Share GST Proforma Quotation on WhatsApp within 15 minutes and confirm dispatch timeline on a quick 3-minute call.`;
        }
        return `Qualify MOQ, GSTIN, and delivery city via WhatsApp voice/text today and schedule a follow-up task for tomorrow 11:00 AM.`;
      },
    );
  }

  private computeDeterministicLeadScore(context: Record<string, unknown>) {
    let score = 52;
    const reasons: string[] = [];
    const source = String(context.source || 'whatsapp').toLowerCase();
    const sourceBoost: Record<string, number> = {
      whatsapp: 16,
      indiamart: 15,
      referral: 18,
      meta_ads: 12,
      google_ads: 14,
      justdial: 11,
      website: 10,
      manual: 8,
    };
    score += sourceBoost[source] || 10;
    if (source === 'indiamart' || source === 'whatsapp' || source === 'referral') {
      reasons.push(`High-intent channel (${source.toUpperCase()})`);
    }

    const val = Number(context.estimatedValue || 0);
    if (val >= 500000) {
      score += 18;
      reasons.push('Enterprise deal ticket size (₹5L+)');
    } else if (val >= 200000) {
      score += 14;
      reasons.push('High B2B ticket size (₹2L+)');
    } else if (val >= 50000) {
      score += 9;
    }

    const notes = String(context.notes || '').toLowerCase();
    if (/urgent|asap|immediate|today|turant|jaldi|gst|moq|bulk|quote|proforma/.test(notes)) {
      score += 11;
      reasons.push('Commercial urgency / GST / MOQ intent detected');
    }
    if (context.phone) score += 4;
    if (context.company) score += 4;

    const clamped = Math.min(99, Math.max(25, Math.round(score)));
    const aiLabel: 'Hot' | 'Warm' | 'Cold' =
      clamped >= 80 ? 'Hot' : clamped >= 60 ? 'Warm' : 'Cold';

    const aiInsight =
      reasons.length > 0
        ? `${aiLabel} B2B intent (${clamped}/100): ${reasons.join(' · ')}.`
        : `${aiLabel} prospect (${clamped}/100): Verify MOQ, GSTIN, and dispatch city.`;

    return { aiScore: clamped, aiLabel, aiInsight, reasons };
  }

  private tryParseJson<T>(raw: string): T | null {
    try {
      const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      return JSON.parse(cleaned) as T;
    } catch {
      return null;
    }
  }
}
