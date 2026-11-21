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
          'You are Leadsetu B2B India Sales AI. Score this buyer lead or deal 1-100 using firmographics (company, city, source, estimatedValue), requirement notes, recentActivities, whatsappMessages, and quotesOrInvoices. Give a 1-sentence actionable insight mentioning GST/MOQ/city/quote urgency when present, plus 2-4 short signal reasons. Return strict JSON: {"aiScore":number,"aiLabel":"Hot"|"Warm"|"Cold","aiInsight":string,"reasons":string[]}.',
        userPrompt: JSON.stringify(context),
        jsonMode: true,
        maxTokens: 340,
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
            reasons:
              Array.isArray(parsed.reasons) && parsed.reasons.length > 0
                ? parsed.reasons.slice(0, 4).map((r) => String(r))
                : computed.reasons,
          }
        : computed;

    return { generation, structured };
  }

  async summarizeLead(
    context: Record<string, unknown>,
    preferred?: AIProviderId,
  ): Promise<GenerateResult> {
    const entityType = String(context.entityType || 'lead').toLowerCase();
    const name = String(
      context.name || context.contactName || context.title || 'Buyer',
    );
    const company = String(context.company || 'Direct Account');
    const city = String(context.city || 'India');
    const value = Number(context.estimatedValue || context.value || 0);
    const source = String(context.source || 'whatsapp');
    const stage = String(context.status || context.stage || 'new');
    const notes = String(context.notes || '');
    const quotes = Array.isArray(context.quotesOrInvoices)
      ? (context.quotesOrInvoices as Array<{
          invoiceNumber?: string;
          docType?: string;
          grandTotal?: number;
          status?: string;
        }>)
      : [];
    const waMsgs = Array.isArray(context.whatsappMessages)
      ? (context.whatsappMessages as Array<{
          direction?: string;
          content?: string;
        }>)
      : [];

    return this.router.generateWithFallback(
      {
        systemPrompt:
          'Summarize this Indian B2B CRM lead or deal in 2 crisp sentences covering buyer requirement/firmographics, deal value (INR), recent WhatsApp/quotation activity, and commercial momentum.',
        userPrompt: JSON.stringify(context),
        maxTokens: 260,
      },
      preferred,
      () => {
        const latestQuote = quotes[0];
        const latestInbound = [...waMsgs]
          .reverse()
          .find((m) => m.direction === 'inbound' && m.content);
        const quoteClause = latestQuote?.invoiceNumber
          ? ` Document ${latestQuote.invoiceNumber} (₹${Number(
              latestQuote.grandTotal || value,
            ).toLocaleString('en-IN')}, ${latestQuote.status || 'sent'}) is on record.`
          : '';
        const waClause = latestInbound?.content
          ? ` Latest buyer WhatsApp message: "${String(
              latestInbound.content,
            ).slice(0, 90)}".`
          : notes
          ? ` Requirement: ${notes.slice(0, 120)}.`
          : ' Verify MOQ, GST billing details, and share proforma quote.';
        return `${name} (${company}, ${city}) is an active ${entityType} in ${stage.toUpperCase()} stage via ${source.toUpperCase()} valued at ~₹${value.toLocaleString(
          'en-IN',
        )}.${quoteClause}${waClause}`;
      },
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
    const tone = String(context.tone || 'helpful').toLowerCase();
    const city = String(context.city || '');
    const lastInbound = String(context.lastInboundMessage || '').trim();
    const products = Array.isArray(context.productsCatalog)
      ? (context.productsCatalog as Array<{
          name?: string;
          sku?: string;
          hsnSac?: string;
          moq?: number;
          unitPrice?: number;
          gstRate?: number;
        }>)
      : [];
    const docsVault = Array.isArray(context.documentsVault)
      ? (context.documentsVault as Array<{
          docCode?: string;
          title?: string;
          category?: string;
        }>)
      : [];
    const quotes = Array.isArray(context.quoteContext)
      ? (context.quoteContext as Array<{
          invoiceNumber?: string;
          grandTotal?: number;
          paymentLink?: string;
        }>)
      : [];

    return this.router.generateWithFallback(
      {
        systemPrompt: `Draft a crisp, polite, B2B-ready WhatsApp reply in ${language} (${tone} tone, Indian trade style). Use recentMessages, lastInboundMessage, productsCatalog (quote exact SKU, HSN code, MOQ, and unitPrice + GST when relevant), documentsVault (mention brochure/certificate if relevant), and quoteContext if supplied — never invent prices not in productsCatalog/quoteContext. Under 80 words. Return only the WhatsApp message text.`,
        userPrompt: JSON.stringify(context),
        maxTokens: 250,
      },
      preferred,
      () => {
        const lowerMsg = lastInbound.toLowerCase();
        const topProduct = products[0];
        const topDoc = docsVault[0];
        const topQuote = quotes[0];
        const productMention = topProduct?.name
          ? `${topProduct.name}${topProduct.sku ? ` [SKU: ${topProduct.sku}${topProduct.hsnSac ? `, HSN: ${topProduct.hsnSac}` : ''}]` : ''}${
              topProduct.unitPrice
                ? ` (₹${Number(topProduct.unitPrice).toLocaleString('en-IN')} + ${topProduct.gstRate ?? 18}% GST${topProduct.moq ? `, MOQ ${topProduct.moq}` : ''})`
                : ''
            }`
          : product;
        const docClause = topDoc?.title
          ? ` Sharing ${topDoc.title}${topDoc.docCode ? ` (${topDoc.docCode})` : ''} alongside.`
          : '';

        if (language === 'english') {
          if (topQuote?.invoiceNumber && /quote|invoice|price|rate|pay|bill/i.test(lowerMsg)) {
            return `Hello ${buyerName}${company ? ` (${company})` : ''}, we have shared ${topQuote.invoiceNumber} for ₹${Number(topQuote.grandTotal || 0).toLocaleString('en-IN')}.${
              topQuote.paymentLink ? ` You can pay directly via ${topQuote.paymentLink}.` : ''
            } Let us know when to schedule dispatch${city ? ` to ${city}` : ''}.`;
          }
          if (/gst|price|rate|quote|quotation|moq|bulk|sku|hsn/i.test(lowerMsg)) {
            return `Hello ${buyerName}${company ? ` (${company})` : ''}, thank you for asking about ${productMention}.${docClause} We supply with 18% GST billing and priority dispatch${city ? ` to ${city}` : ''}. Please confirm your required quantity/MOQ so we can send your formal quotation.`;
          }
          return `Hello ${buyerName}${company ? ` (${company})` : ''}, thank you for contacting us regarding ${productMention}.${docClause} We can support GST invoicing and dispatch${city ? ` to ${city}` : ''}. Please share your required quantity/MOQ so we can send our proforma quotation right away.`;
        }

        if (topQuote?.invoiceNumber && /quote|invoice|price|rate|pay|bill|link/i.test(lowerMsg)) {
          return `Namaste ${buyerName} ji! ${topQuote.invoiceNumber} (₹${Number(topQuote.grandTotal || 0).toLocaleString('en-IN')}) ready hai.${
            topQuote.paymentLink ? ` Payment link: ${topQuote.paymentLink}` : ''
          } Kripya confirm kar dein taaki hum${city ? ` ${city}` : ''} dispatch turant schedule karein.`;
        }
        if (/gst|price|rate|quote|quotation|moq|bulk|sku|hsn/i.test(lowerMsg)) {
          return `Namaste ${buyerName} ji! ${productMention} ke liye best B2B rate aur 18% GST bill available hai${city ? ` (${city} dispatch ke saath)` : ''}.${docClause} Kripya apni required quantity/MOQ aur GSTIN share kar dein — main turant Proforma Quote bhej deta hoon.`;
        }
        return `Namaste ${buyerName} ji! ${productMention} ki requirement share karne ke liye dhanyavaad.${docClause} Hum GST bill ke saath dispatch${city ? ` (${city})` : ''} arrange kar sakte hain — kripya exact quantity/MOQ confirm kar dein taaki hum turant best rate aur proforma quote bhej sakein.`;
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
    const city = String(context.city || '').trim();
    const quotes = Array.isArray(context.quotesOrInvoices)
      ? (context.quotesOrInvoices as Array<{
          invoiceNumber?: string;
          docType?: string;
          grandTotal?: number;
          status?: string;
        }>)
      : [];
    const latestQuote = quotes[0];

    return this.router.generateWithFallback(
      {
        systemPrompt:
          'Recommend the single highest-ROI Next Best Action for an Indian B2B sales rep (e.g., send proforma quote on WhatsApp, follow up on existing quotation, schedule site visit/technical call, or issue GST tax invoice). Reference quote number, city, or buyer requirement when available. Be concrete and concise (1-2 sentences).',
        userPrompt: JSON.stringify(context),
        maxTokens: 190,
      },
      preferred,
      () => {
        if (overdueDays > 15) {
          return `Pause new credit dispatch and send a firm WhatsApp Udhaar reminder before confirming fresh stock.`;
        }
        if (stage === 'won' || stage === 'converted') {
          return `Issue final 18% GST Tax Invoice with Razorpay payment link on WhatsApp and trigger dispatch onboarding.`;
        }
        if (latestQuote?.invoiceNumber) {
          return `Follow up on ${latestQuote.invoiceNumber} (₹${Number(
            latestQuote.grandTotal || 0,
          ).toLocaleString('en-IN')}) via WhatsApp and a 3-minute confirmation call to lock PO & dispatch${
            city ? ` to ${city}` : ''
          }.`;
        }
        if (
          score >= 80 ||
          stage === 'qualified' ||
          stage === 'proposal' ||
          stage === 'negotiation'
        ) {
          return `Generate and send 18% GST Proforma Quotation PDF on WhatsApp within 15 minutes, then confirm delivery timeline${
            city ? ` for ${city}` : ''
          }.`;
        }
        return `Qualify MOQ, GSTIN, and delivery city via WhatsApp voice/text today and schedule a follow-up task for tomorrow 11:00 AM.`;
      },
    );
  }

  private computeDeterministicLeadScore(context: Record<string, unknown>) {
    let score = 52;
    const reasons: string[] = [];
    const source = String(context.source || 'whatsapp').toLowerCase();
    const stage = String(context.status || context.stage || 'new').toLowerCase();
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

    const val = Number(context.estimatedValue || context.value || 0);
    if (val >= 500000) {
      score += 18;
      reasons.push('Enterprise ticket size (₹5L+)');
    } else if (val >= 200000) {
      score += 14;
      reasons.push('High B2B ticket size (₹2L+)');
    } else if (val >= 50000) {
      score += 9;
      reasons.push('Qualified B2B order value (₹50K+)');
    }

    const waMsgs = Array.isArray(context.whatsappMessages)
      ? (context.whatsappMessages as Array<{ direction?: string; content?: string }>)
      : [];
    const activities = Array.isArray(context.recentActivities)
      ? (context.recentActivities as Array<{ description?: string }>)
      : [];
    const quotes = Array.isArray(context.quotesOrInvoices)
      ? (context.quotesOrInvoices as Array<{ invoiceNumber?: string }>)
      : [];

    const combinedText = [
      String(context.notes || ''),
      ...waMsgs.map((m) => String(m.content || '')),
      ...activities.map((a) => String(a.description || '')),
    ]
      .join(' ')
      .toLowerCase();

    if (/urgent|asap|immediate|today|turant|jaldi|gst|moq|bulk|quote|proforma|po|finalize|order/.test(combinedText)) {
      score += 11;
      reasons.push('Commercial urgency / GST / MOQ intent detected');
    }

    if (waMsgs.some((m) => m.direction === 'inbound')) {
      score += 7;
      reasons.push('Active two-way buyer WhatsApp engagement');
    }

    if (quotes.length > 0) {
      score += 8;
      reasons.push(`Active quotation/invoice (${quotes[0]?.invoiceNumber || 'Issued'})`);
    }

    if (context.phone || context.contactPhone) score += 4;
    if (context.company) score += 4;

    if (stage === 'qualified' || stage === 'discovery') {
      score = Math.max(score, 74);
    } else if (stage === 'proposal' || stage === 'negotiation') {
      score = Math.max(score, 84);
    } else if (stage === 'converted' || stage === 'won') {
      score = 98;
      reasons.unshift('Deal converted / won');
    } else if (stage === 'lost') {
      score = Math.min(score, 32);
    }

    const clamped = Math.min(99, Math.max(20, Math.round(score)));
    const aiLabel: 'Hot' | 'Warm' | 'Cold' =
      clamped >= 80 ? 'Hot' : clamped >= 60 ? 'Warm' : 'Cold';

    const aiInsight =
      reasons.length > 0
        ? `${aiLabel} B2B intent (${clamped}/100): ${reasons.slice(0, 3).join(' · ')}.`
        : `${aiLabel} prospect (${clamped}/100): Verify MOQ, GSTIN, and dispatch city.`;

    return { aiScore: clamped, aiLabel, aiInsight, reasons: reasons.slice(0, 4) };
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
