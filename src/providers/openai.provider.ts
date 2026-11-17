import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import {
  EmbeddingResult,
  GenerateOptions,
  GenerateResult,
  estimateTokenCount,
} from './provider.types';

@Injectable()
export class OpenAiProvider {
  private readonly logger = new Logger(OpenAiProvider.name);
  private readonly client: OpenAI | null;
  private readonly defaultModel = 'gpt-4o-mini';

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get<string>('OPENAI_API_KEY')?.trim();
    this.client = apiKey ? new OpenAI({ apiKey }) : null;
  }

  isConfigured(): boolean {
    return this.client !== null;
  }

  async generate(options: GenerateOptions): Promise<GenerateResult> {
    if (!this.client) {
      throw new Error('OPENAI_API_KEY is not configured.');
    }
    const model = options.model || this.defaultModel;
    const res = await this.client.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: options.systemPrompt },
        { role: 'user', content: options.userPrompt },
      ],
      max_tokens: options.maxTokens ?? 700,
      temperature: options.temperature ?? 0.25,
      ...(options.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    });

    const text = res.choices[0]?.message?.content || '';
    const promptTokens =
      res.usage?.prompt_tokens ??
      estimateTokenCount(options.systemPrompt + options.userPrompt);
    const completionTokens =
      res.usage?.completion_tokens ?? estimateTokenCount(text);

    return {
      text,
      model,
      provider: 'openai',
      promptTokens,
      completionTokens,
      totalTokens: res.usage?.total_tokens ?? promptTokens + completionTokens,
    };
  }

  async embed(text: string): Promise<EmbeddingResult> {
    if (!this.client) {
      throw new Error('OPENAI_API_KEY is not configured.');
    }
    try {
      const model = 'text-embedding-3-small';
      const res = await this.client.embeddings.create({
        model,
        input: text,
      });
      return {
        vector: res.data[0]?.embedding || [],
        model,
        provider: 'openai',
      };
    } catch (err) {
      this.logger.warn(`OpenAI embed failed: ${err instanceof Error ? err.message : err}`);
      throw err;
    }
  }

  async *streamGenerate(options: GenerateOptions): AsyncGenerator<string> {
    if (!this.client) {
      throw new Error('OPENAI_API_KEY is not configured.');
    }
    const stream = await this.client.chat.completions.create({
      model: options.model || this.defaultModel,
      stream: true,
      messages: [
        { role: 'system', content: options.systemPrompt },
        { role: 'user', content: options.userPrompt },
      ],
    });
    for await (const part of stream) {
      const delta = part.choices[0]?.delta?.content;
      if (delta) yield delta;
    }
  }
}
