# leadsetu-ai — AI Gateway Service

> **Port:** 3002
> **Role:** Handles ALL AI model calls for the Leadsetu platform. No other service calls AI providers directly.

## 🔌 How It Connects

```
leadsetu-web  →  leadsetu-api  →  leadsetu-ai
                     ↑                ↓
                     └── CRM data lookups (internal API)
```

## 📁 Folder Structure

```
src/
├── gateway/         ← HTTP endpoints (internal only)
├── providers/       ← Gemini, Claude, OpenAI adapters
├── agents/          ← CRM, Sales, Support AI agents
├── tools/           ← AI tools (lead, deal, task, conversation)
├── policies/        ← Permission, approval, budget checks
├── retrieval/       ← RAG embedding + retrieval
├── evaluation/      ← Eval datasets + runner
└── types/
    └── contracts.ts ← ⚠️ SHARED TYPES (keep in sync with other repos)
```

## 🚀 Setup

```bash
cp .env.example .env
# Fill in your API keys
npm install
npm run start:dev
```

## 🔐 Security

All endpoints require `x-internal-secret` header matching `INTERNAL_API_SECRET`.
Only `leadsetu-api` should call this service — never expose port 3002 publicly.

## ⚠️ Shared Types

The file `src/types/contracts.ts` is shared across all 3 repos.
**Keep it in sync manually** whenever you change an interface.
