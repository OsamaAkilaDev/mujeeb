import { APICallError, generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, expect, test } from "vitest";
import { resetCooling, withFallback } from "../src/llm/router.ts";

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
      async (lm) => (await generateText({ model: lm, prompt: "hi", maxRetries: 0 })).text,
    );

  expect(await run()).toBe("ok");
  expect(await run()).toBe("ok");
  expect(primaryCalls).toBe(1); // second call skipped the cooling primary
});
