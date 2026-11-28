# Phase 0 — Foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A monorepo with the core database schema, a mock telco API, an engine Worker skeleton with a live conversation Durable Object, one-command local setup, and a measured answer to "does an agent turn fit Workers Free?"

**Architecture:** pnpm monorepo. `apps/engine` (Hono Worker + Conversation DO) and `apps/mock-telco` (Hono Worker + D1) are separate deployables. `packages/db` owns the Prisma schema and the DB factory (adapter-pg locally, adapter-neon in prod). A temporary spike route measures CPU and subrequests per turn on deployed Workers Free.

**Tech Stack:** TypeScript (strict), pnpm, Hono, Cloudflare Workers / Durable Objects / D1 / Workers AI, Wrangler, Prisma 7 (`@prisma/adapter-pg`, `@prisma/adapter-neon`), Postgres 18 + pgvector, `@hono/zod-openapi`, Zod, AI SDK (`ai`, `@ai-sdk/groq`), Vitest, `@cloudflare/vitest-pool-workers`, Biome, Docker Compose.

**Spec:** `docs/superpowers/specs/2026-11-28-support-agent-platform-design.md` (sections 3, 5, 6, 7, 19, 20, 21, 22, 23)

## Global Constraints

- Free tiers only, no credit card. Never enable a paid plan to make something work.
- Workers Free limits: 10 ms CPU per request, 50 subrequests per invocation, 100K requests/day.
- Spike exit criteria (spec §23): typical turn < 10 ms CPU and < 40 subrequests on deployed Workers Free.
- Postgres is the source of truth. DO holds only ephemeral state (spec §23).
- Every engine table has `tenant_id`, and every query goes through tenant-scoped helpers.
- Embeddings are `vector(1024)` (bge-m3).
- Fictional telco working name: **Rimal Telecom** (رمال). Before the name ships, confirm that no real UAE/GCC operator uses it.
- Install the current latest of each package and commit the lockfile. Don't pin versions from memory.
- Node: current LTS (≥ 22).
- Commits: short human messages (e.g. "add mock telco api"). **No AI / Co-Authored-By attribution.**
- Code style: ponytail (simplest working code, no speculative abstractions). One meaningful test per non-trivial piece.

## Review Focus

1. **Cross-tenant reads:** looking up a customer with tenant A's id must never return tenant B's customer. Pinned in Task 2.
2. **Duplicate write requests:** a retried `POST /credits` with the same `Idempotency-Key` must not credit twice. Pinned in Task 3.
3. **Bad money input:** negative, zero, or non-numeric credit amounts must return 400, not create a credit. Pinned in Task 3.
4. **Arabic search:** an Arabic chunk must be found by full-text search using a different inflection of the same word. Pinned in Task 2.
5. **Missing secrets:** the engine must fail its health check with a clear list of missing env vars, not crash mid-request. Pinned in Task 4.

---

### Task 1: Monorepo skeleton

**Files:**

- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `biome.json`, `.gitignore`, `.env.example`, `docker-compose.yml`, `README.md` (one paragraph + "setup coming in Task 5")

**Interfaces:**

- Produces: workspace globs `apps/*`, `packages/*`. Root scripts `typecheck` (`pnpm -r typecheck`), `test` (`pnpm -r test`), `lint` (`biome check .`).
- Produces: Docker service `postgres` on `localhost:5432`, db `mujeeb`, user/pass `mujeeb`/`mujeeb`, image `pgvector/pgvector:pg18`.

- [ ] **Step 1:** `git init`, create the files above. `tsconfig.base.json`: `strict: true`, `noUncheckedIndexedAccess: true`, `moduleResolution: "bundler"`, `target: "ES2022"`. Every new account is free, and `.env.example` lists each key with a comment saying where to get it. Local defaults: `DATABASE_URL=postgresql://mujeeb:mujeeb@localhost:5432/mujeeb`, `DB_DRIVER=pg`, `TELCO_API_URL=http://localhost:8788`, `TELCO_API_KEY=dev`. Left empty: `GROQ_API_KEY`, `CLOUDFLARE_ACCOUNT_ID`.
- [ ] **Step 2:** Verify the image exists: `docker pull pgvector/pgvector:pg18`. If it doesn't exist, use `pgvector/pgvector:pg17` and note it in the README. Neon supports 14–19, so either works.
- [ ] **Step 3:** Run `docker compose up -d` then `docker compose exec postgres psql -U mujeeb -c "select version()"`. Expected: PostgreSQL 18.x (or 17.x).
- [ ] **Step 4:** Run `pnpm lint`. Expected: no errors.
- [ ] **Step 5:** Commit: `init monorepo`.

