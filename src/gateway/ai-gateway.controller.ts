import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AIRequest } from '../types/contracts';
import { InternalAuthGuard } from '../policies/internal-auth.guard';
import { AiGatewayService } from './ai-gateway.service';
import type { KnowledgeChunk } from '../retrieval/retrieval.service';

@ApiTags('Leadsetu AI Gateway')
@ApiHeader({
  name: 'x-internal-secret',
  description: 'Shared INTERNAL_API_SECRET verified from leadsetu-api',
  required: false,
})
@UseGuards(InternalAuthGuard)
@Controller('ai')
export class AiGatewayController {
  constructor(private readonly gateway: AiGatewayService) {}

  @Get('health')
  @ApiOperation({ summary: 'AI service readiness, configured LLM providers & 3 pillars status' })
  health() {
    return this.gateway.getHealth();
  }

  @Post('score')
  @ApiOperation({ summary: 'Score buyer lead intent (1-100) or credit risk' })
  score(@Body() body: AIRequest) {
    return this.gateway.executeTask({
      ...body,
      task: body.task === 'credit_risk_score' ? 'credit_risk_score' : 'lead_score',
    });
  }

  @Post('summarize')
  @ApiOperation({ summary: 'Summarize lead, WhatsApp conversation, or Hinglish voice transcript' })
  summarize(@Body() body: AIRequest) {
    const task =
      body.task === 'conversation_summary' || body.task === 'voice_to_crm_extract'
        ? body.task
        : 'lead_summary';
    return this.gateway.executeTask({ ...body, task });
  }

  @Post('reply-draft')
  @ApiOperation({ summary: 'Draft Hinglish/English WhatsApp reply or Udhaar payment reminder' })
  replyDraft(@Body() body: AIRequest) {
    const task =
      body.task === 'udhaar_reminder_draft'
        ? 'udhaar_reminder_draft'
        : 'reply_draft';
    return this.gateway.executeTask({ ...body, task });
  }

  @Post('chat')
  @ApiOperation({ summary: 'Tenant-scoped RAG CRM Q&A Copilot' })
  chat(@Body() body: AIRequest) {
    return this.gateway.executeTask({ ...body, task: 'crm_qa' });
  }

  @Post('actions')
  @ApiOperation({ summary: 'Execute AI action tasks (next_action, workflow_draft, call_audit_score, beat_route_plan)' })
  actions(@Body() body: AIRequest) {
    return this.gateway.executeTask({
      ...body,
      task: body.task || 'next_action',
    });
  }

  @Post('knowledge/index')
  @ApiOperation({ summary: 'Index tenant-scoped CRM knowledge chunks for RAG retrieval' })
  indexKnowledge(
    @Body() body: { tenantId: string; chunks: KnowledgeChunk[] },
  ) {
    return this.gateway.indexKnowledge(body.tenantId, body.chunks);
  }

  @Post('pillars/credit-udhaar')
  @ApiOperation({ summary: 'Pillar 1: Credit Risk Scoring & Udhaar Recovery Reminder' })
  creditUdhaar(
    @Body()
    body: Omit<AIRequest, 'task'> & {
      mode?: 'score' | 'reminder';
    },
  ) {
    const task =
      body.mode === 'reminder' ? 'udhaar_reminder_draft' : 'credit_risk_score';
    return this.gateway.executeTask({ ...body, task });
  }

  @Post('pillars/voice-crm')
  @ApiOperation({ summary: 'Pillar 2: Hinglish Voice-to-CRM Extraction & Sales Call QA Audit' })
  voiceCrm(
    @Body()
    body: Omit<AIRequest, 'task'> & {
      mode?: 'extract' | 'audit' | 'whatsapp_call';
    },
  ) {
    const task =
      body.mode === 'audit'
        ? 'call_audit_score'
        : body.mode === 'whatsapp_call'
          ? 'whatsapp_call_postprocess'
          : 'voice_to_crm_extract';
    return this.gateway.executeTask({ ...body, task });
  }

  @Post('pillars/whatsapp-call-postprocess')
  @ApiOperation({
    summary:
      'Transcribe WhatsApp call audio (Whisper Hinglish STT) and generate 3-bullet summary + BANT extraction',
  })
  whatsappCallPostprocess(@Body() body: Omit<AIRequest, 'task'>) {
    return this.gateway.executeTask({
      ...body,
      task: 'whatsapp_call_postprocess',
    });
  }

  @Post('pillars/dealer-desk')
  @ApiOperation({ summary: 'Pillar 3: WhatsApp Dealer RFQ Parser, Voice-Note-to-Quote & Field Beat Route Planner' })
  dealerDesk(
    @Body()
    body: Omit<AIRequest, 'task'> & {
      mode?: 'rfq' | 'beat_plan' | 'voice_rfq';
    },
  ) {
    const task =
      body.mode === 'beat_plan'
        ? 'beat_route_plan'
        : body.mode === 'voice_rfq'
          ? 'voice_note_rfq_quote'
          : 'dealer_rfq_parse';
    return this.gateway.executeTask({ ...body, task });
  }

  @Get('usage/:tenantId')
  @ApiOperation({ summary: 'Fetch daily/monthly token usage & cost telemetry for a tenant' })
  usage(@Param('tenantId') tenantId: string) {
    return this.gateway.getTenantUsage(tenantId);
  }
}
