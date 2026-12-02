import { APICallError, generateText, RetryError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, expect, test } from "vitest";
import { modelChain, resetCooling, withFallback } from "../src/llm/router.ts";

beforeEach(resetCooling);

test("falls through to the next model on 429 and skips the cooling one", async () => {
  let primaryCalls = 0;
  const primary = new MockLanguageModelV4({
    doGenerate: async () => {
      primaryCalls++;
      throw new APICallError({
        message: "rate limited",
        url: "x",
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: { "retry-after": "30" },
      });
    },
  });
  const backup = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: "ok" }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
      warnings: [],
    }),
  });
  const chain = [
    { provider: "groq", model: "a", lm: primary },
    { provider: "gemini", model: "b", lm: backup },
  ];
  const run = () =>
    withFallback(
      chain,
      async (lm, opts) => (await generateText({ model: lm, prompt: "hi", ...opts })).text,
    );

  expect(await run()).toBe("ok");
  expect(await run()).toBe("ok");
  expect(primaryCalls).toBe(1); // second call skipped the cooling primary
});

const err429 = new APICallError({
  message: "rl",
  url: "x",
  requestBodyValues: {},
  statusCode: 429,
});
const fake = (id: string) => ({ provider: "p", model: id, lm: {} as never });

test("RetryError-wrapped 429 still moves on", async () => {
  const chain = [fake("r1"), fake("r2")];
  const out = await withFallback(chain, async (_lm, _o) => {
    if (_lm === chain[0]?.lm)
      throw new RetryError({ message: "retries", reason: "maxRetriesExceeded", errors: [err429] });
    return "ok";
  });
  expect(out).toBe("ok");
});

test("a request too large for one model moves on to the next", async () => {
  const chain = [fake("l1"), fake("l2")];
  const tooLarge = { message: "too large", url: "x", requestBodyValues: {}, statusCode: 413 };
  const out = await withFallback(chain, async (lm) => {
    if (lm === chain[0]?.lm) throw new APICallError(tooLarge);
    return "ok";
  });
  expect(out).toBe("ok");
});

test("BYOK cooling is per key, not shared across tenants", async () => {
  const env = { GROQ_API_KEY: "" };
  const a = modelChain(env, "small", "key-A");
  const b = modelChain(env, "small", "key-B");
  expect(a[0]?.coolId).not.toBe(b[0]?.coolId);
  expect(a[0]?.coolId).not.toContain("key-A");
});

test("each entry's output cap reaches the call opts", async () => {
  const chain = modelChain({ GROQ_API_KEY: "k" }, "main");
  const seen: unknown[] = [];
  await expect(
    withFallback(chain, async (_lm, opts) => {
      seen.push(opts);
      throw err429;
    }),
  ).rejects.toThrow();
  expect(seen).toEqual([
    expect.objectContaining({ maxOutputTokens: 1024 }),
    expect.objectContaining({
      maxOutputTokens: 900,
      providerOptions: { groq: { reasoningEffort: "low" } },
    }),
  ]);
});

test("a timed-out model is cooled like a 429", async () => {
  const chain = [fake("t1"), fake("t2")];
  const calls: unknown[] = [];
  const run = () =>
    withFallback(
      chain,
      async (lm, o) => {
        calls.push(lm);
        if (lm === chain[0]?.lm)
          return new Promise<string>((_, no) =>
            o.abortSignal.addEventListener("abort", () => no(o.abortSignal.reason)),
          );
        return "ok";
      },
      undefined,
      20,
    );
  expect(await run()).toBe("ok");
  expect(await run()).toBe("ok");
  expect(calls.filter((c) => c === chain[0]?.lm)).toHaveLength(1); // the second run skipped it
});
