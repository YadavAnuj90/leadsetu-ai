import { Injectable } from '@nestjs/common';
import { GeminiProvider } from '../providers/gemini.provider';
import { OpenAiProvider } from '../providers/openai.provider';

const FALLBACK_DIM = 64;

@Injectable()
export class EmbeddingService {
  constructor(
    private readonly gemini: GeminiProvider,
    private readonly openai: OpenAiProvider,
  ) {}

  async embed(text: string): Promise<{ vector: number[]; model: string }> {
    const clean = (text || '').trim();
    if (!clean) {
      return { vector: new Array(FALLBACK_DIM).fill(0), model: 'local-hash-64' };
    }

    if (this.gemini.isConfigured()) {
      try {
        const res = await this.gemini.embed(clean);
        if (res.vector.length > 0) {
          return { vector: res.vector, model: res.model };
        }
      } catch {
        // Fallback below
      }
    }

    if (this.openai.isConfigured()) {
      try {
        const res = await this.openai.embed(clean);
        if (res.vector.length > 0) {
          return { vector: res.vector, model: res.model };
        }
      } catch {
        // Fallback below
      }
    }

    return {
      vector: this.computeDeterministicVector(clean),
      model: 'local-hash-64',
    };
  }

  cosineSimilarity(a: number[], b: number[]): number {
    if (!a.length || a.length !== b.length) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    if (!normA || !normB) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  private computeDeterministicVector(text: string): number[] {
    const vec = new Array<number>(FALLBACK_DIM).fill(0);
    const normalized = text
      .toLowerCase()
      .replace(/[^a-z0-9\s₹]/g, ' ')
      .trim();
    const tokens = normalized.split(/\s+/).filter(Boolean);

    for (const token of tokens) {
      let hash = 2166136261;
      for (let i = 0; i < token.length; i++) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const idx = Math.abs(hash) % FALLBACK_DIM;
      vec[idx] += 1;

      if (token.length >= 3) {
        for (let j = 0; j <= token.length - 3; j++) {
          const tri = token.slice(j, j + 3);
          let triHash = 2166136261;
          for (let k = 0; k < tri.length; k++) {
            triHash ^= tri.charCodeAt(k);
            triHash = Math.imul(triHash, 16777619);
          }
          vec[Math.abs(triHash) % FALLBACK_DIM] += 0.35;
        }
      }
    }

    const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
    return norm > 0 ? vec.map((v) => v / norm) : vec;
  }
}
