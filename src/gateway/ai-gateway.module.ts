import { Module } from '@nestjs/common';
import { GeminiProvider } from '../providers/gemini.provider';
import { OpenAiProvider } from '../providers/openai.provider';
import { ClaudeProvider } from '../providers/claude.provider';
import { ProviderRouterService } from '../providers/provider-router.service';
import { BudgetPolicy } from '../policies/budget.policy';
import { PermissionPolicy } from '../policies/permission.policy';
import { ApprovalPolicy } from '../policies/approval.policy';
import { InternalAuthGuard } from '../policies/internal-auth.guard';
import { EmbeddingService } from '../retrieval/embedding.service';
import { RetrievalService } from '../retrieval/retrieval.service';
import { LeadTools } from '../tools/lead.tools';
import { DealTools } from '../tools/deal.tools';
import { TaskTools } from '../tools/task.tools';
import { ConversationTools } from '../tools/conversation.tools';
import { SalesAssistantAgent } from '../agents/sales-assistant.agent';
import { SupportAssistantAgent } from '../agents/support-assistant.agent';
import { CrmAssistantAgent } from '../agents/crm-assistant.agent';
import { CreditUdhaarService } from '../pillars/credit-udhaar.service';
import { VoiceCrmService } from '../pillars/voice-crm.service';
import { DealerDeskService } from '../pillars/dealer-desk.service';
import { AiGatewayService } from './ai-gateway.service';
import { AiGatewayController } from './ai-gateway.controller';

@Module({
  controllers: [AiGatewayController],
  providers: [
    GeminiProvider,
    OpenAiProvider,
    ClaudeProvider,
    ProviderRouterService,
    BudgetPolicy,
    PermissionPolicy,
    ApprovalPolicy,
    InternalAuthGuard,
    EmbeddingService,
    RetrievalService,
    LeadTools,
    DealTools,
    TaskTools,
    ConversationTools,
    SalesAssistantAgent,
    SupportAssistantAgent,
    CrmAssistantAgent,
    CreditUdhaarService,
    VoiceCrmService,
    DealerDeskService,
    AiGatewayService,
  ],
  exports: [AiGatewayService, CreditUdhaarService, VoiceCrmService, DealerDeskService],
})
export class AiGatewayModule {}
