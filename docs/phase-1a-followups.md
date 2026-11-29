# Phase 1a follow-ups

These items came out of the Phase 1a reviews. Each one is assigned to the phase that has to deal with it.

## Must fix before the 1b deploy

- **OTP is a demo stand-in.**
  - Problem: the `role=phone` socket is chosen by the client itself. Whoever asks for a code receives it, so on a public deploy anyone can verify as any customer.
  - Fix: gate `role=phone` to the demo persona flow, or deliver codes by SMS.
- **Too many subrequests in the worst case.**
  - Problem: the worst-case turn makes about 45 subrequests, over the 40 target.
  - Fix: cap tool calls per turn.
- **Unbounded turn queue.**
  - Problem: each conversation's turn queue has no limit.
  - Fix: cap it together with the public guards (Turnstile, rate limits, daily budget).
- **OTP attempts reset per conversation.**
  - Problem: starting a new conversation resets the attempt counter.
  - Fix: add per-IP and per-phone limits.
- **Weak socket token.**
  - Problem: the token is in the query string and never expires.
  - Fix: add an expiry. Consider moving it to the `Sec-WebSocket-Protocol` header.
- **Existence leak in refusals.**
  - Problem: "Record belongs to another customer" tells the caller that the record exists.
  - Fix: use the same wording as a 404.
- **BYOK key failures.**
  - Problem: a bad BYOK key (401/403) rethrows instead of falling back to the shared key.
  - Fix: fall back to the shared key.
- **Resumed turns on other providers.**
  - Problem: unverified whether gpt-oss reasoning parts are handled when a turn resumes on Gemini or OpenRouter.
  - Fix: confirm the adapters handle them.
- **Flagged messages return to history.**
  - Problem: a message flagged by the guard is loaded back into history on the next turn.
  - Fix: mark flagged messages and skip them in `recentMessages`.

## Before Phase 3 (tenant-authored actions, approvals)

- **Approvals replay masked input.**
  - Problem: `ActionCall.input` is masked, so approve-and-execute can't rebuild the request from it.
  - Fix: store the unmasked input on `Approval`, and dedupe approvals on the idempotency key.
- **Customer-key strip is exact-match.**
  - Problem: only `customerId` and `customer` are stripped. Variants like `CustomerId` and `customer_id` rely on `additionalProperties: false` in the schema.
  - Fix: strip them case-insensitively.
- **Approval threshold edge.**
  - Problem: values ≤ 0 aren't parked when a tenant's schema has no minimum.
  - Fix: park them.
- **Foreign record on a write.**
  - Problem: when a write response names another customer, it's recorded as `refused` even though the telco already acted.
  - Fix: record it as `error` with the response.
- **Missing audit rows.**
  - Problem: throws from `z.fromJSONSchema` or `buildRequest` escape without an audit row.
  - Fix: catch them and write the row.
- **Two published configs.**
  - Problem: nothing in the database stops two published `ConfigVersion`s per tenant.
  - Fix: add a partial unique index.
- **Customer deletion blocked.**
  - Problem: the `NoAction` FK on `Conversation.customer` blocks deleting a customer who has conversations.
  - Fix: an erasure flow must handle the conversations first.

## Can wait

- **Ingest:**
  - Failed sources are never retried.
  - No cap on how many sources one sweep indexes.
  - Overlapping sweeps can duplicate chunks.
  - No check that the embed count matches the chunk count.
  - The chunker flattens lists.
- **Prompt:** the `VERIFIED` flag goes stale after a mid-turn verification. The prompt names `create_ticket` even when it's disabled.
- **Masking:**
  - Numeric JSON phones and a bare `971…` aren't masked.
  - 13–19 digit timestamps are masked as `[card]`.
- **Engine tests:** they read `.env` unconditionally. Guard this when CI is added.
