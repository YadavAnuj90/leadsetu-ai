import { Injectable } from '@nestjs/common';
import type { AISource } from '../types/contracts';
import { EmbeddingService } from './embedding.service';

export interface KnowledgeChunk {
  entityType: string;
  entityId: string;
  text: string;
  metadata?: Record<string, unknown>;
}

interface StoredChunk extends KnowledgeChunk {
  vector: number[];
}

@Injectable()
export class RetrievalService {
  private readonly storeByTenant = new Map<string, StoredChunk[]>();

  constructor(private readonly embeddings: EmbeddingService) {}

  async indexTenantChunks(
    tenantId: string,
    chunks: KnowledgeChunk[],
  ): Promise<number> {
    const existing = this.storeByTenant.get(tenantId) || [];
    const byId = new Map(
      existing.map((c) => [`${c.entityType}:${c.entityId}`, c]),
    );

    for (const chunk of chunks) {
      const emb = await this.embeddings.embed(chunk.text);
      byId.set(`${chunk.entityType}:${chunk.entityId}`, {
        ...chunk,
        vector: emb.vector,
      });
    }

    this.storeByTenant.set(tenantId, Array.from(byId.values()).slice(-500));
    return byId.size;
  }

  async retrieve(
    tenantId: string,
    query: string,
    inlineChunks: KnowledgeChunk[] = [],
    topK = 5,
  ): Promise<AISource[]> {
    const persisted = this.storeByTenant.get(tenantId) || [];
    const inlineStored: StoredChunk[] = await Promise.all(
      inlineChunks.slice(0, 40).map(async (c) => ({
        ...c,
        vector: (await this.embeddings.embed(c.text)).vector,
      })),
    );

    const pool = [...inlineStored, ...persisted];
    if (pool.length === 0) return [];

    const queryEmb = await this.embeddings.embed(query);
    const queryTerms = query
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 2);

    const scored = pool.map((item) => {
      const cos = this.embeddings.cosineSimilarity(queryEmb.vector, item.vector);
      const lower = item.text.toLowerCase();
      const lexicalHits = queryTerms.reduce(
        (acc, t) => (lower.includes(t) ? acc + 1 : acc),
        0,
      );
      const lexicalBoost = queryTerms.length
        ? (lexicalHits / queryTerms.length) * 0.45
        : 0;
      return {
        item,
        score: cos + lexicalBoost,
      };
    });

    scored.sort((a, b) => b.score - a.score);

    const seen = new Set<string>();
    const results: AISource[] = [];
    for (const entry of scored) {
      const key = `${entry.item.entityType}:${entry.item.entityId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        entityType: entry.item.entityType,
        entityId: entry.item.entityId,
        excerpt: entry.item.text.slice(0, 280),
      });
      if (results.length >= topK) break;
    }
    return results;
  }
}