---

### Task 2: Database package (schema, search indexes, tenant-scoped access)

**Files:**

- Create: `packages/db/package.json`, `packages/db/prisma/schema.prisma`, `packages/db/prisma.config.ts`, `packages/db/prisma/migrations/<ts>_init/migration.sql` (generated, then extended by hand), `packages/db/src/index.ts`, `packages/db/src/client.ts`, `packages/db/src/scoped.ts`
- Test: `packages/db/test/db.test.ts`

**Interfaces:**

- Produces: `createDb(env: { DATABASE_URL: string; DB_DRIVER: "pg" | "neon" }): PrismaClient` in `client.ts`. It uses `PrismaPg` for `"pg"` and `PrismaNeon` for `"neon"`, with no other branching.
- Produces: `scoped(db: PrismaClient, tenantId: string)` in `scoped.ts`. It returns `{ findCustomerByIdentity(channel: string, externalId: string): Promise<Customer | null>, searchChunks(queryEmbedding: number[], queryText: string, lang: "en" | "ar", k: number): Promise<ChunkHit[]> }`, where `ChunkHit = { id: string; sourceId: string; content: string; score: number }`.
- Produces: Prisma models `Tenant, Customer, CustomerIdentity, Conversation, Message, Source, Chunk`. Fields follow spec §7. Only these 7 in Phase 0; later phases add their own tables.

Schema decisions to pin:

- All ids are `String @id @default(cuid())`. Every model except `Tenant` has `tenantId` + `@@index([tenantId])`.
- `CustomerIdentity`: `channel String` (`web | telegram | whatsapp | phone`), `externalId String`, `@@unique([tenantId, channel, externalId])`. `Customer.telcoCustomerId String?` links to the mock telco.
- `Conversation.status` enum `bot | waiting_human | human | closed`. `language String?`, `dialect String?`, `verifiedAt DateTime?`.
- `Message`: `role` enum `customer | assistant | agent | system | tool`, `content String`, `citations Json?`, `traceId String?`.
- `Chunk`: `content String`, `lang String`, `embedding Unsupported("vector(1024)")?`, plus two generated tsvector columns added in SQL: `tsv_en` and `tsv_ar`.

- [ ] **Step 1: Write the failing tests** in `packages/db/test/db.test.ts`. They run against Docker Postgres with `DB_DRIVER=pg`:

```ts
test("customer lookup is tenant-scoped", async () => {
  // seed tenants A and B, each with identity (web, "fatima@example.com")
  expect(
    (await scoped(db, A).findCustomerByIdentity("web", "fatima@example.com"))
      ?.tenantId,
  ).toBe(A);
  expect(
    (await scoped(db, B).findCustomerByIdentity("web", "fatima@example.com"))
      ?.tenantId,
  ).toBe(B);
  expect(
    await scoped(db, A).findCustomerByIdentity("web", "nobody@example.com"),
  ).toBeNull();
});

test("hybrid search finds vector match and arabic inflection", async () => {
  // chunk1 (en): embedding = unit vector e0, content "Fiber installation takes 3 days"
  // chunk2 (ar): embedding = unit vector e1, content "انقطاع الخدمة في المنطقة"
  // e(i) = 1024-dim unit vector with 1 at index i
  const v = await scoped(db, A).searchChunks(e(0), "fiber", "en", 1);
  expect(v[0]?.content).toContain("Fiber");
  // e(5) is orthogonal to both chunks, so with k=1 only the FTS match can lift the Arabic chunk to the top
  const a = await scoped(db, A).searchChunks(e(5), "انقطاعات", "ar", 1);
  expect(a[0]?.content).toBe("انقطاع الخدمة في المنطقة");
  const other = await scoped(db, B).searchChunks(e(0), "fiber", "en", 5);
  expect(other).toHaveLength(0);
});
```

