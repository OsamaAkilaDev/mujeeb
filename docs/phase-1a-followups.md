# Phase 1a follow-ups

These items came out of the Phase 1a reviews. Each one is assigned to the phase that has to deal with it.

## Before the 1b deploy

- **Resumed turns on other providers.**
  - Problem: no turn has resumed on Gemini or OpenRouter after a Groq step yet. The Gemini adapter adds the placeholder signature that Google documents for tool calls from another model, but Google has never been sent one from here.
  - Fix: test with a Gemini key.

## Decided

- **Visitor keys don't fall back.** A visitor's rejected Groq key ends the turn with `key_rejected`. Falling back to our keys would be a way around the daily budget.
- **Tenant keys should fall back (Phase 3).** A tenant's bad BYOK key (401/403) should move on to the shared key.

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
  - Failed sources are retried only when `pnpm bootstrap` is re-run.
  - No cap on how many sources one sweep indexes.
  - Overlapping sweeps can duplicate chunks.
  - No check that the embed count matches the chunk count.
  - The chunker flattens lists.
- **Prompt:** the `VERIFIED` flag goes stale after a mid-turn verification. The prompt names `create_ticket` even when it's disabled.
- **Masking:**
  - Numeric JSON phones and a bare `971…` aren't masked.
  - 13–19 digit timestamps are masked as `[card]`.
- **Engine tests:** they read `.env` unconditionally. Guard this when CI is added.
