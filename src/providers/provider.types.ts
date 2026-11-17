import type { AIProviderId } from '../types/contracts';

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerateOptions {
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  jsonMode?: boolean;
}

export interface GenerateResult {
  text: string;
  model: string;
  provider: AIProviderId;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface EmbeddingResult {
  vector: number[];
  model: string;
  provider: AIProviderId;
}

export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}