- [ ] **Step 2:** Run `pnpm --filter @mujeeb/db test`. Expected: FAIL (module not found).
- [ ] **Step 3:** Write `schema.prisma` and `prisma.config.ts` following current Prisma 7 docs (the `prisma-client` generator with an explicit output path). Run `prisma migrate dev --create-only --name init`, then append to `migration.sql`:
  - `CREATE EXTENSION IF NOT EXISTS vector;` (at the top)
  - Arabic config, created only if missing:

    ```sql
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgname = 'arabic') THEN
        CREATE TEXT SEARCH CONFIGURATION arabic (COPY = simple);
        ALTER TEXT SEARCH CONFIGURATION arabic ALTER MAPPING FOR asciiword, word, hword, hword_part, asciihword, hword_asciipart WITH arabic_stem;
      END IF;
    END $$;
    ```
  - `ALTER TABLE "Chunk" ADD COLUMN tsv_en tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED;` and the same for `tsv_ar` with `'arabic'`. Add GIN indexes on both.
  - `CREATE INDEX chunk_embedding_hnsw ON "Chunk" USING hnsw (embedding vector_cosine_ops);`
- [ ] **Step 4:** Implement `createDb` and `scoped`. `searchChunks` is one `$queryRaw` statement. It takes vector top-`k*2` by `embedding <=> $vec` and FTS top-`k*2` by `ts_rank` on `tsv_en` or `tsv_ar` (picked by `lang`, using `websearch_to_tsquery`), both filtered by `"tenantId"`. It merges them with Reciprocal Rank Fusion, `score = Σ 1/(60 + rank)`, and returns the top `k`. Every query in `scoped` includes `tenantId`.
- [ ] **Step 5:** Run `pnpm --filter @mujeeb/db test`. Expected: PASS. If the Arabic assertion fails, run `SELECT to_tsvector('arabic','انقطاع'), to_tsvector('arabic','انقطاعات')`. Write down which stems differ in the README "Known limits" section, then change the test's query to the inflection the stemmer does unify. Arabic normalization in Phase 1 covers the rest.
- [ ] **Step 6:** Commit: `add db schema and hybrid search`.

---

### Task 3: Mock telco API (Rimal Telecom)

**Files:**

- Create: `apps/mock-telco/package.json`, `wrangler.jsonc`, `migrations/0001_init.sql`, `seed/seed.sql`, `src/index.ts`, `src/routes/*.ts` (one file per resource: customers, bills, orders, outages, appointments, tickets, credits), `src/auth.ts`
- Test: `apps/mock-telco/test/api.test.ts` (vitest-pool-workers), `apps/mock-telco/vitest.config.ts`

**Interfaces:**

- Produces: HTTP API. Every route except `GET /openapi.json` requires `x-api-key: $TELCO_API_KEY`, else 401.
  - `GET /customers/lookup?phone=` → `Customer`
  - `GET /customers/:id` → `Customer` (incl. plan, balance AED, area)
  - `GET /customers/:id/bills` → `Bill[]`
  - `GET /orders/:id` → `Order`
  - `GET /outages?area=` → `Outage[]`
  - `POST /appointments` `{customerId, type: "fiber_install"|"technician", slot: ISO}` → `Appointment`
  - `PATCH /appointments/:id` `{slot}` → `Appointment`
  - `POST /tickets` `{customerId, category, description}` → `Ticket`
  - `POST /credits` `{customerId, amountAed: number > 0 && ≤ 500, reason}` + header `Idempotency-Key` (required) → `Credit`
  - `POST /reset` → re-applies seed (used by evals)
  - `GET /openapi.json` → spec generated by `@hono/zod-openapi`
- Produces: seed data of 20 customers with UAE-format phones (`+9715…`) across Dubai/Abu Dhabi/Sharjah areas. It includes the demo personas `Fatima Al Mansoori` (postpaid, 2 unpaid bills) and `Ahmed Hassan` (fiber, area `Al Barsha` with an active outage). One active outage and open orders round it out.

- [ ] **Step 1: Write the failing tests:**

