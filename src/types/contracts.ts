// ─────────────────────────────────────────────────────
//  LEADSETU SHARED CONTRACTS  (types/contracts.ts)
//  Keep AI Gateway contracts compatible across repos.
// ─────────────────────────────────────────────────────

// ── AI Gateway Request / Response ────────────────────

export interface AIRequest {
  tenantId: string;
  userId: string;
  userRole?: 'owner' | 'admin' | 'manager' | 'agent' | 'super_admin';
  task: AITask;
  context: Record<string, unknown>;
  maxTokens?: number;
  preferredProvider?: AIProviderId;
  providerKeys?: {
    openaiApiKey?: string;
    geminiApiKey?: string;
    claudeApiKey?: string;
  };
}

export type AIProviderId = 'gemini' | 'openai' | 'claude' | 'fallback';

export type AITask =
  | 'lead_summary'
  | 'conversation_summary'
  | 'reply_draft'
  | 'lead_score'
  | 'next_action'
  | 'crm_qa'
  | 'workflow_draft'
  | 'credit_risk_score'
  | 'udhaar_reminder_draft'
  | 'voice_to_crm_extract'
  | 'call_audit_score'
  | 'whatsapp_call_postprocess'
  | 'dealer_rfq_parse'
  | 'voice_note_rfq_quote'
  | 'beat_route_plan';

export interface AIResponse {
  requestId: string;
  task: AITask;
  result: string;
  structured?: Record<string, unknown>;
  sources?: AISource[];
  model: string;
  provider?: AIProviderId;
  tokensUsed: number;
  durationMs: number;
}

export interface AISource {
  entityType: string;
  entityId: string;
  excerpt: string;
}

// ── AI Tool Call ──────────────────────────────────────

export interface AIToolCall {
  tool: string;
  args: Record<string, unknown>;
  requiresApproval: boolean;
}

