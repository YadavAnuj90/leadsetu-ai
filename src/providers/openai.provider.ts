import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import OpenAI, { toFile } from 'openai';
import { getRuntimeProviderKey } from './ai-runtime-keys.context';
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
  private readonly envApiKey: string;
  private readonly dynamicClients = new Map<string, OpenAI>();
  private readonly defaultModel = 'gpt-4o-mini';

  constructor(private readonly configService: ConfigService) {
    this.envApiKey = this.configService.get<string>('OPENAI_API_KEY')?.trim() || '';
    this.client = this.envApiKey ? new OpenAI({ apiKey: this.envApiKey }) : null;
  }

  private getClient(): OpenAI | null {
    const runtimeKey = getRuntimeProviderKey('openaiApiKey');
    if (runtimeKey && runtimeKey !== this.envApiKey) {
      let cached = this.dynamicClients.get(runtimeKey);
      if (!cached) {
        cached = new OpenAI({ apiKey: runtimeKey });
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
      throw new Error('OPENAI_API_KEY is not configured.');
    }
    const model = options.model || this.defaultModel;
    const res = await client.chat.completions.create({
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
    const client = this.getClient();
    if (!client) {
      throw new Error('OPENAI_API_KEY is not configured.');
    }
    try {
      const model = 'text-embedding-3-small';
      const res = await client.embeddings.create({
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
    const client = this.getClient();
    if (!client) {
      throw new Error('OPENAI_API_KEY is not configured.');
    }
    const stream = await client.chat.completions.create({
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

  /**
   * Transcribe Hinglish/Hindi/English call recording audio using OpenAI Whisper (`whisper-1`).
   * Accepts either an HTTPS Cloudinary/S3 recording URL or a base64 `data:audio/...` URL.
   */
  async transcribeAudio(params: {
    audioUrl?: string;
    audioDataUrl?: string;
    promptHint?: string;
  }): Promise<{ text: string; model: string; provider: 'openai' }> {
    const client = this.getClient();
    if (!client) {
      throw new Error('OPENAI_API_KEY is not configured for Whisper STT.');
    }

    let buffer: Buffer | null = null;
    let mimeType = 'audio/webm';
    let ext = 'webm';

    const dataUrl = String(params.audioDataUrl || '').trim();
    const audioUrl = String(params.audioUrl || '').trim();

    if (dataUrl.startsWith('data:')) {
      const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/i);
      if (!match) {
        throw new Error('Invalid base64 audioDataUrl format.');
      }
      mimeType = match[1].split(';')[0].trim() || 'audio/webm';
      buffer = Buffer.from(match[2], 'base64');
    } else if (/^https?:\/\//i.test(audioUrl)) {
      const resp = await axios.get<ArrayBuffer>(audioUrl, {
        responseType: 'arraybuffer',
        timeout: 25000,
      });
      buffer = Buffer.from(resp.data);
      const headerMime = String(resp.headers['content-type'] || '')
        .split(';')[0]
        .trim();
      if (headerMime && headerMime.startsWith('audio/')) {
        mimeType = headerMime;
      } else if (audioUrl.includes('.mp3')) {
        mimeType = 'audio/mpeg';
      } else if (audioUrl.includes('.wav')) {
        mimeType = 'audio/wav';
      } else if (audioUrl.includes('.ogg')) {
        mimeType = 'audio/ogg';
      } else if (audioUrl.includes('.mp4') || audioUrl.includes('.m4a')) {
        mimeType = 'audio/mp4';
      }
    } else {
      throw new Error('Either audioUrl or audioDataUrl must be provided.');
    }

    if (!buffer || buffer.length === 0) {
      throw new Error('Audio recording payload is empty.');
    }

    if (mimeType.includes('mpeg') || mimeType.includes('mp3')) ext = 'mp3';
    else if (mimeType.includes('wav')) ext = 'wav';
    else if (mimeType.includes('ogg')) ext = 'ogg';
    else if (mimeType.includes('mp4') || mimeType.includes('m4a')) ext = 'mp4';

    const file = await toFile(buffer, `whatsapp_call.${ext}`, {
      type: mimeType,
    });

    const transcription = await client.audio.transcriptions.create({
      model: 'whisper-1',
      file,
      prompt:
        params.promptHint ||
        'Indian B2B sales call in Hinglish, Hindi, and English. Terms: GST, HSN, MOQ, quotation, proforma invoice, dispatch, advance payment, WhatsApp.',
    });

    return {
      text: String(transcription?.text || '').trim(),
      model: 'whisper-1',
      provider: 'openai',
    };
  }
}