```ts
test("rejects missing api key", async () => {
  expect((await SELF.fetch("https://t/customers/c_fatima")).status).toBe(401);
});
test("looks up Fatima by phone", async () => {
  const r = await call("GET", "/customers/lookup?phone=%2B971501234567");
  expect(r.status).toBe(200);
  expect((await r.json()).name).toBe("Fatima Al Mansoori");
});
test("credit is idempotent", async () => {
  const body = { customerId: "c_fatima", amountAed: 25, reason: "outage" };
  const a = await call("POST", "/credits", body, { "Idempotency-Key": "k1" });
  const b = await call("POST", "/credits", body, { "Idempotency-Key": "k1" });
  expect((await a.json()).id).toBe((await b.json()).id);
  // balance decreased by exactly 25
});
test.each([-5, 0, "ten", 501])(
  "rejects bad credit amount %s",
  async (amountAed) => {
    expect(
      (
        await call(
          "POST",
          "/credits",
          { customerId: "c_fatima", amountAed, reason: "x" },
          { "Idempotency-Key": `k-${amountAed}` },
        )
      ).status,
    ).toBe(400);
  },
);
test("reset restores seed", async () => {
  /* credit, reset, balance back to seed value */
});
```

- [ ] **Step 2:** Run `pnpm --filter mock-telco test`. Expected: FAIL.
- [ ] **Step 3:** Implement. The D1 table `idempotency(key TEXT PRIMARY KEY, response TEXT)` stores the first response for each key. Validation is Zod via `@hono/zod-openapi` route schemas.
- [ ] **Step 4:** Run the tests. Expected: PASS. Run `wrangler dev` and open `/openapi.json`. Expected: valid OpenAPI 3 JSON listing all routes.
- [ ] **Step 5:** Commit: `add mock telco api`.

---

### Task 4: Engine Worker skeleton + Conversation Durable Object

**Files:**

- Create: `apps/engine/package.json`, `wrangler.jsonc`, `src/index.ts`, `src/env.ts`, `src/conversation-do.ts`
- Test: `apps/engine/test/conversation.test.ts`, `apps/engine/test/health.test.ts`, `apps/engine/vitest.config.ts`

**Interfaces:**

- Consumes: `createDb` (Task 2).
- Produces: `Env` type in `env.ts` with `DATABASE_URL`, `DB_DRIVER`, `GROQ_API_KEY`, `TELCO_API_URL`, `TELCO_API_KEY`, `AI: Ai`, `CONVERSATION: DurableObjectNamespace`. Also `missingEnv(env): string[]`.
- Produces: `GET /health` → `200 {ok:true}`, or `503 {ok:false, missing:[...]}`.
- Produces: `GET /conversations/:id/ws` (WebSocket upgrade) → forwards to `ConversationDO` named by id. The DO uses the Hibernation API (`ctx.acceptWebSocket`, `webSocketMessage`, `webSocketClose`). Phase 0 behavior: any message `{type:"ping", text}` is broadcast as `{type:"echo", text}` to all sockets on that conversation.
- wrangler: `compatibility_flags: ["nodejs_compat"]`, DO binding `CONVERSATION` with migration `new_sqlite_classes: ["ConversationDO"]`, `ai` binding `AI`.

- [ ] **Step 1: Write the failing tests:**

```ts
test("health lists missing env", async () => {
  const res = await app.fetch(new Request("https://e/health"), {
    ...env,
    GROQ_API_KEY: "",
  });
  expect(res.status).toBe(503);
  expect((await res.json()).missing).toEqual(["GROQ_API_KEY"]);
});
test("broadcast reaches other sockets and survives one closing", async () => {
  // open ws1, ws2, ws3 on /conversations/c1/ws; close ws3
  // ws1 sends {type:"ping", text:"hi"}; ws2 receives {type:"echo", text:"hi"}
});
```

