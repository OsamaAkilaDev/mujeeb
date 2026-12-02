import { env } from "cloudflare:test";
import { createDb, type PrismaClient } from "@mujeeb/db";
import { APICallError, simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, expect, test } from "vitest";
import { rimalConfig } from "../../../scripts/configs.ts";
import { runTurn } from "../src/agent/turn.ts";
import type { Deps } from "../src/deps.ts";
import { indexSource } from "../src/knowledge/ingest.ts";
import type { Tier } from "../src/llm/router.ts";

const db = createDb(env);
let tenantId = "";
let chunkId = "";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
const finish = { type: "finish", usage, finishReason: { unified: "stop", raw: "stop" } } as const;
type Part =
  Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P>
    ? P
    : never;
const stream = (...parts: Part[]) => ({
  stream: simulateReadableStream({ chunks: [...parts, finish], chunkDelayInMs: null }),
});
const say = (text: string) =>
  stream(
    { type: "text-start", id: "t" },
    { type: "text-delta", id: "t", delta: text },
    { type: "text-end", id: "t" },
  );
const generated = (text: string) => ({
  content: [{ type: "text" as const, text }],
  finishReason: { unified: "stop" as const, raw: "stop" },
  usage,
  warnings: [],
});
const route = (needsKnowledge: boolean) =>
  generated(
    JSON.stringify({
      intent: "other",
      lang: "en",
      dialect: "en",
      needsKnowledge,
      searchQuery: "roaming price",
    }),
  );

/** Deps with mock models per tier; `events` collects everything emitted. */
function fakeDeps(
  models: Partial<Record<Tier, MockLanguageModelV4 | MockLanguageModelV4[]>>,
  dbOverride?: PrismaClient,
  llmTimeoutMs?: number,
) {
  const events: Record<string, unknown>[] = [];
  const pending: Promise<unknown>[] = [];
  const deps: Deps = {
    db: dbOverride ?? db,
    embed: async (texts) => texts.map(() => [1, ...Array(1023).fill(0)]),
    fetch: async () => new Response("no telco in this test", { status: 500 }),
    emit: (e) => void events.push(e),
    env: { TELCO_API_URL: "http://telco.test" },
    // random coolId: a 429 in one test never cools a model for the next
    chain: (tier) =>
      [models[tier] ?? []]
        .flat()
        .map((lm) => ({ provider: "mock", model: tier, lm, coolId: crypto.randomUUID() })),
    waitUntil: (p) => void pending.push(p),
    llmTimeoutMs,
  };
  return { deps, events, flush: () => Promise.all(pending) };
}

const guard = () => new MockLanguageModelV4({ doGenerate: generated("0.0012") });

const store = new Map<string, unknown>();
const storage = {
  get: async (k: string) => store.get(k),
  put: async (k: string, v: unknown) => void store.set(k, v),
  delete: async (k: string) => store.delete(k),
} as unknown as DurableObjectStorage;

const newConversation = async () =>
  ({ conversationId: (await db.conversation.create({ data: { tenantId } })).id, storage }) as const;

beforeAll(async () => {
  tenantId = (
    await db.tenant.create({
      data: { slug: `turn-${crypto.randomUUID().slice(0, 8)}`, name: "Turn" },
    })
  ).id;
  await db.configVersion.create({ data: { tenantId, status: "published", config: rimalConfig } });
  const source = await db.source.create({
    data: { tenantId, kind: "faq", title: "Roaming", content: "Roaming costs 5 AED per day." },
  });
  const { deps } = fakeDeps({});
  await indexSource(deps, tenantId, source);
  chunkId = (await db.chunk.findFirstOrThrow({ where: { tenantId } })).id;
});

afterAll(async () => {
  if (tenantId) await db.tenant.delete({ where: { id: tenantId } });
});

test("answers with citations from knowledge", async () => {
  const conv = await newConversation();
  const main = new MockLanguageModelV4({ doStream: say("Roaming is 5 AED a day [c1].") });
  const { deps, events, flush } = fakeDeps({
    guard: guard(),
    small: new MockLanguageModelV4({ doGenerate: route(true) }),
    main,
  });

  await runTurn(deps, conv, "How much is roaming?");
  await flush();

  expect(events.map((e) => e.type)).toEqual(["message", "delta", "message"]);
  const reply = events[2] as { id: string; text: string; citations: string[] };
  expect(reply.citations).toEqual([chunkId]);
  // the knowledge chunk reached the model's system prompt
  expect(JSON.stringify(main.doStreamCalls[0]?.prompt)).toContain("Roaming costs 5 AED");

  const saved = await db.message.findUniqueOrThrow({ where: { id: reply.id } });
  expect(saved).toMatchObject({ role: "assistant", citations: [chunkId] });
  const spans = await db.span.findMany({ where: { traceId: saved.traceId as string } });
  expect(spans.map((s) => s.kind).sort()).toEqual(["guard", "llm", "llm", "retrieval"]);
});

