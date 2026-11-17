import { Injectable, Logger } from '@nestjs/common';
import type { AIProviderId } from '../types/contracts';
import { GeminiProvider } from './gemini.provider';
import { OpenAiProvider } from './openai.provider';
import { ClaudeProvider } from './claude.provider';
import { GenerateOptions, GenerateResult } from './provider.types';

@Injectable()
export class ProviderRouterService {
  private readonly logger = new Logger(ProviderRouterService.name);

  constructor(
    private readonly gemini: GeminiProvider,
    private readonly openai: OpenAiProvider,
    private readonly claude: ClaudeProvider,
  ) {}

  getConfiguredProviders(): AIProviderId[] {
    const active: AIProviderId[] = [];
    if (this.gemini.isConfigured()) active.push('gemini');
    if (this.openai.isConfigured()) active.push('openai');
    if (this.claude.isConfigured()) active.push('claude');
    if (active.length === 0) active.push('fallback');
    return active;
  }

  hasLiveLlm(): boolean {
    return (
      this.gemini.isConfigured() ||
      this.openai.isConfigured() ||
      this.claude.isConfigured()
    );
  }

  async generateWithFallback(
    options: GenerateOptions,
    preferred?: AIProviderId,
    localFallback?: () => string,
  ): Promise<GenerateResult> {
    const order: AIProviderId[] = [];
    if (preferred && preferred !== 'fallback') order.push(preferred);
    for (const p of ['gemini', 'openai', 'claude'] as AIProviderId[]) {
      if (!order.includes(p)) order.push(p);
    }

    for (const provider of order) {
      try {
        if (provider === 'gemini' && this.gemini.isConfigured()) {
          return await this.gemini.generate(options);
        }
        if (provider === 'openai' && this.openai.isConfigured()) {
          return await this.openai.generate(options);
        }
        if (provider === 'claude' && this.claude.isConfigured()) {
          return await this.claude.generate(options);
        }
      } catch (err) {
        this.logger.warn(
          `Provider ${provider} failed, trying next: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    const fallbackText = localFallback ? localFallback() : '';
    return {
      text: fallbackText,
      model: 'leadsetu-heuristic-v1',
      provider: 'fallback',
      promptTokens: Math.max(1, Math.ceil(options.userPrompt.length / 4)),
      completionTokens: Math.max(1, Math.ceil(fallbackText.length / 4)),
      totalTokens:
        Math.max(1, Math.ceil(options.userPrompt.length / 4)) +
        Math.max(1, Math.ceil(fallbackText.length / 4)),
    };
  }
}
