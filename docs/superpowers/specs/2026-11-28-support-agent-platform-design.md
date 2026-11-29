# Support Agent Platform — Design

Date: 2026-11-28 · Status: approved direction, design for review
Working name: **Mujeeb** (مجيب, "the one who answers"). Rename freely.

## 1. Intent

A configurable customer-support AI platform that answers questions from company knowledge and **takes real, guarded actions** in a company's systems, in English and Arabic (MSA, Gulf, Egyptian, Arabizi, mixed).

It is a portfolio project to demonstrate Forward Deployed / AI Engineer skills: real integrations, safe agentic actions, evals, production quality. Audience: UAE / Arab employers and English-speaking roles.

Product shape: **engine + dashboard**. A company signs into the dashboard and configures its agent (persona, rules, knowledge), its customers, its **actions** (HTTP integrations), and later its channels. A fictional UAE telco is the first demo tenant.

## 2. Goals, non-goals, anti-goals

**Goals**

- Engine: multilingual agent loop with RAG + citations, configurable actions behind a safety gate, human handoff.
- Dashboard: everything a tenant needs to configure, test (sandbox), publish, and measure its agent, plus a human agent inbox.
- Evals as a first-class feature: test set, AI grading, regression on every publish, replay.
- Runs entirely on free tiers, no credit card.

**Non-goals (this project)**

- Tenant self-signup, billing, plans.
- Visual workflow builder (playbooks are structured instructions, see §9).
- Custom dialect-detection model (the LLM detects; evals prove it).
- Voice, email, image input, proactive notifications until Phase 6+.

**Anti-goals (would be a failure even if it "works")**

- An agent that executes a write action without the configured checks (OTP, permission, threshold).
- Arabic that reads as translated English or ignores the customer's dialect.
- A live demo that dies daily because visitors drained the free LLM quota.
- Generic, templated UI.

## 3. Constraints (verified on official docs, 2026-11-28)

