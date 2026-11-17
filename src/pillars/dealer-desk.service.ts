import { Injectable } from '@nestjs/common';
import { ProviderRouterService } from '../providers/provider-router.service';
import type { GenerateResult } from '../providers/provider.types';
import type {
  AIProviderId,
  BeatPlanResult,
  BeatStopInput,
  DealerRfqInput,
  DealerRfqItem,
  DealerRfqResult,
} from '../types/contracts';

@Injectable()
export class DealerDeskService {
  constructor(private readonly router: ProviderRouterService) {}

  async parseDealerRfq(
    input: DealerRfqInput,
    preferred?: AIProviderId,
  ): Promise<{ generation: GenerateResult; result: DealerRfqResult }> {
    const computed = this.computeDeterministicRfq(input);

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt:
          'You are Leadsetu WhatsApp Dealer Desk AI. Parse this Hinglish/English WhatsApp dealer RFQ message into line items and draft a fast WhatsApp quote response. Return strict JSON matching {"isRfq":boolean,"urgency":"urgent"|"normal"|"exploratory","gstInvoiceRequested":boolean,"deliveryCity":string|null,"lineItems":[{"itemText":string,"quantity":number,"unit":string}],"suggestedHinglishReply":string,"suggestedEnglishReply":string,"missingDetails":string[]}.',
        userPrompt: JSON.stringify(input),
        jsonMode: true,
        maxTokens: 450,
      },
      preferred,
      () => JSON.stringify(computed),
    );

    const parsed = this.tryParseJson<Partial<DealerRfqResult>>(generation.text);
    const merged: DealerRfqResult = {
      ...computed,
      ...(typeof parsed?.isRfq === 'boolean' ? { isRfq: parsed.isRfq } : {}),
      ...(parsed?.urgency ? { urgency: parsed.urgency } : {}),
      ...(typeof parsed?.gstInvoiceRequested === 'boolean'
        ? { gstInvoiceRequested: parsed.gstInvoiceRequested }
        : {}),
      ...(parsed?.deliveryCity !== undefined
        ? { deliveryCity: parsed.deliveryCity }
        : {}),
      lineItems:
        Array.isArray(parsed?.lineItems) && parsed.lineItems.length
          ? parsed.lineItems
          : computed.lineItems,
      suggestedHinglishReply:
        parsed?.suggestedHinglishReply || computed.suggestedHinglishReply,
      suggestedEnglishReply:
        parsed?.suggestedEnglishReply || computed.suggestedEnglishReply,
      missingDetails:
        Array.isArray(parsed?.missingDetails) && parsed.missingDetails.length
          ? parsed.missingDetails
          : computed.missingDetails,
    };

    return { generation, result: merged };
  }

  buildBeatPlan(
    stops: BeatStopInput[],
    dateLabel?: string,
  ): BeatPlanResult {
    const label = dateLabel || new Date().toISOString().slice(0, 10);
    const ranked = (stops || []).map((stop) => {
      const overdueInr = Math.max(0, Number(stop.overdueInr || 0));
      const overdueDays = Math.max(0, Number(stop.overdueDays || 0));
      const dealValue = Math.max(0, Number(stop.openDealValueInr || 0));
      const staleDays = Math.max(0, Number(stop.daysSinceLastVisit || 0));

      let priorityScore = 10;
      priorityScore += Math.min(40, Math.round(overdueInr / 10000));
      priorityScore += Math.min(20, Math.round(overdueDays / 2));
      priorityScore += Math.min(25, Math.round(dealValue / 25000));
      priorityScore += Math.min(10, Math.round(staleDays / 3));
      if (stop.urgentIssue) priorityScore += 20;

      const visitObjective =
        overdueInr > 0 && overdueDays >= 15
          ? `Collect overdue ₹${overdueInr.toLocaleString('en-IN')} (${overdueDays}d overdue)${dealValue > 0 ? ' + lock reorder' : ''}`
          : stop.urgentIssue
            ? 'Resolve urgent dealer service/dispatch issue on-site'
            : dealValue > 0
              ? `Close pipeline order (~₹${dealValue.toLocaleString('en-IN')}) & verify stock`
              : 'Routine beat check-in & catalog/scheme update';

      return {
        ...stop,
        priorityScore,
        visitObjective,
      };
    });

    // Cluster-aware ordering: sort cluster priority first, then stops within cluster
    const clusterScore = new Map<string, number>();
    for (const s of ranked) {
      const key = (s.areaCluster || 'General').trim();
      clusterScore.set(
        key,
        (clusterScore.get(key) || 0) + s.priorityScore,
      );
    }

    ranked.sort((a, b) => {
      const ca = clusterScore.get((a.areaCluster || 'General').trim()) || 0;
      const cb = clusterScore.get((b.areaCluster || 'General').trim()) || 0;
      if (cb !== ca) return cb - ca;
      return b.priorityScore - a.priorityScore;
    });

    const orderedStops = ranked.map((s, idx) => ({
      ...s,
      sequence: idx + 1,
    }));

    const totalRecoverableInr = orderedStops.reduce(
      (sum, s) => sum + Number(s.overdueInr || 0),
      0,
    );
    const totalPipelineInr = orderedStops.reduce(
      (sum, s) => sum + Number(s.openDealValueInr || 0),
      0,
    );

    const routeSummary =
      orderedStops.length > 0
        ? `${orderedStops.length} dealer stop(s) prioritized for ${label} — ₹${totalRecoverableInr.toLocaleString('en-IN')} Udhaar recovery & ₹${totalPipelineInr.toLocaleString('en-IN')} open orders. Start at ${orderedStops[0].dealerName} (${orderedStops[0].areaCluster}).`
        : `No dealer stops scheduled for ${label}.`;

    return {
      dateLabel: label,
      totalStops: orderedStops.length,
      totalRecoverableInr,
      totalPipelineInr,
      orderedStops,
      routeSummary,
    };
  }

  private computeDeterministicRfq(input: DealerRfqInput): DealerRfqResult {
    const msg = input.message || '';
    const lineItems: DealerRfqItem[] = [];

    const itemRegex =
      /(\d+)\s*(box|boxes|pcs|pieces|sheet|sheets|unit|units|kg|kgs|ton|carton|cartons|bag|bags|roll|rolls|set|sets)\s+([a-zA-Z0-9\-\.\s]{3,36}?)(?=\s*(?:aur|and|,|&|\d+\s*(?:box|pcs|sheet|unit|kg|ton|bag|roll)|noida|delhi|gurugram|gst|rate|bhej|$))/gi;

    let match: RegExpExecArray | null;
    while ((match = itemRegex.exec(msg)) !== null) {
      lineItems.push({
        quantity: Number(match[1]),
        unit: match[2].toLowerCase(),
        itemText: match[3].trim(),
      });
    }

    const gstInvoiceRequested = /\bgst\b|bill|invoice|tax/i.test(msg);
    const urgency: DealerRfqResult['urgency'] =
      /urgent|aaj|today|turant|jaldi|asap|abhi/i.test(msg)
        ? 'urgent'
        : lineItems.length > 0 || /rate|quote|price|batao|chahiye/i.test(msg)
          ? 'normal'
          : 'exploratory';

    const cityMatch = msg.match(
      /\b(Noida(?:\s*Sec(?:tor)?\s*\d+)?|Gurugram|Gurgaon|Delhi|Faridabad|Ghaziabad|Mumbai|Pune|Surat|Ahmedabad|Jaipur|Ludhiana|Bengaluru)\b/i,
    );
    const deliveryCity = cityMatch
      ? cityMatch[0]
      : input.dealerCity || null;

    const missingDetails: string[] = [];
    if (lineItems.length === 0) missingDetails.push('Exact SKU names and quantities');
    if (!deliveryCity) missingDetails.push('Delivery city / transport pin code');
    if (!gstInvoiceRequested) missingDetails.push('Confirmation whether GST billing is required');

    const dealerLabel = input.dealerName ? `${input.dealerName} ji` : 'ji';
    const itemsListText =
      lineItems.length > 0
        ? lineItems.map((i) => `${i.quantity} ${i.unit} ${i.itemText}`).join(', ')
        : 'aapki requirement';

    const suggestedHinglishReply = `Namaste ${dealerLabel}! Aapka RFQ (${itemsListText}) receive ho gaya hai${
      deliveryCity ? ` — dispatch city: ${deliveryCity}` : ''
    }. Hum best dealer slab rate + ${
      gstInvoiceRequested ? '18% GST proforma quote' : 'GST billing details'
    } ready kar rahe hain. Kripya apna GSTIN confirm kar dein agar first order hai.${
      input.companyName ? ` — ${input.companyName}` : ''
    }`;

    const suggestedEnglishReply = `Hello ${input.dealerName || 'Partner'}, we have received your RFQ for ${itemsListText}${
      deliveryCity ? ` (delivery: ${deliveryCity})` : ''
    }. Our desk is preparing your dealer-slab quotation with GST invoice details and dispatch ETA.${
      missingDetails.length ? ` Please confirm: ${missingDetails.join(', ')}.` : ''
    }`;

    return {
      isRfq: lineItems.length > 0 || /rate|quote|chahiye|order|box|pcs|gst/i.test(msg),
      urgency,
      gstInvoiceRequested,
      deliveryCity,
      lineItems,
      suggestedHinglishReply,
      suggestedEnglishReply,
      missingDetails,
    };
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
