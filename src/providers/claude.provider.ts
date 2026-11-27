import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { getRuntimeProviderKey } from './ai-runtime-keys.context';
import {
  GenerateOptions,
  GenerateResult,
  estimateTokenCount,
} from './provider.types';

@Injectable()
export class ClaudeProvider {
  private readonly client: Anthropic | null;
  private readonly envApiKey: string;
  private readonly dynamicClients = new Map<string, Anthropic>();
  private readonly defaultModel = 'claude-3-5-haiku-latest';

  constructor(private readonly configService: ConfigService) {
    this.envApiKey = this.configService.get<string>('CLAUDE_API_KEY')?.trim() || '';
    this.client = this.envApiKey ? new Anthropic({ apiKey: this.envApiKey }) : null;
  }

  private getClient(): Anthropic | null {
    const runtimeKey = getRuntimeProviderKey('claudeApiKey');
    if (runtimeKey && runtimeKey !== this.envApiKey) {
      let cached = this.dynamicClients.get(runtimeKey);
      if (!cached) {
        cached = new Anthropic({ apiKey: runtimeKey });
        this.dynamicClients.set(runtimeKey, cached);
      }
      return cached;
    }
    return this.client;
  }

  isConfigured(): boolean {
    return this.getClient() !== null;
  }

  async generate(options: GenerateOptions): Promise<GenerateResult> {
    const client = this.getClient();
    if (!client) {
      throw new Error('CLAUDE_API_KEY is not configured.');
    }
    const model = options.model || this.defaultModel;
    const msg = await client.messages.create({
      model,
      max_tokens: options.maxTokens ?? 700,
      temperature: options.temperature ?? 0.25,
      system: options.systemPrompt,
      messages: [{ role: 'user', content: options.userPrompt }],
    });

    const text = msg.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n');

    const promptTokens =
      msg.usage?.input_tokens ??
      estimateTokenCount(options.systemPrompt + options.userPrompt);
    const completionTokens =
      msg.usage?.output_tokens ?? estimateTokenCount(text);

    return {
      text,
      model,
      provider: 'claude',
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
    };
  }

  async *streamGenerate(options: GenerateOptions): AsyncGenerator<string> {
    const client = this.getClient();
    if (!client) {
      throw new Error('CLAUDE_API_KEY is not configured.');
    }
    const stream = client.messages.stream({
      model: options.model || this.defaultModel,
      max_tokens: options.maxTokens ?? 700,
      system: options.systemPrompt,
      messages: [{ role: 'user', content: options.userPrompt }],
    });
    for await (const event of stream) {
      if (
        event.type === 'content_block_delta' &&
        event.delta.type === 'text_delta'
      ) {
        yield event.delta.text;
      }
    }
  }
}
