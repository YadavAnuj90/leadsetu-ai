import { Injectable } from '@nestjs/common';
import { ProviderRouterService } from '../providers/provider-router.service';
import type { GenerateResult } from '../providers/provider.types';
import type {
  AIProviderId,
  CallAuditInput,
  CallAuditResult,
  VoiceToCrmInput,
  VoiceToCrmResult,
} from '../types/contracts';

@Injectable()
export class VoiceCrmService {
  constructor(private readonly router: ProviderRouterService) {}

  async extractVoiceToCrm(
    input: VoiceToCrmInput,
    preferred?: AIProviderId,
  ): Promise<{ generation: GenerateResult; result: VoiceToCrmResult }> {
    const computed = this.computeDeterministicVoiceExtraction(input);

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt:
          'You are Leadsetu Hinglish Voice-to-CRM AI for Indian B2B field sales reps. Extract structured CRM entities from messy Hindi/Hinglish/English call transcripts. Return strict JSON matching {"languageDetected":"hinglish"|"hindi"|"english","summary":string,"sentiment":"positive"|"neutral"|"cautious"|"negative","leadUpdate":{"buyerName":string,"city":string,"productInterest":string[],"moqUnits":number|null,"quotedValueInr":number|null,"gstIncluded":boolean,"paymentTerms":string|null},"nextTask":{"title":string,"dueHint":string,"priority":"high"|"medium"|"low"},"objections":string[],"commitments":string[]}.',
        userPrompt: JSON.stringify(input),
        jsonMode: true,
        maxTokens: 450,
      },
      preferred,
      () => JSON.stringify(computed),
    );

    const parsed = this.tryParseJson<Partial<VoiceToCrmResult>>(generation.text);
    const merged: VoiceToCrmResult = {
      ...computed,
      ...(parsed?.languageDetected
        ? { languageDetected: parsed.languageDetected }
        : {}),
      ...(parsed?.summary ? { summary: parsed.summary } : {}),
      ...(parsed?.sentiment ? { sentiment: parsed.sentiment } : {}),
      leadUpdate: {
        ...computed.leadUpdate,
        ...(parsed?.leadUpdate || {}),
      },
      nextTask: {
        ...computed.nextTask,
        ...(parsed?.nextTask || {}),
      },
      objections:
        Array.isArray(parsed?.objections) && parsed.objections.length
          ? parsed.objections
          : computed.objections,
      commitments:
        Array.isArray(parsed?.commitments) && parsed.commitments.length
          ? parsed.commitments
          : computed.commitments,
    };

    return { generation, result: merged };
  }

  async auditCall(
    input: CallAuditInput,
    preferred?: AIProviderId,
  ): Promise<{ generation: GenerateResult; result: CallAuditResult }> {
    const computed = this.computeDeterministicCallAudit(input);

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt:
          'You are Leadsetu Sales Call QA Auditor. Grade an Indian B2B sales call transcript (English or Hinglish) on qualification, GST/price clarity, credit terms, objection handling, next step, and kacha-bill compliance risks. Return strict JSON matching {"auditScore":number,"verdict":"EXCELLENT"|"GOOD"|"NEEDS_COACHING"|"COMPLIANCE_FLAG","checklist":{"requirementQualified":boolean,"pricingAndGstAnchored":boolean,"creditTermsClarified":boolean,"objectionAddressed":boolean,"nextStepLocked":boolean},"strengths":string[],"missedChecks":string[],"complianceFlags":string[],"coachingTip":string}.',
        userPrompt: JSON.stringify({ input, baseline: computed }),
        jsonMode: true,
        maxTokens: 420,
      },
      preferred,
      () => JSON.stringify(computed),
    );

    const parsed = this.tryParseJson<Partial<CallAuditResult>>(generation.text);
    const merged: CallAuditResult = {
      ...computed,
      ...(typeof parsed?.auditScore === 'number'
        ? { auditScore: Math.min(100, Math.max(0, Math.round(parsed.auditScore))) }
        : {}),
      ...(parsed?.verdict ? { verdict: parsed.verdict } : {}),
      checklist: {
        ...computed.checklist,
        ...(parsed?.checklist || {}),
      },
      strengths:
        Array.isArray(parsed?.strengths) && parsed.strengths.length
          ? parsed.strengths
          : computed.strengths,
      missedChecks:
        Array.isArray(parsed?.missedChecks) && parsed.missedChecks.length
          ? parsed.missedChecks
          : computed.missedChecks,
      complianceFlags:
        Array.isArray(parsed?.complianceFlags) && parsed.complianceFlags.length
          ? parsed.complianceFlags
          : computed.complianceFlags,
      coachingTip: parsed?.coachingTip || computed.coachingTip,
    };

    return { generation, result: merged };
  }

  private computeDeterministicVoiceExtraction(
    input: VoiceToCrmInput,
  ): VoiceToCrmResult {
    const text = input.transcript || '';
    const lower = text.toLowerCase();

    const hinglishHints =
      /\b(hai|hain|kal|aaj|baje|mein|se|baat|hui|chahiye|bhej|karna|karenge|denge|udhaar|bill|bhai|ji|din|rate|maang)\b/i;
    const devanagari = /[\u0900-\u097F]/.test(text);
    const languageDetected: VoiceToCrmResult['languageDetected'] = devanagari
      ? 'hindi'
      : hinglishHints.test(lower)
        ? 'hinglish'
        : 'english';

    // Extract INR quote value ("1.8 lakh", "50k", "₹2,40,000") across all matches so "Sector 62" doesn't shadow later currency mentions
    let quotedValueInr: number | null = null;
    const valRegex =
      /(?:(rs\.?|₹|inr)\s*)?(\d+(?:,\d+)*(?:\.\d+)?)\s*(lakh|lac|k|crore|cr)?(?=\s|$|,|\.)/gi;
    for (const m of text.matchAll(valRegex)) {
      const hasCurrency = Boolean(m[1]);
      const n = Number((m[2] || '').replace(/,/g, ''));
      const unit = (m[3] || '').toLowerCase();
      if (!Number.isFinite(n) || n <= 0) continue;
      if (!hasCurrency && !unit && n < 1000) continue;
      if (unit === 'cr' || unit === 'crore') {
        quotedValueInr = Math.round(n * 10000000);
        break;
      }
      if (unit === 'lakh' || unit === 'lac') {
        quotedValueInr = Math.round(n * 100000);
        break;
      }
      if (unit === 'k') {
        quotedValueInr = Math.round(n * 1000);
        break;
      }
      if (hasCurrency || n >= 1000) {
        quotedValueInr = Math.round(n);
        break;
      }
    }

    // Extract MOQ ("200 box", "2 piece", "50 pcs", "100 units", "5 ton")
    let moqUnits: number | null = null;
    const moqMatch = text.match(
      /\b(\d+)\s*(box|boxes|pc|pcs|piece|pieces|unit|units|sheet|sheets|kg|kgs|ton|tons|carton|cartons|bag|bags|set|sets|nos)\b/i,
    );
    if (moqMatch && moqMatch[1]) {
      moqUnits = Number(moqMatch[1]);
    }

    // City detection
    const cityMatch = text.match(
      /\b(Noida|Sector\s*\d+|Gurugram|Gurgaon|Delhi|Faridabad|Ghaziabad|Mumbai|Pune|Surat|Ahmedabad|Jaipur|Bengaluru|Bangalore|Chennai|Hyderabad|Ludhiana|Indore|Kanpur)\b/i,
    );
    const city = cityMatch ? cityMatch[0] : input.cityHint;

    const gstIncluded = /\bgst\b|\bbill\b|tax invoice/i.test(text);

    // Payment terms ("15 din credit", "30 days", "advance", "NEFT")
    const termsMatch = text.match(
      /\b(\d+\s*(?:din|day|days)\s*(?:credit|udhaar)?|50%\s*advance|100%\s*advance|advance\s*payment|cod|neft|rtgs)\b/i,
    );
    const paymentTerms = termsMatch ? termsMatch[0] : null;

    // Next follow-up timing
    const dueMatch = text.match(
      /\b(kal\s*(?:subah|shaam)?(?:\s*\d{1,2}\s*baje)?|tomorrow\s*(?:\d{1,2}\s*(?:am|pm))?|aaj\s*shaam|monday|parso|next week)\b/i,
    );
    const dueHint = dueMatch ? dueMatch[0] : 'Tomorrow 11:00 AM';

    const objections: string[] = [];
    if (/price|rate\s*(zyada|high|mahanga)|discount|kam\s*kar/i.test(text)) {
      objections.push('Pricing / rate discount requested by buyer');
    }
    if (/credit|udhaar|\d+\s*(?:din|days)/i.test(text)) {
      objections.push(`Credit period requested (${paymentTerms || 'credit terms'})`);
    }
    if (/delay|late|stock|delivery/i.test(text)) {
      objections.push('Delivery timeline / stock availability concern');
    }

    const commitments: string[] = [];
    if (/confirm|order|po|bhej|finalize/i.test(text)) {
      commitments.push(`Buyer follow-up commitment for ${dueHint}`);
    }
    if (gstIncluded) {
      commitments.push('Share 18% GST proforma quotation');
    }

    const sentiment: VoiceToCrmResult['sentiment'] = /cancel|not interested|nahi chahiye|band/i.test(
      lower,
    )
      ? 'negative'
      : /confirm|final|ready|bhej do|order/i.test(lower)
        ? 'positive'
        : objections.length > 0
          ? 'cautious'
          : 'neutral';

    const buyerLabel = input.leadOrDealerName || 'Buyer / Dealer';
    const summary = `${buyerLabel}${city ? ` (${city})` : ''}: ${
      moqUnits ? `MOQ ${moqUnits} units` : 'Requirement discussed'
    }${quotedValueInr ? `, quote ~₹${quotedValueInr.toLocaleString('en-IN')}` : ''}${
      paymentTerms ? `, terms: ${paymentTerms}` : ''
    }. Next step (${dueHint}).`;

    return {
      languageDetected,
      summary,
      sentiment,
      leadUpdate: {
        buyerName: input.leadOrDealerName,
        city,
        moqUnits,
        quotedValueInr,
        gstIncluded,
        paymentTerms,
      },
      nextTask: {
        title: `Follow up with ${buyerLabel} (${dueHint})`,
        dueHint,
        priority: quotedValueInr && quotedValueInr >= 100000 ? 'high' : 'medium',
      },
      objections,
      commitments,
    };
  }

  private computeDeterministicCallAudit(input: CallAuditInput): CallAuditResult {
    const t = (input.transcript || '').toLowerCase();

    const requirementQualified = /\b(qty|quantity|moq|box|pcs|ton|kg|need|chahiye|requirement|size|spec)\b/.test(
      t,
    );
    const pricingAndGstAnchored = /\b(gst|tax|price|rate|quote|proforma|₹|rs|lakh|margin)\b/.test(
      t,
    );
    const creditTermsClarified = /\b(advance|credit|payment|neft|upi|days|din|rtgs|terms)\b/.test(
      t,
    );
    const objectionAddressed =
      !/\b(discount|mahanga|competitor|delay|credit)\b/.test(t) ||
      /\b(quality|warranty|dispatch|bulk|slab|guarantee|margin)\b/.test(t);
    const nextStepLocked = /\b(kal|tomorrow|baje|am|pm|monday|whatsapp|send|bhej|schedule|follow)\b/.test(
      t,
    );

    const complianceFlags: string[] = [];
    if (/\b(kacha\s*bill|bina\s*bill|no\s*gst|without\s*gst|cash\s*adjustment)\b/.test(t)) {
      complianceFlags.push(
        'Non-compliant billing phrase detected ("kacha bill / without GST").',
      );
    }
    if (/\b(personal\s*upi|mere\s*personal|personal\s*account)\b/.test(t)) {
      complianceFlags.push(
        'Possible personal UPI/account collection mention — must use company current account.',
      );
    }

    const checks = [
      { ok: requirementQualified, label: 'MOQ / specification qualification' },
      { ok: pricingAndGstAnchored, label: 'Price & GST proforma anchoring' },
      { ok: creditTermsClarified, label: 'Advance / credit terms clarification' },
      { ok: objectionAddressed, label: 'Commercial objection handling' },
      { ok: nextStepLocked, label: 'Time-bound follow-up / next step locked' },
    ];

    const passed = checks.filter((c) => c.ok).length;
    let auditScore = Math.round((passed / checks.length) * 90) + 10;
    if (complianceFlags.length > 0) {
      auditScore = Math.max(15, auditScore - 35 * complianceFlags.length);
    }

    const strengths = checks.filter((c) => c.ok).map((c) => c.label);
    const missedChecks = checks.filter((c) => !c.ok).map((c) => c.label);

    const verdict: CallAuditResult['verdict'] =
      complianceFlags.length > 0
        ? 'COMPLIANCE_FLAG'
        : auditScore >= 85
          ? 'EXCELLENT'
          : auditScore >= 65
            ? 'GOOD'
            : 'NEEDS_COACHING';

    const coachingTip =
      complianceFlags.length > 0
        ? 'Immediate coaching: Reinforce 100% GST-compliant invoicing and company-account-only collections.'
        : missedChecks.length > 0
          ? `Coach ${input.repName || 'rep'} to explicitly confirm: ${missedChecks[0]}.`
          : `Strong B2B discovery and closing discipline by ${input.repName || 'rep'}.`;

    return {
      auditScore,
      verdict,
      checklist: {
        requirementQualified,
        pricingAndGstAnchored,
        creditTermsClarified,
        objectionAddressed,
        nextStepLocked,
      },
      strengths,
      missedChecks,
      complianceFlags,
      coachingTip,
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
