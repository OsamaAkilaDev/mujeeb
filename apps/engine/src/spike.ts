// Phase 0 spike: one representative agent turn, to measure CPU + subrequests on Workers Free.
// Mounted only when SPIKE=1. Remove once Phase 1 has the real turn pipeline.
// Variants (to attribute CPU): driver "prisma" | "raw" (Neon HTTP driver, plain SQL), skipLlm.
import { createGroq } from "@ai-sdk/groq";
import { createDb, scoped } from "@mujeeb/db";
import { neon } from "@neondatabase/serverless";
import { generateText, stepCountIs, tool } from "ai";
import { Hono } from "hono";
import { z } from "zod";

const Body = z.object({
  tenant: z.string().min(1).max(64),
  phone: z.string().min(5).max(20),
  text: z.string().min(1).max(2000),
  driver: z.enum(["prisma", "raw"]).default("prisma"),
  skipLlm: z.boolean().default(false),
});

type Data = {
  tenantId(slug: string): Promise<string | undefined>;
  customerId(tenantId: string, phone: string): Promise<string | undefined>;
  search(tenantId: string, vec: number[], text: string, lang: "en" | "ar"): Promise<unknown[]>;
  saveTurn(
    tenantId: string,
    customerId: string | undefined,
    text: string,
    reply: string,
  ): Promise<void>;
  close(): Promise<void>;
};

function prismaData(env: Env): Data {
  const db = createDb(env);
  return {
    tenantId: async (slug) => (await db.tenant.findUnique({ where: { slug } }))?.id,
    customerId: async (t, phone) =>
      (await scoped(db, t).findCustomerByIdentity("phone", phone))?.id,
    search: (t, vec, text, lang) => scoped(db, t).searchChunks(vec, text, lang, 5),
    saveTurn: async (t, customerId, text, reply) => {
      await db.conversation.create({
        data: {
          tenantId: t,
          customerId,
          messages: {
            create: [
              { tenantId: t, role: "customer", content: text },
              { tenantId: t, role: "assistant", content: reply },
            ],
          },
        },
      });
    },
    close: () => db.$disconnect(),
  };
}

function rawData(env: Env): Data {
  const sql = neon(env.DATABASE_URL);
  return {
    tenantId: async (slug) => (await sql`SELECT id FROM "Tenant" WHERE slug = ${slug}`)[0]?.id,
    customerId: async (t, phone) =>
      (
        await sql`SELECT c.id FROM "Customer" c JOIN "CustomerIdentity" i ON i."customerId" = c.id
          WHERE c."tenantId" = ${t} AND i."tenantId" = ${t} AND i.channel = 'phone' AND i."externalId" = ${phone}
          LIMIT 1`
      )[0]?.id,
    search: (t, vec, text, lang) => {
      const v = JSON.stringify(vec);
      return sql`
        WITH v AS (
          SELECT id, row_number() OVER (ORDER BY embedding <=> ${v}::vector) AS r FROM "Chunk"
          WHERE "tenantId" = ${t} AND embedding IS NOT NULL ORDER BY embedding <=> ${v}::vector LIMIT 10
        ), f AS (
          SELECT id, row_number() OVER (ORDER BY rank DESC) AS r FROM (
            SELECT id, ts_rank(tsv_en, q) AS rank FROM "Chunk", websearch_to_tsquery('english', ${text}) q
            WHERE ${lang} = 'en' AND "tenantId" = ${t} AND tsv_en @@ q
            UNION ALL
            SELECT id, ts_rank(tsv_ar, q) AS rank FROM "Chunk", websearch_to_tsquery('arabic', ${text}) q
            WHERE ${lang} = 'ar' AND "tenantId" = ${t} AND tsv_ar @@ q
          ) s ORDER BY rank DESC LIMIT 10
        )
        SELECT c.id, c."sourceId", c.content,
          (COALESCE(1.0 / (60 + v.r), 0) + COALESCE(1.0 / (60 + f.r), 0))::float8 AS score
        FROM v FULL JOIN f ON v.id = f.id JOIN "Chunk" c ON c.id = COALESCE(v.id, f.id)
        ORDER BY score DESC LIMIT 5`;
    },
    saveTurn: async (t, customerId, text, reply) => {
      const conv = crypto.randomUUID();
      await sql`
        WITH conv AS (
          INSERT INTO "Conversation" (id, "tenantId", "customerId", "updatedAt")
          VALUES (${conv}, ${t}, ${customerId ?? null}, now()) RETURNING id
        )
        INSERT INTO "Message" (id, "tenantId", "conversationId", role, content)
        SELECT * FROM (VALUES
          (${crypto.randomUUID()}, ${t}, ${conv}, 'customer'::"MessageRole", ${text}),
          (${crypto.randomUUID()}, ${t}, ${conv}, 'assistant'::"MessageRole", ${reply})
        ) m WHERE EXISTS (SELECT 1 FROM conv)`;
    },
    close: async () => {},
  };
}

const spike = new Hono<{ Bindings: Env }>();

spike.post("/spike/turn", async (c) => {
  const parsed = Body.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid body" }, 400);
  const { tenant: slug, phone, text, driver, skipLlm } = parsed.data;

  // ponytail: wraps global fetch for the request's lifetime; spike-only, fine for sequential runs
  let fetches = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (...args: Parameters<typeof fetch>) => {
    fetches++;
    return realFetch(...args);
  };
  const started = Date.now();
  const data = driver === "raw" ? rawData(c.env) : prismaData(c.env);

  try {
    const tenantId = await data.tenantId(slug);
    if (!tenantId) return c.json({ error: "unknown tenant" }, 404);
    const customerId = await data.customerId(tenantId, phone);

    const emb = (await c.env.AI.run("@cf/baai/bge-m3", { text: [text] })) as { data: number[][] };
    const lang = /[؀-ۿ]/.test(text) ? "ar" : "en";
    const hits = await data.search(tenantId, emb.data[0] ?? [], text, lang);

    let reply = "(llm skipped)";
    let steps = 0;
    if (!skipLlm) {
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
      reply = result.text;
      steps = result.steps.length;
    }

    await data.saveTurn(tenantId, customerId, text, reply);
    return c.json({
      driver,
      skipLlm,
      reply,
      steps,
      chunks: hits.length,
      fetches,
      wallMs: Date.now() - started,
    });
  } finally {
    globalThis.fetch = realFetch;
    c.executionCtx.waitUntil(data.close());
  }
});

export default spike;