test("hands off and then stays silent", async () => {
  const conv = await newConversation();
  const main = new MockLanguageModelV4({
    doStream: [
      stream(
        {
          type: "tool-call",
          toolCallId: "s1",
          toolName: "search_knowledge",
          input: JSON.stringify({ query: "roaming", lang: "en" }),
        },
        {
          type: "tool-call",
          toolCallId: "h1",
          toolName: "handoff_to_human",
          input: JSON.stringify({ reason: "customer asked" }),
        },
      ),
      say("Roaming is 5 AED a day [c1]. A human agent will join shortly."),
    ],
  });
  const small = new MockLanguageModelV4({ doGenerate: route(false) });
  const { deps, events } = fakeDeps({ guard: guard(), small, main });

  await runTurn(deps, conv, "I want a human");
  // no pre-retrieval (needsKnowledge false): the cite comes from the in-turn search
  expect(events.find((e) => e.role === "assistant")?.citations).toEqual([chunkId]);
  const { status } = await db.conversation.findUniqueOrThrow({
    where: { id: conv.conversationId },
  });
  expect(status).toBe("waiting_human");

  events.length = 0;
  await runTurn(deps, conv, "hello?");
  expect(events).toEqual([expect.objectContaining({ type: "message", role: "customer" })]);
  expect(main.doStreamCalls).toHaveLength(2); // nothing new after the handoff
  expect(small.doGenerateCalls).toHaveLength(1);
  const rows = await db.message.findMany({ where: { conversationId: conv.conversationId } });
  expect(rows.map((m) => m.role).sort()).toEqual(["assistant", "customer", "customer"]);
});

test("a failed DB write emits an error and no message", async () => {
  const conv = await newConversation();
  // message.create fails for the assistant message only
  const failing = new Proxy(db, {
    get: (target, prop) =>
      prop === "message"
        ? new Proxy(target.message, {
            get: (m, p) =>
              p === "create"
                ? (args: { data: { role: string } }) =>
                    args.data.role === "assistant"
                      ? Promise.reject(new Error("db down"))
                      : m.create(args as never)
                : Reflect.get(m, p),
          })
        : Reflect.get(target, prop),
  });
  const { deps, events } = fakeDeps(
    {
      guard: guard(),
      small: new MockLanguageModelV4({ doGenerate: route(false) }),
      main: new MockLanguageModelV4({ doStream: say("Hi there.") }),
    },
    failing,
  );

  await runTurn(deps, conv, "hi");

  // the customer message went out, the answer streamed, then its persist failed
  expect(events.map((e) => e.type)).toEqual(["message", "delta", "error"]);
  expect(events[0]?.role).toBe("customer");
  expect(events[2]).toEqual({ type: "error", error: "try again" });
});

test("resumes on the next model when a later step hits 429, without re-running tools", async () => {
  const conv = await newConversation();
  let calls = 0;
  const flaky = new MockLanguageModelV4({
    doStream: async () => {
      if (calls++ === 0)
        return stream({
          type: "tool-call",
          toolCallId: "h1",
          toolName: "handoff_to_human",
          input: JSON.stringify({ reason: "customer asked" }),
        });
      throw new APICallError({ message: "rl", url: "x", requestBodyValues: {}, statusCode: 429 });
    },
  });
  const backup = new MockLanguageModelV4({ doStream: say("A human agent will join shortly.") });
  const { deps, events } = fakeDeps({
    guard: guard(),
    small: new MockLanguageModelV4({ doGenerate: route(false) }),
    main: [flaky, backup],
  });

  await runTurn(deps, conv, "I want a human");

  const handoffs = await db.actionCall.count({
    where: { conversationId: conv.conversationId, actionName: "handoff_to_human" },
  });
  expect(handoffs).toBe(1);
  // the backup saw the first model's tool call and result
  expect(JSON.stringify(backup.doStreamCalls[0]?.prompt)).toContain("handoff_to_human");
  expect(events.at(-1)).toMatchObject({
    role: "assistant",
    text: "A human agent will join shortly.",
  });
});

test("a stream that stalls mid-answer times out and ends the turn with an error", async () => {
  const conv = await newConversation();
  const stalled = new MockLanguageModelV4({
    doStream: async () => ({
      // sends some text, then never finishes and never errors
      stream: new ReadableStream<Part>({
        start(c) {
          c.enqueue({ type: "text-start", id: "t" });
          c.enqueue({ type: "text-delta", id: "t", delta: "Partial" });
        },
      }),
    }),
  });
  // after text was already streamed, the turn must fail rather than move on to another model
  const backup = new MockLanguageModelV4({ doStream: say("second opinion") });
  const { deps, events } = fakeDeps(
    {
      guard: guard(),
      small: new MockLanguageModelV4({ doGenerate: route(false) }),
      main: [stalled, backup],
    },
    undefined,
    100,
  );

  await runTurn(deps, conv, "hi");

  // the partial text streamed, but nothing was persisted as an answer
  expect(events.map((e) => e.type)).toEqual(["message", "delta", "error"]);
  expect(await db.message.count({ where: { conversationId: conv.conversationId } })).toBe(1);
  expect(backup.doStreamCalls).toHaveLength(0);
});
