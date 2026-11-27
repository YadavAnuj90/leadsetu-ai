import { Injectable, Logger, Optional } from '@nestjs/common';
import { OpenAiProvider } from '../providers/openai.provider';
import { ProviderRouterService } from '../providers/provider-router.service';
import type { GenerateResult } from '../providers/provider.types';
import type {
  AIProviderId,
  CallAuditInput,
  CallAuditResult,
  VoiceToCrmInput,
  VoiceToCrmResult,
  WhatsappCallPostprocessInput,
  WhatsappCallPostprocessResult,
} from '../types/contracts';

@Injectable()
export class VoiceCrmService {
  private readonly logger = new Logger(VoiceCrmService.name);

  constructor(
    private readonly router: ProviderRouterService,
    @Optional() private readonly openAiProvider?: OpenAiProvider,
  ) {}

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

  /**
   * Post-call Whisper Hinglish STT + 3-bullet AI Summary & BANT extraction for WhatsApp calls.
   */
  async processWhatsappCall(
    input: WhatsappCallPostprocessInput,
    preferred?: AIProviderId,
  ): Promise<{
    generation: GenerateResult;
    result: WhatsappCallPostprocessResult;
  }> {
    let transcript = String(input.transcript || '').trim();
    let sttProvider: WhatsappCallPostprocessResult['sttProvider'] = transcript
      ? 'provided-transcript'
      : 'fallback';

    if (
      !transcript &&
      (input.recordingUrl || input.audioDataUrl) &&
      this.openAiProvider?.isConfigured()
    ) {
      try {
        const stt = await this.openAiProvider.transcribeAudio({
          audioUrl: input.recordingUrl,
          audioDataUrl: input.audioDataUrl,
        });
        if (stt.text) {
          transcript = stt.text;
          sttProvider = 'openai-whisper';
        }
      } catch (err) {
        this.logger.warn(
          `Whisper transcription failed, falling back gracefully: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    if (!transcript) {
      const who = input.buyerName || input.company || 'Buyer';
      const dur = Math.max(0, Number(input.durationSeconds || 0));
      transcript = `[${input.direction === 'inbound' ? 'Inbound' : 'Outbound'} WhatsApp call with ${who}, duration ${dur}s${
        input.recordingUrl ? ' — audio captured on Cloudinary' : ''
      }. Configure OPENAI_API_KEY in leadsetu-ai to enable live Whisper Hinglish speech-to-text.]`;
      sttProvider = 'fallback';
    }

    const baseVoice = this.computeDeterministicVoiceExtraction({
      transcript,
      repName: input.agentName,
      leadOrDealerName: input.buyerName || input.company,
    });

    const todayIso = new Date().toISOString().slice(0, 10);
    const tomorrowIso = new Date(Date.now() + 86400000)
      .toISOString()
      .slice(0, 10);

    const deterministicFallback: WhatsappCallPostprocessResult = {
      transcript,
      sttProvider,
      languageDetected: baseVoice.languageDetected,
      summaryBullets: [
        `${input.direction === 'inbound' ? 'Inbound' : 'Outbound'} WhatsApp call (${Math.max(
          0,
          Number(input.durationSeconds || 0),
        )}s) with ${input.buyerName || input.company || 'buyer'} (${baseVoice.languageDetected} conversation).`,
        baseVoice.leadUpdate.quotedValueInr || baseVoice.leadUpdate.moqUnits
          ? `Discussed ${
              baseVoice.leadUpdate.moqUnits
                ? `${baseVoice.leadUpdate.moqUnits} units`
                : 'B2B requirement'
            }${
              baseVoice.leadUpdate.quotedValueInr
                ? ` around ₹${baseVoice.leadUpdate.quotedValueInr.toLocaleString('en-IN')}`
                : ''
            }${baseVoice.leadUpdate.gstIncluded ? ' (18% GST discussed)' : ''}.`
          : baseVoice.summary,
        `Next action: ${baseVoice.nextTask.title} (${baseVoice.nextTask.dueHint}).`,
      ],
      aiSummary: '',
      bantUpdates: {
        budget: baseVoice.leadUpdate.quotedValueInr
          ? `₹${baseVoice.leadUpdate.quotedValueInr.toLocaleString('en-IN')}`
          : null,
        authority: input.buyerName || null,
        need:
          baseVoice.leadUpdate.productInterest &&
          baseVoice.leadUpdate.productInterest.length > 0
            ? baseVoice.leadUpdate.productInterest.join(', ')
            : baseVoice.leadUpdate.moqUnits
              ? `${baseVoice.leadUpdate.moqUnits} units inquiry`
              : null,
        timeline: baseVoice.nextTask.dueHint || null,
        nextFollowUpDate:
          /\b(tomorrow|kal)\b/i.test(transcript) ? tomorrowIso : null,
        sentiment: baseVoice.sentiment,
        objections: baseVoice.objections,
        commitments: baseVoice.commitments,
      },
    };
    deterministicFallback.aiSummary = deterministicFallback.summaryBullets
      .map((b) => `• ${b}`)
      .join('\n');

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt: `You are Leadsetu Post-Call Hinglish Sales Intelligence AI. Given a WhatsApp voice call transcript in Hinglish, Hindi, or English (reference today's date: ${todayIso}), produce:
1) Clean English/Hinglish normalized transcript snippet if noisy,
2) Exactly 3 concise bullet points summarizing the call (buyer intent, commercial/GST/MOQ numbers, agreed next step),
3) Structured BANT fields & nextFollowUpDate (YYYY-MM-DD if determinable, else null).
Return strict JSON matching {"languageDetected":"hinglish"|"hindi"|"english","summaryBullets":[string,string,string],"bantUpdates":{"budget":string|null,"authority":string|null,"need":string|null,"timeline":string|null,"nextFollowUpDate":string|null,"sentiment":"positive"|"neutral"|"cautious"|"negative","objections":string[],"commitments":string[]}}.`,
        userPrompt: JSON.stringify({
          transcript,
          buyerName: input.buyerName,
          company: input.company,
          agentName: input.agentName,
          direction: input.direction,
          durationSeconds: input.durationSeconds,
        }),
        jsonMode: true,
        maxTokens: 520,
      },
      preferred,
      () => JSON.stringify(deterministicFallback),
    );

    const parsed = this.tryParseJson<Partial<WhatsappCallPostprocessResult>>(
      generation.text,
    );
    const bullets =
      Array.isArray(parsed?.summaryBullets) && parsed.summaryBullets.length > 0
        ? parsed.summaryBullets
            .map((b) => String(b || '').replace(/^[•\-*]\s*/, '').trim())
            .filter(Boolean)
            .slice(0, 3)
        : deterministicFallback.summaryBullets;

    const merged: WhatsappCallPostprocessResult = {
      transcript,
      sttProvider,
      languageDetected:
        parsed?.languageDetected || deterministicFallback.languageDetected,
      summaryBullets: bullets,
      aiSummary: bullets.map((b) => `• ${b}`).join('\n'),
      bantUpdates: {
        ...deterministicFallback.bantUpdates,
        ...(parsed?.bantUpdates || {}),
        objections: Array.isArray(parsed?.bantUpdates?.objections)
          ? parsed.bantUpdates.objections
          : deterministicFallback.bantUpdates.objections,
        commitments: Array.isArray(parsed?.bantUpdates?.commitments)
          ? parsed.bantUpdates.commitments
          : deterministicFallback.bantUpdates.commitments,
      },
    };

    return { generation, result: merged };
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
