// Phase 0 spike: one representative agent turn, to measure CPU + subrequests on Workers Free.
// Mounted only when SPIKE=1. Remove once Phase 1 has the real turn pipeline.
import { createGroq } from "@ai-sdk/groq";
import { createDb, scoped } from "@mujeeb/db";
import { generateText, stepCountIs, tool } from "ai";
import { Hono } from "hono";
import { z } from "zod";

const Body = z.object({
  tenant: z.string().min(1).max(64),
  phone: z.string().min(5).max(20),
  text: z.string().min(1).max(2000),
});

const spike = new Hono<{ Bindings: Env }>();

spike.post("/spike/turn", async (c) => {
  const parsed = Body.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid body" }, 400);
  const { tenant: slug, phone, text } = parsed.data;

  // ponytail: wraps global fetch for the request's lifetime; spike-only, fine for sequential runs
  let fetches = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (...args: Parameters<typeof fetch>) => {
    fetches++;
    return realFetch(...args);
  };
  let bindingCalls = 0;
  const started = Date.now();
  const db = createDb(c.env);

  try {
    // 1. two reads
    const tenant = await db.tenant.findUnique({ where: { slug } });
    if (!tenant) return c.json({ error: "unknown tenant" }, 404);
    const customer = await scoped(db, tenant.id).findCustomerByIdentity("phone", phone);

    // 2. embed the message (Workers AI binding)
    bindingCalls++;
    const emb = (await c.env.AI.run("@cf/baai/bge-m3", { text: [text] })) as { data: number[][] };
    const vector = emb.data[0] ?? [];

    // 3. hybrid search
    const lang = /[؀-ۿ]/.test(text) ? "ar" : "en";
    const hits = await scoped(db, tenant.id).searchChunks(vector, text, lang, 5);

    // 4. agent with one tool against the mock telco
    const groq = createGroq({ apiKey: c.env.GROQ_API_KEY });
    const result = await generateText({
      model: groq("openai/gpt-oss-120b"),
      system: `You are Rimal Telecom's support assistant. Reply in the customer's language. Customer phone: ${phone}.`,
      prompt: text,
      stopWhen: stepCountIs(3),
      tools: {
        lookup_customer: tool({
          description: "Look up the customer's account, plan and balance by phone number",
          inputSchema: z.object({ phone: z.string() }),
          execute: async ({ phone }) => {
            const r = await fetch(
              `${c.env.TELCO_API_URL}/customers/lookup?phone=${encodeURIComponent(phone)}`,
              { headers: { "x-api-key": c.env.TELCO_API_KEY } },
            );
            return r.ok ? r.json() : { error: `telco ${r.status}` };
          },
        }),
      },
    });

    // 5. one write
    await db.conversation.create({
      data: {
        tenantId: tenant.id,
        customerId: customer?.id,
        messages: {
          create: [
            { tenantId: tenant.id, role: "customer", content: text },
            { tenantId: tenant.id, role: "assistant", content: result.text },
          ],
        },
      },
    });

    return c.json({
      reply: result.text,
      steps: result.steps.length,
      chunks: hits.length,
      tokens: result.totalUsage,
      fetches,
      bindingCalls,
      wallMs: Date.now() - started,
    });
  } finally {
    globalThis.fetch = realFetch;
    c.executionCtx.waitUntil(db.$disconnect());
  }
});

export default spike;