- [ ] **Step 2:** Run `pnpm --filter engine test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `add engine worker and conversation durable object`.

---

### Task 5: One-command local setup

**Files:**

- Create: `scripts/setup.ts` (run with `node --experimental-strip-types` or `tsx`, whichever the current Node LTS supports without extra deps), `packages/db/prisma/seed.ts`
- Modify: root `package.json` (scripts `setup`, `dev`), `README.md`

**Interfaces:**

- Consumes: the Task 2 schema and Task 3 seed customer ids.
- Produces: engine seed of tenant `rimal` ("Rimal Telecom", default locale `ar-AE`) and tenant `demo2` (second brand, a few customers). Engine `Customer` rows for the 20 telco customers, with `telcoCustomerId` set and a `phone` identity.
- Produces: `pnpm setup` runs `docker compose up -d`, waits for Postgres, runs `prisma migrate deploy`, seeds, copies `.env.example` → `.dev.vars` for both workers if missing, then `wrangler d1 migrations apply --local` + seed for mock-telco. `pnpm dev` runs both workers in parallel (`pnpm -r --parallel dev`).

- [ ] **Step 1:** Implement the scripts.
- [ ] **Step 2:** Verify from a clean state: `docker compose down -v`, delete `.wrangler/` dirs, then `pnpm setup && pnpm dev`. Expected: `curl localhost:<engine>/health` → 503 listing only `GROQ_API_KEY` (until the key is set). `curl -H "x-api-key: dev" "localhost:<telco>/customers/lookup?phone=%2B971501234567"` → Fatima.
- [ ] **Step 3:** Update the README with setup steps and prerequisites (Node LTS, pnpm, Docker).
- [ ] **Step 4:** Commit: `add one-command setup`.

---

### Task 6: Workers Free spike (CPU + subrequests per turn)

**Prerequisite (owner does this, the agent does not):** create free accounts on Cloudflare, Neon (project on Postgres 18, region closest to the UAE that Neon offers), and Groq. Put the keys in `.dev.vars` and as Worker secrets via `wrangler secret put`. Confirm that none of the signups asked for a card. If one does, stop and report.

**Files:**

- Create: `apps/engine/src/spike.ts` (route `POST /spike/turn`, mounted only when `SPIKE=1`)
- Create: `docs/spike-results.md`

**Interfaces:**

- Consumes: `createDb`, `scoped(...).searchChunks` (Task 2), mock telco `GET /customers/lookup` (Task 3).
- Produces: a recorded decision, "Prisma on hot path: yes/no", in `docs/spike-results.md`. The Phase 1 plan reads it.

The route does one representative turn:

1. 2 Prisma reads (tenant, customer by identity).
2. `env.AI.run("@cf/baai/bge-m3", …)` on the message.
3. `searchChunks` (k=5).
4. AI SDK `generateText` with `@ai-sdk/groq` `openai/gpt-oss-120b`, one tool `lookup_customer` that calls the mock telco, `stopWhen` 3 steps.
5. 1 Prisma insert (message).

It wraps `fetch` with a counter and returns `{subrequests, steps, ms}`.

- [ ] **Step 1:** Implement `spike.ts`. Deploy both workers to Workers Free with `DB_DRIVER=neon`, run `prisma migrate deploy` against Neon, and seed Neon.
- [ ] **Step 2:** Run 20 turns: `for i in 1..20: curl -X POST https://<engine>/spike/turn -d '{"tenant":"rimal","phone":"+971501234567","text":"what is my balance?"}'`. Use mixed EN/AR messages.
- [ ] **Step 3:** Read the CPU time per invocation from Workers Observability (dashboard → Worker → Observability, or `wrangler tail --format json`). Record p50/p95 CPU, the subrequest count, and any `Exceeded CPU` errors in `docs/spike-results.md`.
- [ ] **Step 4:** Decide using the spec §23 criteria. Pass (< 10 ms CPU p95, < 40 subrequests): Prisma stays on the hot path. Fail on CPU: replace the hot-path reads/writes in the spike with raw SQL via `@neondatabase/serverless`, re-run, and record both results. If it still fails, stop and report to the owner with the numbers.
- [ ] **Step 5:** Remove nothing yet; `SPIKE` stays off by default. Commit: `add workers free spike and results`.

---

## Self-review notes

- Spec coverage for Phase 0 (§21): monorepo ✓ (T1), schema ✓ (T2, core tables only; later tables come with their features), mock telco + seed ✓ (T3), one-command setup ✓ (T5), deploy skeleton ✓ (T6 deploys both workers), spike ✓ (T6).
- Deferred on purpose: CI, the dashboard app, the widget, Arabic normalization (Phase 1, where indexing happens).