export interface AIToolResult {
  tool: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

// ── Usage / Metering ──────────────────────────────────

export interface AIUsageRecord {
  tenantId: string;
  userId: string;
  task: AITask;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costEstimateUsd?: number;
  createdAt: string;
}

// ── Pillar 1: Credit Control & Udhaar Recovery ────────

export interface CreditRiskInput {
  dealerName: string;
  gstin?: string;
  creditLimitInr: number;
  outstandingInr: number;
  overdueInr: number;
  maxOverdueDays: number;
  bouncedCheques?: number;
  averagePaymentDays?: number;
  orderValueInr?: number;
  recentPromiseText?: string;
}

export interface CreditRiskResult {
  riskScore: number; // 0 (safe) .. 100 (critical default risk)
  riskTier: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  recommendedAction:
    | 'approve_dispatch'
    | 'request_partial_advance'
    | 'hold_dispatch'
    | 'escalate_owner_recovery';
  utilizationPct: number;
  projectedExposureInr: number;
  extractedPromise: {
    hasPromise: boolean;
    promisedAmountInr: number | null;
    promisedTimeline: string | null;
  };
  reasons: string[];
  summary: string;
}

export interface UdhaarReminderInput {
  dealerName: string;
  contactPerson?: string;
  invoiceNumber?: string;
  overdueInr: number;
  overdueDays: number;
  tone?: 'gentle' | 'firm' | 'overdue_alert' | 'final_warning';
  language?: 'hinglish' | 'english' | 'hindi';
  paymentLink?: string;
  companyName?: string;
}

// ── Pillar 2: Hinglish Voice-to-CRM & Call Audit ──────

export interface VoiceToCrmInput {
  transcript: string;
  repName?: string;
  leadOrDealerName?: string;
  cityHint?: string;
}

export interface VoiceToCrmResult {
  languageDetected: 'hinglish' | 'hindi' | 'english';
  summary: string;
  sentiment: 'positive' | 'neutral' | 'cautious' | 'negative';
  leadUpdate: {
    buyerName?: string;
    city?: string;
    productInterest?: string[];
    moqUnits?: number | null;
    quotedValueInr?: number | null;
    gstIncluded?: boolean;
    paymentTerms?: string | null;
  };
  nextTask: {
    title: string;
    dueHint: string;
    priority: 'high' | 'medium' | 'low';
  };
  objections: string[];
  commitments: string[];
}

export interface CallAuditInput {
  transcript: string;
  repName?: string;
  callDurationSec?: number;
  dealStage?: string;
}

export interface CallAuditResult {
  auditScore: number; // 0..100
  verdict: 'EXCELLENT' | 'GOOD' | 'NEEDS_COACHING' | 'COMPLIANCE_FLAG';
  checklist: {
    requirementQualified: boolean;
    pricingAndGstAnchored: boolean;
    creditTermsClarified: boolean;
    objectionAddressed: boolean;
    nextStepLocked: boolean;
  };
  strengths: string[];
  missedChecks: string[];
  complianceFlags: string[];
  coachingTip: string;
}

export interface WhatsappCallPostprocessInput {
  recordingUrl?: string;
  audioDataUrl?: string;
  transcript?: string;
  buyerName?: string;
  company?: string;
  agentName?: string;
  direction?: 'inbound' | 'outbound';
  durationSeconds?: number;
}

export interface WhatsappCallPostprocessResult {
  transcript: string;
  sttProvider: 'openai-whisper' | 'provided-transcript' | 'fallback';
  languageDetected: 'hinglish' | 'hindi' | 'english';
  summaryBullets: string[];
  aiSummary: string;
  bantUpdates: {
    budget: string | null;
    authority: string | null;
    need: string | null;
    timeline: string | null;
    nextFollowUpDate: string | null;
    sentiment: 'positive' | 'neutral' | 'cautious' | 'negative';
    objections: string[];
    commitments: string[];
  };
}

// ── Pillar 3: WhatsApp Dealer Desk & Field Beats ──────

export interface DealerRfqInput {
  message: string;
  dealerName?: string;
  dealerCity?: string;
  companyName?: string;
}

export interface DealerRfqItem {
  itemText: string;
  quantity: number;
  unit: string;
}

export interface DealerRfqResult {
  isRfq: boolean;
  urgency: 'urgent' | 'normal' | 'exploratory';
  gstInvoiceRequested: boolean;
  deliveryCity: string | null;
  lineItems: DealerRfqItem[];
  suggestedHinglishReply: string;
  suggestedEnglishReply: string;
  missingDetails: string[];
}

export interface CatalogProductHint {
  id: string;
  name: string;
  sku?: string;
  hsnSac?: string;
  unitPrice: number;
  gstRate?: number;
  category?: string;
  unit?: string;
}

export interface VoiceNoteRfqQuoteInput {
  audioUrl?: string;
  audioDataUrl?: string;
  transcript?: string;
  dealerName?: string;
  dealerCity?: string;
  companyName?: string;
  catalogProducts?: CatalogProductHint[];
}

export interface MatchedQuoteLineItem {
  itemText: string;
  quantity: number;
  unit: string;
  matchedProductId?: string;
  matchedSku?: string;
  matchedName?: string;
  hsnSac: string;
  unitPrice: number;
  gstRate: number;
  lineTotal: number;
  matchConfidence: 'exact' | 'fuzzy' | 'unmatched';
}

export interface VoiceNoteRfqQuoteResult extends DealerRfqResult {
  transcript: string;
  sttProvider: 'openai-whisper' | 'provided-transcript' | 'fallback';
  languageDetected: 'hinglish' | 'hindi' | 'english';
  matchedItems: MatchedQuoteLineItem[];
  estimatedSubtotalInr: number;
  estimatedGstInr: number;
  estimatedGrandTotalInr: number;
}

export interface BeatStopInput {
  id: string;
  dealerName: string;
  areaCluster: string;
  overdueInr?: number;
  overdueDays?: number;
  openDealValueInr?: number;
  daysSinceLastVisit?: number;
  urgentIssue?: boolean;
}

export interface BeatPlanResult {
  dateLabel: string;
  totalStops: number;
  totalRecoverableInr: number;
  totalPipelineInr: number;
  orderedStops: Array<
    BeatStopInput & {
      priorityScore: number;
      visitObjective: string;
      sequence: number;
    }
  >;
  routeSummary: string;
}
