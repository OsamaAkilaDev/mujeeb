# Mujeeb

A customer-support AI platform that answers from company knowledge and takes real, guarded actions in a company's systems, in English and Arabic (MSA, Gulf, Egyptian, Arabizi). It runs entirely on free tiers.

**[Try the live demo](https://engine.linkers-osama.workers.dev)**: pick a fictional customer, ask about a bill or an outage, and verify with the code that lands on the on-screen phone.

## How it works

```
Browser (page + chat widget) ── WebSocket ── engine Worker ── one Durable Object per conversation
                                                 │
                    Neon Postgres (config, history, vector + full-text search)
                    Workers AI (embeddings) · Groq → Gemini → OpenRouter (answers)
                    mock-telco Worker + D1 (the company's systems)
```

- **Grounded answers:** hybrid search over the company's documents, with source cards.
- **Guarded actions:** account actions need a one-time code, the customer is filled in by the engine and never by the model, large credits wait for approval, and every call is audited.
- **Arabic and English:** replies follow the customer's language and dialect, right to left where needed.
- **Multi-tenant:** each company has its own configuration, knowledge and actions, with tenant-scoped database keys.

## Limits of the demo

It runs on free tiers, so each visitor gets 20 messages a day and everyone shares 80. After that, visitors can use their own free Groq key or watch a recorded chat. Demo data resets every night at 2:00 AM UAE time.

## Run it locally

You need Node 22 or later, pnpm, and a free [Neon](https://neon.com) account (no card). There's no Docker; development runs against a Neon project of its own.

1. Create a Neon project named `mujeeb-dev` on Postgres 18 and copy its connection string.
2. Install, then bootstrap. The first run creates `.env`; paste the connection string as `DATABASE_URL` and run it again:

   ```sh
   pnpm install
   pnpm bootstrap
   ```

   Bootstrap migrates Postgres, seeds two demo tenants (Rimal Telecom and Wadi Mobile), writes each Worker's `.dev.vars` from `.env`, and migrates the mock telco's local D1. It's safe to re-run.
3. Start the engine (`:8787`) and the mock telco API (`:8788`):

   ```sh
   pnpm dev
   ```

   Check with `curl http://127.0.0.1:8787/health`. It lists any missing keys; add a free [Groq](https://console.groq.com) key as `GROQ_API_KEY` in `.env`, then re-run bootstrap.

| Command          | What it does                                                                 |
| ---------------- | ---------------------------------------------------------------------------- |
| `pnpm test`      | All tests. The db tests hit your Neon dev project; Worker tests run locally. |
| `pnpm typecheck` | TypeScript across packages                                                   |
| `pnpm lint`      | Biome                                                                        |

## Known limits

- **Arabic full-text stemming** (Postgres 18's built-in `arabic` config) strips prefixes (`ال`, `بال`) and pronoun suffixes (`منطقتك` → `منطق`), but not a bare plural `ـات` without the article: `انقطاعات` → `انقطاعا`, which doesn't match `انقطاع`. Vector search covers these cases, and Phase 1's Arabic normalization will add more.

The design is in [docs/superpowers/specs](docs/superpowers/specs/2026-11-28-support-agent-platform-design.md).
