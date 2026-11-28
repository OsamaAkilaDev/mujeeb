# Mujeeb

A customer-support AI platform that answers from company knowledge and takes real, guarded actions in a company's systems, in English and Arabic (MSA, Gulf, Egyptian, Arabizi). It runs entirely on free tiers.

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
