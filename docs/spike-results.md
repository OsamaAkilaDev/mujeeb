# Phase 0 spike: does an agent turn fit Workers Free?

**Date:** 2026-11-28 · **Where:** deployed `engine` Worker on Workers Free, prod Neon (eu-central-1), Groq `openai/gpt-oss-120b`
**Turn:** 2 DB reads → bge-m3 embedding (Workers AI) → hybrid search → agent with 1 telco tool (up to 3 steps) → 1 DB write
**Measured:** `cpuTime` per request from `wrangler tail`, 8 mixed EN/AR turns per variant (the first run had 20 turns, Prisma + LLM)

| Variant                   | CPU p50 | CPU p95 | min–max | Subrequests (fetch)     |
| ------------------------- | ------- | ------- | ------- | ----------------------- |
| Prisma + LLM (20 turns)   | 166 ms  | 309 ms  | 28–309  | 3–9                     |
| Prisma + LLM              | 180 ms  | 402 ms  | 32–402  | 3–6                     |
| Prisma, no LLM            | 147 ms  | 272 ms  | 25–272  | 0 (Neon over WebSocket) |
| Raw SQL (Neon HTTP) + LLM | 39 ms   | 52 ms   | 10–52   | 7–10                    |
| Raw SQL, no LLM           | 10 ms   | 23 ms   | 3–23    | 4                       |

**Exit criteria (spec §23): < 10 ms CPU p95 and < 40 subrequests.** Subrequests pass easily (at most 10, plus 1 Workers AI call). **CPU fails in every variant.**

## Where the CPU goes

- **Prisma: about 140 ms per turn.** That's its Wasm query compiler (`runtime = "workerd"`): Prisma, no LLM, at 147 ms vs raw SQL, no LLM, at 10 ms.
- **AI SDK turn: about 30 ms** (2–3 steps, schema validation, JSON parsing): raw + LLM at 39 ms vs raw, no LLM, at 10 ms.
- **Base (Hono, embedding, 4 SQL calls, vector serialization): about 10 ms.**

## Enforcement

All 52 over-limit requests returned `ok`. Cloudflare's limits page says isolates have "built-in flexibility" for Workers that "infrequently" run over, but a Worker hitting the limit "consistently" is terminated (Error 1102). Every turn here is over, so relying on that leniency is not safe.

## Enforcement test (2026-11-29)

1,000 Prisma turns with the LLM skipped, 6–10 concurrent, over about 10 minutes: **1,000/1,000 `ok`, zero 1102s, zero exceptions.** 924 were over 10 ms (p50 15 ms, p95 35 ms, max 236 ms, 21 s of CPU in total).

- **Enforcement was not seen.** At this volume, Cloudflare did not terminate a Worker that was over the limit on 92% of requests. The docs still allow it to start, so this is tolerated, not guaranteed.
- **Warm isolates are much cheaper.** Under steady load, Prisma's p50 fell from 147 ms to 15 ms. The earlier numbers were mostly cold starts, where Prisma's Wasm loads every time (about 140–230 ms). Real demo traffic is sparse, so most turns would be cold.

## Other findings

- The workerd Prisma client bundle is 1.5 MB gzipped (the Wasm). Bundle size and startup were fine.
- Some turns hit the 3-step cap with no final text, a prompt/loop issue for Phase 1.
- English and Arabic replies were correct, including feminine address for Fatima.

## Decision

**Stay on Workers Free with the current stack (Prisma + AI SDK).** It worked across 1,052 over-limit requests with no termination. The risk is accepted and watched:

- Watch Workers observability for Error 1102 / `exceededCpu` outcomes.
- If they appear, fall back in this order: raw SQL on the turn hot path (about 140 ms saved cold), then a thin Groq loop instead of the AI SDK, then the Vercel hybrid.

The spike code (`apps/engine/src/spike.ts`) was removed after this decision; it is in git history at `98565eb`.

## Live after the 1b deploy (2026-12-02)

A 15-minute log recording of my own test chats on `engine.linkers-osama.workers.dev`: 124 events, 106 `ok`, 18 `canceled`, no `exceededCpu`, no 1102, no exceptions. Twelve of the `canceled` events were inspected: all were test sockets whose client had exited.

- **CPU per chat message** (14 messages): 51–287 ms, median 185 ms. All are over the 10 ms limit, as accepted above.
- **Bill lookup:** engine → mock-telco works, so error 1042 does not apply.
- **Cron:** the first hourly run after the deploy was missed. Cloudflare says schedule changes can take up to 15 minutes to propagate.
