# Phase 1b — Public Demo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Anyone can open a public URL, pick a demo customer, and chat with Rimal's agent in English or Arabic, without being able to verify as someone else's customer or drain the free LLM quota.

**Changed on 2026-12-02:** Turnstile was removed (owner's decision). Ignore every Turnstile step below; the per-IP and shared limits stay.

**Architecture:** The engine Worker also serves the web app as static assets, so there is one origin, no CORS and still two Workers. Conversation creation is gated by Turnstile and a per-IP limit. Each turn is gated inside the conversation's Durable Object by a queue cap, a per-IP limit and one daily budget shared by all tenants. Counters live in a second Durable Object class, `LimitsDO`. The chat widget is its own bundle mounted in Shadow DOM, and the demo page hosts it beside a simulated phone.

**Tech Stack:**

- Existing: Hono, Durable Objects, Prisma 7, AI SDK, Vitest.
- New: Vite, React, TanStack Router and Query, Tailwind, `@phosphor-icons/react`, Turnstile.

**Spec:** `docs/superpowers/specs/2026-11-28-support-agent-platform-design.md`, sections 5, 11, 12, 17, 18, 21 and 23.
**Also read:** `docs/phase-1a-followups.md`, "Must fix before the 1b deploy".

**Verified on Cloudflare docs, 2026-12-02:**

| Topic                | Fact                                                                                                                                                                        |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Turnstile Free       | 20 widgets, 10 hostnames per widget, unlimited challenges                                                                                                                   |
| Turnstile tokens     | Valid 300 s, single use, at most 2048 characters. `POST https://challenges.cloudflare.com/turnstile/v0/siteverify`                                                          |
| Turnstile test keys  | Sitekey `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA` (always pass), `2x0000000000000000000000000000000AA` (always fail). They work on localhost |
| Rate-limit binding   | Approximate and per location; Free availability isn't stated. **Not used**                                                                                                  |
| Durable Objects Free | 100K requests/day, 13,000 GB-s/day, 100K rows written/day. Incoming WebSocket messages count 20:1                                                                           |
| Static assets        | Free and unlimited. Requests matching `run_worker_first` count as Worker requests                                                                                           |
| Subrequests          | 50 per invocation on Free                                                                                                                                                   |

**Not verified:** whether Turnstile accepts a `workers.dev` hostname. Task 8 checks it before anything is deployed.

## Global Constraints

- Free tiers only, no card.
- **Nothing is deployed before Task 8,** and Task 8 deploys only after the owner says yes.
- Every engine query goes through `packages/db/src/scoped.ts`. Persist first, then broadcast.
- Limits (author's calls, all plain constants in one file):
  - 10 new conversations per IP per hour.
  - 6 turns per IP per minute.
  - 80 turns per UTC day on our keys, shared by all tenants (spec §23 estimates 80–100).
  - 2 turns waiting per conversation.
  - 8 tool calls per turn.
- Raw IPs are never stored or logged, only an HMAC of them.
- A visitor's own Groq key lives only in page memory and in the message that carries it. It is never written to storage, spans, logs or the database.
- UI: English and Arabic with RTL through logical CSS properties, light and dark mode, **Phosphor icons only**. Use the `better-*` skills, `taste-skill:design-taste-frontend`, the `mobbin` plugin and the `fontpool` MCP. UI tasks (5, 6, 7) stay on the main model.
- The demo page tells visitors that data is fictional and not to enter real personal details. Gemini's free tier may use prompts for training (spec §3).
- Commits use short human messages, with **no AI or Co-Authored-By attribution**. Never use Fable models.
- Code style is ponytail: one meaningful test per non-trivial piece.
- Run `/security-review` before each push. The skill only sees unpushed changes.

## Review Focus

1. **A visitor types another customer's phone number.** The reply is the same as always, but no code reaches them. Pinned in Task 1.
2. **The daily budget runs out mid-conversation.** The visitor sees "demo is busy" with a way forward, never a generic error, and no LLM call is made. Pinned in Task 2.
3. **A visitor's Groq key is invalid.** They are told the key was rejected, and the turn does not fall back to the shared key. Pinned in Task 3.
4. **The phone drops its connection, or the page reloads.** The thread comes back, with no duplicated or half-streamed messages. Pinned in Tasks 3 and 6.
5. **A reply mixes Arabic with numbers and English product names.** Each message picks its own direction, whatever the page language. Checked in Task 6.

---

### Task 1: Demo personas and expiring socket tokens

**Files:**

- Modify: `packages/db/prisma/schema.prisma`, with a migration: `Customer.demo Boolean @default(false)` and `Message.flagged Boolean @default(false)` (used in Task 3).
- Create: `apps/engine/src/token.ts`
- Modify: `apps/engine/src/index.ts`, `conversation-do.ts`, `agent/otp.ts`, `packages/db/src/scoped.ts`, `scripts/bootstrap.ts`, `scripts/chat.ts`
- Test: `apps/engine/test/conversation.test.ts`

**Interfaces:**

- **Produces `type Session = { id: string; exp: number; ip: string; demoPhone?: string }`.** `ip` is the HMAC (keyed with `SESSION_SECRET`) of `cf-connecting-ip`, with IPv6 cut to its /64 first. Locally, where the header may be missing, it is the HMAC of `"local"`.
- **Produces `signSession(secret, s): Promise<string>`** → `base64url(JSON).base64url(HMAC-SHA256)`, and **`verifySession(secret, token): Promise<Session | null>`**, which is constant-time and rejects an expired token. Lifetime: 2 hours.
- **Produces `GET /v1/:tenant`** → `{ name, agentName: {en, ar}, disclosure: {en, ar}, personas: { id, name, phone }[] }`. Personas are only customers with `demo = true`. `POST /v1/:tenant/conversations` gains an optional `personaId`; an unknown or non-demo one returns 404.
- **The socket takes the token as a subprotocol:** `new WebSocket(url, ["mujeeb", token])`. The server answers `Sec-WebSocket-Protocol: mujeeb`. The `?token=` form is removed, so tokens stay out of URL logs.
- **OTP delivery:** the event becomes `{ type: "otp", phone, code }`.
  - A `role=phone` socket is refused with 403 when the session has no `demoPhone`.
  - The DO delivers an `otp` event only to phone sockets whose session `demoPhone` equals `phone`.
  - `phone` is the normalized number the code was issued for.
- **Seed:** `demo = true` for Fatima and Ahmed on `rimal`, plus one customer whose language is `en`.

**Why this closes the blocker:** the server, not the visitor, decides which phone a session can see. A visitor can act only as a fictional persona meant for it. Real tenants have no demo personas, so they have no phone socket.

- [ ] **Step 1: Write the failing tests.**
  - `a code for another phone never reaches this session's phone socket`: the session is Fatima's, and the fake turn emits an `otp` for Ahmed's phone and then one for Fatima's. The phone socket receives only Fatima's.
  - `phone role without a persona is 403`.
  - `an expired or altered token is 401`.
- [ ] **Step 2: Run them.** `pnpm --filter engine test conversation`. Expected: FAIL.
- [ ] **Step 3: Implement.** `pnpm chat rimal fatima` takes a persona's first name instead of a phone.
- [ ] **Step 4: Run them.** `pnpm test`. Expected: all pass.
- [ ] **Step 5: Commit** `tie demo codes to a persona`.

### Task 2: Public guards

**Files:**

- Create: `apps/engine/src/limits.ts` (the constants and `LimitsDO`), `apps/engine/src/turnstile.ts`
- Modify: `index.ts`, `conversation-do.ts`, `env.ts`, `wrangler.jsonc` (DO binding `LIMITS`, migration tag `v2`), `vitest.config.ts`, `scripts/bootstrap.ts`, `scripts/chat.ts` (sends the docs' dummy token, `XXXX.DUMMY.TOKEN.XXXX`), `.env.example`
- Test: `apps/engine/test/limits.test.ts`

**Interfaces:**

- **Produces `LimitsDO.take(bucket: string, limit: number, windowMs: number): Promise<boolean>`.**
  - It is an RPC method using a fixed window, `Math.floor(now / windowMs)`, so the daily window resets at 00:00 UTC.
  - Addressed by `idFromName("ip:<hash>")` or `idFromName("shared")`.
  - An alarm deletes the object's storage 25 hours after its last use.
- **Produces `verifyTurnstile(secret, token, ip, fetch): Promise<boolean>`.** A network failure returns `false` (fail closed).
- **`POST /v1/:tenant/conversations`** requires `turnstileToken`. Order: body → per-IP limit (429) → Turnstile (403) → create. A valid `x-admin-key` does not skip it.
- **Per turn, in `webSocketMessage`, in this order:** queue cap → `{type:"error", code:"slow_down"}`; per-IP turns → the same; shared budget → `{type:"busy"}`. None of these persists the message or calls a model.
- **Env:** `TURNSTILE_SECRET` and `TURNSTILE_SITEKEY` are REQUIRED. `GET /v1/:tenant` also returns `turnstileSitekey`. Bootstrap writes the always-pass test pair when they are missing locally.

**Why no separate OTP-guess counter:** each conversation allows 3 wrong codes and an IP can open 10 conversations an hour. That is 30 guesses an hour out of 1,000,000. A per-phone lock would let one visitor lock a persona for everybody.

- [ ] **Step 1: Write the failing tests.**
  - `take allows the limit, refuses the next, and resets in the next window`.
  - `over budget: the client gets busy and the turn never runs`, with a fake `runTurn` whose call count stays 0.
  - `a third waiting message is refused with slow_down`.
  - `a failed Turnstile check creates no conversation`, using the always-fail secret with an injected `fetch`.
- [ ] **Step 2: Run them.** `pnpm --filter engine test limits`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them.** `pnpm test`. Expected: all pass.
- [ ] **Step 5: Commit** `add public guards`.

### Task 3: Turn changes the widget needs

**Files:**

- Modify: `apps/engine/src/agent/turn.ts`, `actions/gate.ts`, `conversation-do.ts`, `packages/db/src/scoped.ts`
- Test: `apps/engine/test/turn.test.ts`, `gate.test.ts`

**Interfaces:**

- **Visitor's own key:**
  - An inbound message may carry `groqKey`, matching `^gsk_[A-Za-z0-9]{20,100}$`.
  - That turn uses `chain: (tier) => modelChain({ GROQ_API_KEY: "" }, tier, groqKey)`, so only their key is used. It skips the shared budget, but not the queue or IP limits.
  - A 401 or 403 from the provider emits `{type:"error", code:"key_rejected"}`.
  - **Ruling:** the follow-ups doc suggested falling back to the shared key. For visitors that would be a way around the budget. The fallback stays right for tenant keys (Phase 3).
- **Error events carry a code:** `try_again | slow_down | key_rejected | invalid_message`. The widget owns the wording in both languages.
- **Citations become displayable.** The assistant `message` event, and the stored `Message.citations`, hold `{ ref, chunkId, title, snippet }[]`. `snippet` is the first 160 characters. `searchChunks` also returns the source `title`.
- **History on connect.** A chat socket first receives `{type:"history", status, messages}`, with the last 50 unflagged customer, assistant and agent messages. Phone sockets don't get it. Older rows whose citations are plain id strings show no sources.
- **Flagged messages:** `say` stores `flagged: true` when the guard flags the text, and `recentMessages` skips flagged rows.
- **Tool cap:** the 9th tool call in a turn returns `{ status: "refused", message: "Too many steps. Answer the customer now." }` without running. Built-ins count too.
- **Existence leak:** a foreign record on a **read** returns exactly the message and status that a telco 404 returns. The audit row keeps the real reason.

- [ ] **Step 1: Write the failing tests.**
  - `a rejected visitor key says so and never uses the shared chain`.
  - `a flagged message is not in the next turn's history`.
  - `the 9th tool call does not run`.
  - `a foreign record reads the same as a missing one`.
  - `a reconnecting chat socket gets the history`.
- [ ] **Step 2: Run them.** `pnpm --filter engine test`. Expected: the 5 new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run them.** `pnpm test`. Expected: all pass.
- [ ] **Step 5: Commit** `prepare turns for the widget`.

### Task 4: Nightly demo reset

**Files:**

- Modify: `apps/engine/src/index.ts` (`scheduled` branches on `event.cron`), `wrangler.jsonc` (add `"0 22 * * *"`, 02:00 in Dubai), `packages/db/src/scoped.ts`
- Test: `apps/engine/test/reset.test.ts`

**Interfaces:**

- **Produces `resetDemo(deps): Promise<void>`.** For each tenant that has a demo persona, it deletes conversations created more than 24 hours ago. Messages, audit rows, approvals and spans cascade. It then calls the telco's `POST /reset` once. One tenant failing doesn't stop the rest.
- `/reset` stays out of the `Action` table. Only this cron calls it.

- [ ] **Step 1: Write the failing test** `deletes old demo conversations and leaves recent ones and non-demo tenants alone`. Use random test tenants and a fake `fetch`. **`resetDemo` takes an optional list of tenant ids,** so the test never touches the dev database's own demo tenants.
- [ ] **Step 2: Run it.** `pnpm --filter engine test reset`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run it.** Expected: PASS.
- [ ] **Step 5: Commit** `reset the demo nightly`.

### Task 5: Design direction (owner picks)

**Files:**

- Create: `docs/design/1b-direction.md`

- [ ] **Step 1: Research.** Use `mobbin` for chat widgets and support messengers, and `fontpool` for a font pair that covers Arabic and Latin well. Follow `taste-skill:design-taste-frontend`.
- [ ] **Step 2: Mock up two directions** as static HTML, each showing the demo page and the open widget, in Arabic and English, light and dark. Don't copy any real operator's brand.
- [ ] **Step 3: Stop and show the owner.** Wait for a pick. Tasks 6 and 7 don't start before it.
- [ ] **Step 4: Write down the pick:** fonts, color tokens, radius, spacing and motion values. Commit `choose demo design`.

### Task 6: Chat widget

**Files:**

- Create: `apps/web`: `package.json`, `vite.config.ts`, `vite.widget.config.ts`, `tsconfig.json`, `public/.gitkeep`, `src/widget/{main.tsx,Widget.tsx,socket.ts,state.ts,strings.ts}`
- Modify: `apps/engine/wrangler.jsonc`, root `.gitignore`, `biome.json` if needed
- Test: `apps/web/src/widget/state.test.ts`

**Interfaces:**

- **Build output** goes to `apps/engine/public/`, which is git-ignored except `.gitkeep`. `web/public/.gitkeep` is copied on each build, so Wrangler and the tests always find the folder.
- **Assets config:** `{ "directory": "./public", "not_found_handling": "single-page-application", "run_worker_first": ["/v1/*", "/conversations/*", "/health"] }`.
- **`pnpm dev`** also runs Vite on 5173, proxying `/v1` and `/conversations` (with `ws: true`) to 8787.
- **Produces `/widget.js`,** a self-contained script that defines `window.Mujeeb.mount({ tenant, lang, personaId?, onSession? })` and returns `{ setKey(groqKey), close() }`.
  - `onSession({ id, token })` lets the demo page open the phone socket.
  - It mounts in Shadow DOM. The Turnstile container is the exception: it stays in light DOM, because Turnstile support inside Shadow DOM isn't verified.
  - Only same-origin use is supported in 1b. Other sites need per-tenant allowed origins, which is Phase 3.
- **Produces `reduce(state, event): State`,** a pure function over the socket events (`history`, `delta`, `message`, `status`, `busy`, `error`).
- **Behavior:**
  - `dir="auto"` on each message, and the page language sets the widget's own direction.
  - `[c1]` markers become numbered source chips that open the title and snippet.
  - The session is kept in `sessionStorage`. It reconnects with backoff and drops an expired session.
  - The AI disclosure shows before the first message.
  - The composer is keyboard accessible, and replies are announced through a polite live region once complete, not per token.

- [ ] **Step 1: Write the failing test** `reduce`: deltas build one draft; the final `message` replaces the draft; a `history` event after a reconnect replaces everything with no duplicates; `busy` removes the unsent message's pending state and keeps its text.
- [ ] **Step 2: Run it.** `pnpm --filter web test`. Expected: FAIL.
- [ ] **Step 3: Build the widget** to the Task 5 direction.
- [ ] **Step 4: Run it.** `pnpm --filter web test` and `pnpm typecheck`. Expected: PASS.
- [ ] **Step 5: Check it in the browser** against local `pnpm dev`:
  - 375 px and desktop widths, Arabic and English, light and dark.
  - A reply mixing Arabic, "5G" and "412.50 AED" (Review Focus 5).
  - Stop the engine mid-chat and restart it (Review Focus 4).
- [ ] **Step 6: Commit** `add chat widget`.

### Task 7: Demo page

**Files:**

- Create: `apps/web`: `index.html`, `src/main.tsx`, `src/routes/demo.tsx`, `src/demo/{PersonaPicker,Phone,Busy,Replay}.tsx`, `src/demo/replay.json`, `public/_headers`
- Modify: `scripts/chat.ts` (`RECORD=<file>` writes the chat events with millisecond offsets)

**Interfaces:**

- **TanStack Router** has one route, `/`, for now. **TanStack Query** loads `GET /v1/rimal`. The dashboard adds its routes to the same app in Phase 3.
- **Page:** pick a persona → the widget opens beside a simulated phone, which shows that persona's codes as incoming SMS. Suggested prompts in both languages cover an outage, a bill, a credit over 50 AED, and a human handoff. A language switch flips the whole page.
- **Busy panel:** paste your own Groq key (a password input, held in React state only, with a line saying it isn't stored and a link to `console.groq.com`), or watch the replay.
- **Replay:** plays `replay.json` through the same `reduce` function. It is recorded from a real local conversation with a persona and contains no token or key.
- **Headers:** a CSP allowing self, inline styles and `https://challenges.cloudflare.com` for script and frame. Confirm on the docs that `_headers` works with Workers static assets; if it doesn't, set the headers in the Worker.

- [ ] **Step 1: Build the page** to the Task 5 direction.
- [ ] **Step 2: Record the replay** from a real local run, and read the file before committing it.
- [ ] **Step 3: Check it in the browser:** the four suggested prompts in Arabic and English, a wrong code, the busy state (set the budget constant to 1 locally, then put it back), an invalid Groq key, and the replay.
- [ ] **Step 4: Run `better-interface`** on the page and the widget. Fix what it ranks high.
- [ ] **Step 5: Commit** `add demo page`.

### Task 8: Deploy

**Files:**

- Modify: `README.md` (live link, architecture, limits), `docs/phase-1a-followups.md` (remove what is now fixed), `scripts/bootstrap.ts` if `--prod` misses anything

**Owner does:**

1. In the Cloudflare dashboard, create a Turnstile widget for `engine.linkers-osama.workers.dev` and put both keys in `.env` as `TURNSTILE_SITEKEY_PROD` and `TURNSTILE_SECRET_PROD`. If the dashboard refuses a `workers.dev` hostname, stop: the choices are a custom domain, or relying on the IP limits and the daily budget alone.
2. Add a free Gemini key as `GEMINI_API_KEY`. Without it the demo runs out after about 2 exchanges a minute. An OpenRouter key is optional.

- [ ] **Step 1: Run the final whole-branch review and `/security-review`** before pushing. Fix Critical and Important findings.
- [ ] **Step 2: Ask the owner for a yes to deploy.**
- [ ] **Step 3: Migrate and seed prod** with `pnpm bootstrap --prod`.
- [ ] **Step 4: Set the engine's new secrets through stdin,** never printing them: `SESSION_SECRET`, `ADMIN_KEY`, both Turnstile keys and the fallback provider keys. Prod gets its own random `SESSION_SECRET` and `ADMIN_KEY`, not the dev ones.
- [ ] **Step 5: Build the web app, then deploy the engine.** Redeploy mock-telco only if it changed.
- [ ] **Step 6: Check prod.**
  - `/health` returns `{"ok":true}`, and the knowledge sources turn `ready` after the next hourly sweep (up to an hour).
  - In a browser, run one Arabic and one English conversation through OTP.
  - With `curl`, creating a conversation without a Turnstile token returns 400, and with a fake one 403.
  - In the Worker's logs, look for Error 1102 or `exceededCpu`. Record the CPU per turn in `docs/spike-results.md`.
  - Confirm that resuming a turn on Gemini after a Groq tool call works. If it can't be provoked, say so.
- [ ] **Step 7: Commit** `launch demo`.
- [ ] **Step 8: Tell the owner the Workers Builds settings.** The engine's build command must now build the web app before deploying.
