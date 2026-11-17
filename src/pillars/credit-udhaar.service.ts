import { Injectable } from '@nestjs/common';
import { ProviderRouterService } from '../providers/provider-router.service';
import type { GenerateResult } from '../providers/provider.types';
import type {
  AIProviderId,
  CreditRiskInput,
  CreditRiskResult,
  UdhaarReminderInput,
} from '../types/contracts';

@Injectable()
export class CreditUdhaarService {
  constructor(private readonly router: ProviderRouterService) {}

  async scoreCreditRisk(
    input: CreditRiskInput,
    preferred?: AIProviderId,
  ): Promise<{ generation: GenerateResult; result: CreditRiskResult }> {
    const computed = this.computeDeterministicCreditRisk(input);

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt:
          'You are Leadsetu Udhaar & Credit Control AI for Indian B2B distributors. Analyze credit utilization, overdue aging, bounced cheques, and any Hinglish payment promise. Respond with strict JSON matching {"riskScore":number,"riskTier":"LOW"|"MEDIUM"|"HIGH"|"CRITICAL","recommendedAction":"approve_dispatch"|"request_partial_advance"|"hold_dispatch"|"escalate_owner_recovery","summary":string,"reasons":string[]}.',
        userPrompt: JSON.stringify({ input, baseline: computed }),
        jsonMode: true,
        maxTokens: 320,
      },
      preferred,
      () => JSON.stringify(computed),
    );

    const parsed = this.tryParseJson<Partial<CreditRiskResult>>(generation.text);
    const merged: CreditRiskResult = {
      ...computed,
      ...(typeof parsed?.riskScore === 'number'
        ? { riskScore: Math.min(100, Math.max(0, Math.round(parsed.riskScore))) }
        : {}),
      ...(parsed?.riskTier ? { riskTier: parsed.riskTier } : {}),
      ...(parsed?.recommendedAction
        ? { recommendedAction: parsed.recommendedAction }
        : {}),
      ...(parsed?.summary ? { summary: parsed.summary } : {}),
      ...(Array.isArray(parsed?.reasons) && parsed.reasons.length
        ? { reasons: parsed.reasons.slice(0, 5) }
        : {}),
    };

    return { generation, result: merged };
  }

  async draftUdhaarReminder(
    input: UdhaarReminderInput,
    preferred?: AIProviderId,
  ): Promise<{
    generation: GenerateResult;
    message: string;
    tone: string;
    language: string;
  }> {
    const tone =
      input.tone ||
      (input.overdueDays >= 45
        ? 'final_warning'
        : input.overdueDays >= 20
          ? 'overdue_alert'
          : input.overdueDays >= 7
            ? 'firm'
            : 'gentle');
    const language = input.language || 'hinglish';
    const fallbackMessage = this.buildFallbackReminder({
      ...input,
      tone,
      language,
    });

    const generation = await this.router.generateWithFallback(
      {
        systemPrompt: `Write a respectful yet clear Indian B2B payment recovery WhatsApp message in ${language} with tone=${tone}. Use Indian Rupee formatting (₹) and keep under 80 words. Do not use abusive language.`,
        userPrompt: JSON.stringify({ ...input, tone, language }),
        maxTokens: 240,
      },
      preferred,
      () => fallbackMessage,
    );

    return {
      generation,
      message: generation.text.trim() || fallbackMessage,
      tone,
      language,
    };
  }

  extractPromiseFromText(text?: string): CreditRiskResult['extractedPromise'] {
    if (!text || !text.trim()) {
      return { hasPromise: false, promisedAmountInr: null, promisedTimeline: null };
    }

    const amountMatch = text.match(
      /(?:rs\.?|₹|inr)?\s*(\d+(?:\.\d+)?)\s*(k|thousand|lakh|lac|l)?/i,
    );
    let promisedAmountInr: number | null = null;
    if (amountMatch && amountMatch[1]) {
      const base = Number(amountMatch[1]);
      const unit = (amountMatch[2] || '').toLowerCase();
      if (Number.isFinite(base) && base > 0) {
        if (unit === 'k' || unit === 'thousand') promisedAmountInr = Math.round(base * 1000);
        else if (unit === 'lakh' || unit === 'lac' || unit === 'l')
          promisedAmountInr = Math.round(base * 100000);
        else if (base >= 500) promisedAmountInr = Math.round(base);
      }
    }

    const timeMatch = text.match(
      /\b(today|aaj|tomorrow|kal|parso|monday|tuesday|wednesday|thursday|friday|saturday|sunday|somwar|mangalwar|budhwar|shukrawar|next week|agle hafte|month end|\d{1,2}\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|tarikh)?)\b/i,
    );
    const promisedTimeline = timeMatch ? timeMatch[0] : null;
    const hasPromise = Boolean(
      promisedTimeline ||
        promisedAmountInr ||
        /neft|rtgs|upi|cheque|transfer|bhej|clear|pay/i.test(text),
    );

    return { hasPromise, promisedAmountInr, promisedTimeline };
  }

  private computeDeterministicCreditRisk(input: CreditRiskInput): CreditRiskResult {
    const limit = Math.max(0, Number(input.creditLimitInr || 0));
    const outstanding = Math.max(0, Number(input.outstandingInr || 0));
    const overdue = Math.max(0, Number(input.overdueInr || 0));
    const maxDays = Math.max(0, Number(input.maxOverdueDays || 0));
    const orderVal = Math.max(0, Number(input.orderValueInr || 0));
    const bounced = Math.max(0, Number(input.bouncedCheques || 0));

    const projectedExposureInr = outstanding + orderVal;
    const utilizationPct =
      limit > 0
        ? Math.round((projectedExposureInr / limit) * 100)
        : projectedExposureInr > 0
          ? 100
          : 0;

    let riskScore = 10;
    const reasons: string[] = [];

    if (maxDays >= 60) {
      riskScore += 36;
      reasons.push(`Critical overdue aging (${maxDays} days past due)`);
    } else if (maxDays >= 30) {
      riskScore += 25;
      reasons.push(`30+ days overdue balance (₹${overdue.toLocaleString('en-IN')})`);
    } else if (maxDays >= 10) {
      riskScore += 14;
      reasons.push(`Overdue by ${maxDays} days`);
    }

    if (utilizationPct > 110) {
      riskScore += 24;
      reasons.push(`Projected exposure exceeds credit limit (${utilizationPct}%)`);
    } else if (utilizationPct >= 85) {
      riskScore += 15;
      reasons.push(`High credit utilization (${utilizationPct}%)`);
    }

    if (bounced > 0) {
      riskScore += Math.min(25, bounced * 15);
      reasons.push(`${bounced} bounced cheque/NACH bounce history`);
    }

    if (overdue > 0 && outstanding > 0 && overdue / outstanding >= 0.5) {
      riskScore += 10;
      reasons.push('Over 50% of outstanding ledger is past due');
    }

    const extractedPromise = this.extractPromiseFromText(input.recentPromiseText);
    if (extractedPromise.hasPromise && maxDays < 45) {
      riskScore = Math.max(8, riskScore - 6);
      reasons.push(
        `Recent payment vaada noted (${extractedPromise.promisedTimeline || 'timeline shared'})`,
      );
    }

    riskScore = Math.min(99, Math.max(5, Math.round(riskScore)));

    const riskTier: CreditRiskResult['riskTier'] =
      riskScore >= 75
        ? 'CRITICAL'
        : riskScore >= 52
          ? 'HIGH'
          : riskScore >= 28
            ? 'MEDIUM'
            : 'LOW';

    const recommendedAction: CreditRiskResult['recommendedAction'] =
      riskScore >= 78
        ? 'escalate_owner_recovery'
        : riskScore >= 55
          ? 'hold_dispatch'
          : riskScore >= 32
            ? 'request_partial_advance'
            : 'approve_dispatch';

    const summary = `${input.dealerName}: ${riskTier} Udhaar risk (${riskScore}/100). Exposure ₹${projectedExposureInr.toLocaleString('en-IN')} vs limit ₹${limit.toLocaleString('en-IN')} (${utilizationPct}%). Recommended: ${recommendedAction.replace(/_/g, ' ')}.`;

    return {
      riskScore,
      riskTier,
      recommendedAction,
      utilizationPct,
      projectedExposureInr,
      extractedPromise,
      reasons,
      summary,
    };
  }

  private buildFallbackReminder(
    input: Required<Pick<UdhaarReminderInput, 'tone' | 'language'>> &
      UdhaarReminderInput,
  ): string {
    const contact = input.contactPerson || `${input.dealerName} ji`;
    const amt = `₹${Number(input.overdueInr || 0).toLocaleString('en-IN')}`;
    const inv = input.invoiceNumber ? ` (Invoice ${input.invoiceNumber})` : '';
    const linkPart = input.paymentLink ? ` Payment link: ${input.paymentLink}` : '';
    const sender = input.companyName || 'Accounts Desk';

    if (input.language === 'english') {
      if (input.tone === 'final_warning') {
        return `Dear ${contact}, your overdue balance of ${amt}${inv} is pending for ${input.overdueDays} days. Dispatch for new orders is temporarily on hold until settlement. Kindly clear today via NEFT/UPI.${linkPart} — ${sender}`;
      }
      if (input.tone === 'firm' || input.tone === 'overdue_alert') {
        return `Hello ${contact}, friendly reminder from ${sender}: ${amt}${inv} has been overdue for ${input.overdueDays} days. Please share payment UTR or expected release date today.${linkPart}`;
      }
      return `Namaste ${contact}, gentle reminder regarding ${amt}${inv} (${input.overdueDays} days overdue). Kindly process at your convenience and confirm on WhatsApp.${linkPart} — ${sender}`;
    }

    if (input.language === 'hindi') {
      return `नमस्ते ${contact}, ${sender} की ओर से विनम्र अनुस्मारक: आपका बकाया भुगतान ${amt}${inv} (${input.overdueDays} दिन से लंबित) अभी शेष है। कृपया आज NEFT/UPI द्वारा भुगतान कर रसीद साझा करें।${linkPart}`;
    }

    if (input.tone === 'final_warning') {
      return `Namaste ${contact}, ${sender} Accounts se urgent reminder: aapka ${amt}${inv} pichle ${input.overdueDays} din se overdue hai. Naye order ka dispatch temporarily hold par hai jab tak bill clear na ho. Kripya aaj payment transfer karke UTR share karein.${linkPart}`;
    }
    if (input.tone === 'firm' || input.tone === 'overdue_alert') {
      return `Namaste ${contact}, ${sender} se reminder hai ki ${amt}${inv} (${input.overdueDays} din overdue) abhi pending hai. Kripya aaj NEFT/UPI kar dein ya exact payment date confirm kar dein.${linkPart}`;
    }
    return `Namaste ${contact}! Hope business accha chal raha hai. Chhota sa reminder tha: ${amt}${inv} (${input.overdueDays} din) pending hai. Jab transfer karein toh ek baar UTR share kar dijiyega.${linkPart} — ${sender}`;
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