| Service                  | Free allowance we rely on                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare Workers       | 100K req/day; **10 ms CPU per request** (network waits don't count); **50 subrequests per invocation**; 128 MB memory         |
| Durable Objects (SQLite) | 100K req/day, 5 GB, idle WebSockets hibernate (not billed)                                                                    |
| Queues                   | 10K operations/day (~3.3K messages), 24 h retention                                                                           |
| Cron Triggers            | 5 per account                                                                                                                 |
| Workers AI               | 10K neurons/day; bge-m3 = 1075 neurons per M tokens (~9.3M tokens/day)                                                        |
| Turnstile                | Free, unlimited challenges                                                                                                    |
| Static assets            | Free, unlimited                                                                                                               |
| Neon Postgres            | 1 GB/project, 100 CU-hours/month, scale-to-zero, never paused, pgvector included, Postgres 18                                 |
| Backblaze B2             | 10 GB free, S3-compatible (SigV4), free egress via Cloudflare; public buckets need payment history → **bucket stays private** |
| Groq                     | gpt-oss-120b / gpt-oss-20b / qwen3.8-27b: each 30 RPM, 1K RPD, **8K TPM**, 200K TPD. llama-prompt-guard-2: 14.4K RPD          |
| Gemini                   | Free tier available in UAE; limits only visible in AI Studio; free-tier data may be used for training                         |
| OpenRouter               | `:free` models, 50 req/day (no credits purchased)                                                                             |
| Telegram Bot API         | Free, webhooks                                                                                                                |

Free limits are hard caps (calls fail until 00:00 UTC). The engine must treat this as a normal condition.

## 4. Approaches considered

1. **Cloudflare-native (picked).** Hono Worker + Durable Objects + Queues, Neon Postgres, B2. No cold starts, realtime via DO WebSockets, one deploy target, all free. Trade-off: 10 ms CPU and 50-subrequest caps shape the design.
2. **Node server on Render free + Postgres + Redis/BullMQ.** Familiar, no CPU cap. Rejected: free instances sleep (cold starts of tens of seconds kill a live demo), and Redis/BullMQ adds a service for what Queues does.
3. **Next.js on Vercel Hobby + Supabase.** Rejected: Supabase pauses after a week idle; SSR is unneeded for an admin app; two platforms instead of one.

## 5. Stack

- **Engine API:** Hono on Cloudflare Workers, TypeScript.
- **Realtime / conversation state:** one Durable Object per conversation (WebSocket fan-out to widget + inbox, serialized turns).
- **Jobs:** Cloudflare Queues + Cron.
- **DB:** Neon Postgres 18 + pgvector + Postgres full-text search. **Prisma 7** with `@prisma/adapter-neon`; vector and FTS queries via raw SQL (`Unsupported("vector")`).
- **Files:** Backblaze B2 (private bucket), accessed from the Worker with SigV4 signing.
- **Frontend:** Vite + React + **TanStack Router + TanStack Query**, Tailwind, served as Workers static assets. Widget is a separate small bundle mounted in Shadow DOM.
- **LLM:** AI SDK (`ai`), providers `@ai-sdk/groq`, `@ai-sdk/google`, `@openrouter/ai-sdk-provider`, Workers AI via `createAI` from `agents`, Ollama via `@ai-sdk/openai-compatible` (local/evals).
- **Embeddings:** `@cf/baai/bge-m3` (1024 dims).
- **Injection classifier:** Groq `llama-prompt-guard-2-86m`.
- **Bot protection:** Turnstile.
- **Validation / shared types:** Zod.
- **Monorepo:** pnpm workspaces.

## 6. Architecture

```
 Customer channels            Dashboard SPA (admin + inbox)
 [web widget] [telegram]            │ HTTPS (TanStack Query)
        │  WS / webhook             │
        ▼                           ▼
 ┌──────────────── Engine Worker (Hono) ─────────────────┐
 │ channel adapters → Conversation DO (per thread)        │
 │   turn pipeline: guard → context → route → agent loop  │
 │   policy gate → action executor → audit                │
 │ admin API · auth · config versions · eval API          │
 └───┬──────────┬────────────┬────────────┬───────────────┘
     │          │            │            │
  Neon PG    Workers AI    LLM router    Queues ──► consumers:
  (+pgvector) (bge-m3)    Groq→Gemini→   ingest, intelligence,
                          OpenRouter     eval runs, gap analysis
     │                       (BYOK per tenant)
  Backblaze B2 (source files)
                    │ HTTP (configured actions)
                    ▼
        Mock Telco API Worker (own D1 DB, OpenAPI spec)
```

The mock telco is a **separate Worker with its own D1 database and an OpenAPI spec**, so the engine integrates with it exactly as it would with a real company: over HTTP, through configured actions, with an API key.

## 7. Domain model (core tables)

- `tenant` — brand, locale defaults, provider keys (encrypted, BYOK).
- `user` — dashboard user, role `admin | agent`, tenant-scoped.
- `customer` — tenant's end customer; `customer_identity` (channel, external id: phone, telegram id, web email) — one customer, many identities → **one thread across channels**.
- `conversation` — status `bot | waiting_human | human | closed`, language/dialect, intent, sentiment, urgency, tags, summary, CSAT.
- `message` — role, content, channel, citations, trace id.
- `config_version` — tenant agent config JSON (§9), `draft | published | archived`, author, eval run id.
- `action` — tool definition (§10). `action_call` — every invocation (input, output, status, approval) = **audit log**.
- `approval` — pending human approvals for over-threshold writes.
- `source`, `chunk` — knowledge (§8). `knowledge_gap` — unanswered questions.
- `trace`, `span` — LLM / tool / retrieval spans with tokens, latency, provider, model, estimated cost.
- `eval_case`, `eval_run`, `eval_result` — §13.

Every table carries `tenant_id`; every query is tenant-scoped in one data-access helper.

## 8. Knowledge / RAG

- **Sources:** PDF upload, URL, FAQ entries (Q/A pairs written in dashboard).
- **PDF text extraction happens in the browser** (pdf.js in the dashboard), because PDF parsing won't fit 10 ms CPU. The original file is stored in B2 for reference; extracted text is sent to the engine. URL sources are fetched and stripped with `HTMLRewriter` (native, low CPU).
- **Chunking:** heading-aware, ~400–600 tokens, small overlap; done in a Queue consumer, one source per message.
- **Arabic normalization** before indexing and at query time: unify alef forms, taa marbuta/haa, alif maqsura/yaa, strip tatweel and diacritics.
- **Index:** `chunk.embedding vector(1024)` (HNSW) + `tsvector` columns (english config and arabic config; if Postgres has no built-in `arabic` configuration, create it from the `arabic_stem` Snowball dictionary in a migration).
- **Retrieval:** hybrid — top-k vector + top-k FTS merged with Reciprocal Rank Fusion. No dedicated reranker in MVP; add one only if evals show a gain.
- **Citations:** answers reference chunk ids; UI shows source title + link/snippet.
- **Re-index on change:** `source.content_hash`; changed hash → delete chunks, re-chunk, re-embed.
- **Knowledge gaps:** logged when best retrieval score is below threshold or the agent declares it can't answer. A daily cron groups them (LLM) into topics shown on the dashboard.

## 9. Agent configuration (per tenant, versioned)

One JSON document per `config_version`, edited via forms (not a DSL):

- **Persona:** name, tone, formality, emoji policy, AI-disclosure text (EN/AR).
- **Languages:** enabled languages/dialects; default; "mirror customer dialect" on.
- **Topics:** allowed list, blocked list with canned replies.
- **Business hours:** timezone (default Asia/Dubai), schedule, out-of-hours behavior (bot-only / collect callback).
- **Escalation rules:** triggers (customer asks, low confidence, frustration score, sensitive topic list, N failed attempts) → handoff.
- **Playbooks:** named flows (e.g. "Report outage") = trigger intent + ordered required steps + allowed actions + completion criteria, injected into the prompt when the intent matches.
- **Action settings:** which actions are enabled, limits (e.g. max credit AED 50 auto, above → approval).
- **Model settings:** routing preferences, BYOK keys.

Draft edits are live in the **sandbox chat** only. **Publish** creates a new published version and triggers an eval run; **rollback** re-publishes an older version.

## 10. Actions (tool calling)

An action is data, not code:

```
name, description (EN), method, url template, headers/auth (secret ref),
input schema (JSON Schema), output mapping (fields shown to the LLM),
kind: read | write, requires_otp: bool, approval_threshold (field + value),
idempotent: bool, enabled
```

- **OpenAPI import:** paste/upload a spec → select operations → actions generated, then edited.
- **Built-in actions:** `search_knowledge`, `create_ticket`, `update_ticket`, `handoff_to_human`, `verify_customer` (OTP).
- **Policy gate** (single code path every call goes through):
  1. action enabled for tenant and allowed by active playbook?
  2. input validates against schema?
  3. `write` or `requires_otp` → customer verified in this conversation?
  4. above threshold → create `approval`, tell customer it's pending, stop.
  5. execute with timeout + idempotency key for writes.
  6. write `action_call` (inputs/outputs PII-masked).
- **Results** returned to the LLM are the mapped fields only, wrapped as untrusted data.
- **MCP:** later, expose a tenant's actions as an MCP server endpoint (Phase 5).

## 11. Turn pipeline

Runs inside the conversation's Durable Object; each turn ≤ 50 subrequests, so the agent loop is capped at **6 steps** and DB reads are batched.

1. **Inbound** via channel adapter → normalize to `{customer identity, text, attachments}`.
2. **Guard:** Turnstile token (web, first message), per-IP and per-tenant rate limits (counters in the DO), prompt-guard classifier on the message; flagged → safe reply + log.
3. **Context:** load published config, customer, last N messages, verification state.
4. **Route:** small model classifies intent / language / dialect / needs-tools in one structured call; picks the model tier.
5. **Agent loop** (AI SDK, streaming): system prompt (persona, rules, playbook, disclosure, language instruction) + retrieval results + action tools.
6. **Policy gate** on every tool call (§10).
7. **Respond:** stream tokens to the widget; store message with citations.
8. **After turn (Queue):** trace persistence, sentiment/urgency update, escalation check, gap logging.

## 12. LLM router

- Tiers: `small` (classification, summaries: gpt-oss-20b), `main` (agent: gpt-oss-120b), with qwen3.8-27b as a same-tier alternate.
- **Fallback chain** per tier: tenant BYOK key (if set) → Groq models in rotation → Gemini → OpenRouter `:free`. Moves on 429/5xx/timeout; remembers a provider's "cooling" state until its reset time (kept in a DO).
- Token budgeting: prompts kept small (retrieval k tuned, history summarized past N turns) because 8K TPM per model is the binding limit. Stable system-prompt prefix to benefit from provider caching.
- Every call emits a `span` (provider, model, tokens, latency, estimated list-price cost).

## 13. Evals

- **Cases:** YAML files in the repo, synced to `eval_case`: conversation script (customer turns), language/dialect tag, expected facts, expected action calls (or forbidden ones), expected handoff, rubric notes. Mix: EN, MSA, Gulf, Egyptian, Arabizi, code-switched; plus adversarial (injection, social engineering for actions without OTP).
- **Runner:** replays each case against a given config version + model, with the mock telco reset to seed state.
- **Grading:** deterministic checks first (action called/not called, OTP enforced, handoff happened, citations present); LLM judge for accuracy, faithfulness to retrieved sources, tone/dialect match, resolution. Judge prompt and scores stored per result.
- **Where it runs:** locally against Ollama for full runs (unlimited); a small smoke subset on Groq in GitHub Actions when prompts/config change; full run triggered on publish from the dashboard (queued, rate-limit aware).
- **Outputs:** run comparison in dashboard (pass rate per dimension, per language, regressions vs previous published version), conversation replay, and a Markdown report for the README.

## 14. Human handoff & inbox

- Triggers from §9 escalation rules or `handoff_to_human`. Bot posts a handoff summary (issue, steps taken, customer verified?, sentiment) and tells the customer.
- Inbox: queue of `waiting_human` conversations, live thread (via the same DO WebSocket), customer panel (identities, account snapshot via read actions), **suggested replies** (LLM drafts in the customer's dialect), approve/reject pending approvals, "hand back to bot".

## 15. Conversation intelligence (Phase 4)

Per message: sentiment, urgency. Per conversation: intent, auto-tags, end-of-chat summary, resolution status, CSAT prompt at close. Computed by the `small` tier in Queue consumers.

## 16. Dashboard surfaces

- **Overview analytics:** containment, resolution, CSAT, handoff reasons, top intents, knowledge gaps, latency p50/p95, tokens & estimated cost per conversation.
- **Conversations:** list/filter, transcript with trace view (spans timeline), replay.
- **Inbox** (§14).
- **Knowledge:** sources, status, re-index, gaps.
- **Actions:** list, editor, OpenAPI import, test-call console.
- **Agent:** config editor (§9), versions, diff, publish, rollback, sandbox chat.
- **Evals:** cases, runs, comparisons.
- **Customers:** list, identities, conversation history.
- **Settings:** users, provider keys, channels (Phase 6).

All UI fully bilingual (EN/AR) with RTL via logical CSS properties, light/dark mode. UI built and reviewed with the `better-*` skills.

## 17. Safeguards summary

OTP before account actions (demo: OTP delivered to an on-screen "demo phone" panel, no SMS) · per-action read/write permissions · approval thresholds · prompt-guard classifier + tool outputs treated as data + system prompt rules · PII masking (phones, emails, Emirates ID pattern, card numbers) in logs, traces, and audit · audit log of every action call · AI disclosure at conversation start · Turnstile + rate limits + per-tenant daily LLM budget.

## 18. Channels

Adapter shape: `parseInbound(req) → InboundMessage`, `send(OutboundMessage)`. MVP: web widget. Phase 6: Telegram, then WhatsApp Cloud API (test number, video demo only), SMS, voice.

## 19. Demo tenant

Fictional UAE telco (name TBD; must not match a real operator). Mock API covers: customers, accounts/plans, bills, orders (SIM, device, fiber), outages by area, appointments (fiber install, technician), tickets, credits. Seeded with ~20 customers incl. personas used in the live demo ("Fatima, postpaid", "Ahmed, fiber outage", ...). A second small demo tenant proves multi-tenancy.

## 20. Local setup

No Docker (owner decision: too heavy on Windows/WSL). Local dev uses a separate free Neon project, `mujeeb-dev` (Postgres 18), whose `DATABASE_URL` goes in `.env`. `pnpm bootstrap` → migrate, seed (tenant, customers, knowledge, eval cases), then `pnpm dev` runs engine, mock telco, and dashboard via wrangler/vite. Ollama optional for local evals. `.env.example` documents every key; all are free to obtain.

## 21. Phases

0. **Foundations:** monorepo, schema, mock telco + seed, one-command setup, deploy skeleton. **Spike:** measure CPU per agent turn on Workers Free.
1. **Engine (MVP):** router + fallback, turn pipeline, RAG + citations, actions + policy gate + OTP + audit, sandbox-able config, web widget (RTL, streaming), demo guards.
2. **Evals (MVP):** cases, runner, grading, local + CI, report.
3. **Dashboard (MVP):** agent config + versions + sandbox, knowledge, actions + OpenAPI import, customers, inbox + handoff, conversations + trace view.
4. **Intelligence + analytics.**
5. **MCP endpoint** for tenant actions.
6. **Channels:** Telegram → WhatsApp → SMS → voice.
7. **Portfolio:** README + architecture diagram, eval report, case study, 2-min video script (started in Phase 1, finished here).

## 22. Risks and open checks

| Risk / unknown                               | Check                                      | Fallback                                                       |
| -------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------- |
| Agent turn exceeds 10 ms CPU on Workers Free | Phase 0 spike                              | Trim parsing work; move heavy steps to Queue consumers         |
| 50 subrequests per invocation                | Count per turn in traces                   | Batch DB reads; cap steps; Hyperdrive (free, 100K queries/day) |
| Groq 8K TPM                                  | Load test with eval runner                 | Rotation across 3 models + Gemini/OpenRouter; smaller prompts  |
| bge-m3 Arabic retrieval quality              | Arabic eval cases on day one               | Try another multilingual embedding model on Workers AI         |
| Built-in `arabic` FTS config                 | `SELECT cfgname FROM pg_ts_config` on Neon | Create from `arabic_stem`                                      |
| Gemini free limits                           | Read in AI Studio at key creation          | Lower its share in the chain                                   |
| Cloudflare free signup without card          | Sign up (first setup step)                 | —                                                              |

## 23. Decisions from design review (author's calls unless marked)

- **Free-only is a hard rule.** Workers Paid is not an option. Phase 0 spike exit criteria: a typical turn (guard + route + 2 agent steps + 1 action) runs under 10 ms CPU and under 40 subrequests on deployed Workers Free. If it fails: (1) replace Prisma on the turn hot path with raw SQL via the Neon serverless driver, keeping Prisma for dashboard CRUD and migrations; (2) split post-turn work into Queue consumers; (3) cut per-turn writes to one batched insert. **Spike outcome (2026-11-29):** CPU is over 10 ms (about 15 ms warm, 140–230 ms cold), but 1,052 over-limit requests were never terminated. The owner chose to keep the stack as is and watch for 1102s, using the fallbacks above if they appear (see `docs/spike-results.md`).
- **Live demo capacity (estimate):** Groq is about 600K tokens/day across 3 chat models, and a turn is about 7K tokens, so roughly 80–100 turns/day plus whatever Gemini adds. About 3 turns/min at peak (8K TPM per model). Target prompt size per call is about 3K tokens.
- **Conversation DO = plain Durable Object** with the WebSocket Hibernation API, not the Agents SDK `Agent` class. Fewer moving parts; hibernation is verified free.
- **Source of truth = Postgres.** The DO holds only ephemeral state: sockets, the in-flight turn lock, rate counters, provider cooling, and pending OTP codes. Write order: persist the message to Postgres, then broadcast. If the Postgres write fails, the turn fails visibly ("try again") and nothing is broadcast.
- **Local DB (owner decision):** a separate Neon Free project, `mujeeb-dev`, for development and tests. Each Neon project has its own 100 CU-hours, so dev work doesn't consume the demo's quota. `@prisma/adapter-neon` is used everywhere, giving one code path. Tests create random-id tenants and delete them afterwards. Migrations run with `prisma migrate deploy` in the deploy workflow. Custom SQL (arabic FTS config, HNSW index) lives in migration files. Mock telco D1 runs locally through wrangler's local state, seeded by the setup script.
- **Eval sizing:** start with about 60 cases. Full runs (all cases plus LLM judge) run locally on Ollama. Publish triggers and CI run a 15-case smoke subset on Groq. A regression is a drop in any graded dimension versus the last published version's run.
- **OTP:** verification is per conversation, the code expires after 5 min, 3 attempts, then a 15 min lock. Verified state is stored on the conversation in Postgres. The demo phone panel sits next to the widget on the demo page and receives the code over the same conversation WebSocket.
- **Approvals:** the threshold is checked against the validated LLM-supplied input. On approve, the engine re-runs the policy gate (except the threshold), executes, writes the audit entry, and posts a proactive message in the conversation. On reject, the bot tells the customer and offers handoff.
- **Tenants and admins** are created by seed / CLI only.
- **Model IDs** live in config. The router skips a model that returns "not found" and logs it.
- **PDF text extracted in the browser is trusted** as tenant-admin input, the same as typed FAQ content.
- **Public demo access (owner decision):** a "View demo dashboard" button logs into a shared, **read-only** demo admin. Visitors can browse everything and use the sandbox chat, but cannot publish, edit, or see secrets. A nightly cron resets the demo tenant to seed state.
- **Quota exhaustion (owner decision):** past the daily demo budget, the widget shows "demo is busy" with two options: paste your own free Groq key (kept in session memory only, never stored) or watch a recorded conversation replay.

## Skills to use during the build (owner request)

- `security-review` on every security-relevant change (policy gate, auth, OTP, BYOK, PII masking).
- UI: `taste-skill:design-taste-frontend`, the `mobbin` plugin for reference patterns, `fontpool` MCP for font selection, the `better-*` skills, then `better-interface` before calling a UI done.
- `ponytail` for all code: simplest working solution, no speculative abstractions.
- Icons: **Phosphor icons only**, across every surface.

## 24. Left to the builder

Exact chunk sizes and k values (tune with evals) · dashboard auth implementation (session cookies; keep hashing within CPU budget) · secret encryption scheme for BYOK keys · component library choice within the UI goals · exact eval YAML schema · Prisma model naming · test approach (one meaningful check per non-trivial piece).
