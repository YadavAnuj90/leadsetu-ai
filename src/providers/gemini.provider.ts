import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { getRuntimeProviderKey } from './ai-runtime-keys.context';
import {
  EmbeddingResult,
  GenerateOptions,
  GenerateResult,
  estimateTokenCount,
} from './provider.types';

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_GEMINI_EMBED_MODEL = 'gemini-embedding-001';
const GEMINI_MODEL_FALLBACKS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-flash-lite-latest',
  'gemini-3-flash-preview',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
];
const RETIRED_GEMINI_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-2.0-flash',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
]);

@Injectable()
export class GeminiProvider {
  private readonly logger = new Logger(GeminiProvider.name);
  private readonly client: GoogleGenerativeAI | null;
  private readonly envApiKey: string;
  private readonly dynamicClients = new Map<string, GoogleGenerativeAI>();
  private readonly defaultModel: string;
  private readonly embeddingModel: string;

  constructor(private readonly configService: ConfigService) {
    this.envApiKey = this.configService.get<string>('GEMINI_API_KEY')?.trim() || '';
    this.client = this.envApiKey ? new GoogleGenerativeAI(this.envApiKey) : null;
    const configuredModel = this.configService
      .get<string>('DEFAULT_SUMMARY_MODEL')
      ?.trim();
    this.defaultModel = this.normalizeModel(configuredModel);
    const configuredEmbed = this.configService
      .get<string>('DEFAULT_EMBEDDING_MODEL')
      ?.trim();
    this.embeddingModel =
      !configuredEmbed || configuredEmbed === 'text-embedding-004'
        ? DEFAULT_GEMINI_EMBED_MODEL
        : configuredEmbed;
  }

  private normalizeModel(model?: string): string {
    if (!model || RETIRED_GEMINI_MODELS.has(model)) {
      return DEFAULT_GEMINI_MODEL;
    }
    return model;
  }

  private getCandidateModels(requested?: string): string[] {
    const primary = this.normalizeModel(requested?.trim() || this.defaultModel);
    return Array.from(new Set([primary, ...GEMINI_MODEL_FALLBACKS]));
  }

  private getClient(): GoogleGenerativeAI | null {
    const runtimeKey = getRuntimeProviderKey('geminiApiKey');
    if (runtimeKey && runtimeKey !== this.envApiKey) {
      let cached = this.dynamicClients.get(runtimeKey);
      if (!cached) {
        cached = new GoogleGenerativeAI(runtimeKey);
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
      throw new Error('GEMINI_API_KEY is not configured.');
    }
    const candidates = this.getCandidateModels(options.model);
    let lastError: unknown;

    for (const modelName of candidates) {
      try {
        const supportsThinkingBudget =
          !modelName.includes('-lite') && !modelName.startsWith('gemma');
        const model = client.getGenerativeModel({
          model: modelName,
          systemInstruction: options.systemPrompt,
          generationConfig: {
            maxOutputTokens: options.maxTokens ?? 700,
            temperature: options.temperature ?? 0.25,
            ...(supportsThinkingBudget
              ? { thinkingConfig: { thinkingBudget: 0 } }
              : {}),
            ...(options.jsonMode
              ? { responseMimeType: 'application/json' }
              : {}),
          } as any,
        });

        const response = await model.generateContent(options.userPrompt);
        const text = response.response.text() || '';
        const usage = response.response.usageMetadata;
        const promptTokens =
          usage?.promptTokenCount ??
          estimateTokenCount(options.systemPrompt + options.userPrompt);
        const completionTokens =
          usage?.candidatesTokenCount ?? estimateTokenCount(text);

        return {
          text,
          model: modelName,
          provider: 'gemini',
          promptTokens,
          completionTokens,
          totalTokens:
            usage?.totalTokenCount ?? promptTokens + completionTokens,
        };
      } catch (err) {
        lastError = err;
        this.logger.warn(
          `Gemini generate failed for ${modelName}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Gemini generate failed for all candidate models.');
  }

  async embed(text: string): Promise<EmbeddingResult> {
    const client = this.getClient();
    if (!client) {
      throw new Error('GEMINI_API_KEY is not configured.');
    }
    try {
      const model = client.getGenerativeModel({
        model: this.embeddingModel,
      });
      const res = await model.embedContent(text);
      return {
        vector: res.embedding.values || [],
        model: this.embeddingModel,
        provider: 'gemini',
      };
    } catch (err) {
      this.logger.warn(
        `Gemini embed failed: ${err instanceof Error ? err.message : err}`,
      );
      throw err;
    }
  }

  async *streamGenerate(options: GenerateOptions): AsyncGenerator<string> {
    const client = this.getClient();
    if (!client) {
      throw new Error('GEMINI_API_KEY is not configured.');
    }
    const candidates = this.getCandidateModels(options.model);
    let lastError: unknown;

    for (const modelName of candidates) {
      try {
        const model = client.getGenerativeModel({
          model: modelName,
          systemInstruction: options.systemPrompt,
        });
        const streamResult = await model.generateContentStream(
          options.userPrompt,
        );
        for await (const chunk of streamResult.stream) {
          const piece = chunk.text();
          if (piece) yield piece;
        }
        return;
      } catch (err) {
        lastError = err;
        this.logger.warn(
          `Gemini stream failed for ${modelName}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error('Gemini streamGenerate failed for all candidate models.');
  }
}
