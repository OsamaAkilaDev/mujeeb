import { createDb, scoped } from "@mujeeb/db";
import { Hono } from "hono";
import { z } from "zod";
import { parseConfig } from "./agent/config.ts";
import { normalizePhone } from "./agent/otp.ts";
import { depsFromEnv } from "./deps.ts";
import { missingEnv } from "./env.ts";
import { indexSource } from "./knowledge/ingest.ts";
import { LIMIT, take } from "./limits.ts";
import { CRON_RESET, resetDemo } from "./reset.ts";
import { hmac, SESSION_TTL_MS, signSession, verifySession } from "./token.ts";
import { verifyTurnstile } from "./turnstile.ts";
import { ipKey } from "./util.ts";

export { ConversationDO } from "./conversation-do.ts";
export { LimitsDO } from "./limits.ts";

const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const enc = (s: string) => new TextEncoder().encode(s);

const safeEqual = (a: string, b: string) => {
  const x = enc(a);
  const y = enc(b);
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
};

const CreateConversation = z.object({
  channel: z.literal("web"),
  configVersionId: z.string().min(1).max(64).optional(),
  personaId: z.string().min(1).max(64).optional(),
  turnstileToken: z.string().min(1).max(2048),
});

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => {
  const missing = missingEnv(c.env);
  if (missing.length) return c.json({ ok: false, missing }, 503);
  return c.json({ ok: true });
});

async function tenantInfo(env: Env, slug: string) {
  const db = createDb(env);
  const tenant = await db.tenant.findUnique({ where: { slug }, select: { id: true, name: true } });
  const row = tenant && (await scoped(db, tenant.id).publishedConfig());
  if (!tenant || !row) return null;
  const { persona } = parseConfig(row.config);
  return {
    name: tenant.name,
    agentName: persona.name,
    disclosure: persona.disclosure,
    turnstileSitekey: env.TURNSTILE_SITEKEY,
    personas: await scoped(db, tenant.id).demoPersonas(),
  };
}

// Every page view asks for this, and each query wakes Neon. Per isolate; unknown slugs are kept too.
const infoCache = new Map<
  string,
  { until: number; info: Awaited<ReturnType<typeof tenantInfo>> }
>();

app.get("/v1/:tenant", async (c) => {
  const slug = c.req.param("tenant");
  let hit = infoCache.get(slug);
  if (!hit || hit.until <= Date.now()) {
    const info = await tenantInfo(c.env, slug);
    hit = { until: Date.now() + LIMIT.tenantInfo.ttlMs, info };
    infoCache.delete(slug); // re-added last, so the first entry is always the oldest
    for (const old of infoCache.keys())
      if (infoCache.size < LIMIT.tenantInfo.entries || !infoCache.delete(old)) break;
    infoCache.set(slug, hit);
  }
  return hit.info ? c.json(hit.info) : c.json({ error: "unknown tenant" }, 404);
});

app.post("/v1/:tenant/conversations", async (c) => {
  const body = CreateConversation.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid body" }, 400);
  const { channel, configVersionId, personaId, turnstileToken } = body.data;
  const rawIp = c.req.header("cf-connecting-ip");
  const ip = await hmac(c.env.SESSION_SECRET, ipKey(rawIp));
  // Even a valid admin key doesn't skip these two checks.
  if ((await take(c.env, `ip:${ip}`, "conversations", LIMIT.conversationsPerIp)) !== "ok")
    return c.json({ error: "too many requests" }, 429);
  if (
    !(await verifyTurnstile(c.env.TURNSTILE_SECRET, turnstileToken, rawIp, (u, i) => fetch(u, i)))
  )
    return c.json({ error: "verification failed" }, 403);
  const db = createDb(c.env);
  const tenant = await db.tenant.findUnique({
    where: { slug: c.req.param("tenant") },
    select: { id: true },
  });
  if (!tenant) return c.json({ error: "unknown tenant" }, 404);
  const tdb = scoped(db, tenant.id);
  // Sandbox: a draft config is admin-only, and only the tenant's own versions.
  if (configVersionId) {
    const key = c.req.header("x-admin-key") ?? "";
    if (!c.env.ADMIN_KEY || !safeEqual(key, c.env.ADMIN_KEY))
      return c.json({ error: "forbidden" }, 403);
    if (!(await tdb.configVersion(configVersionId)))
      return c.json({ error: "unknown config version" }, 404);
  }
  let demoPhone: string | undefined;
  if (personaId) {
    const persona = (await tdb.demoPersonas()).find((p) => p.id === personaId);
    if (!persona) return c.json({ error: "unknown persona" }, 404);
    demoPhone = normalizePhone(persona.phone);
  }
  const { id } = await tdb.createConversation({ channel, configVersionId });
  const token = await signSession(c.env.SESSION_SECRET, {
    id,
    exp: Date.now() + SESSION_TTL_MS,
    ip,
    tenantId: tenant.id,
    demoPhone,
  });
  return c.json({ id, token }, 201);
});

app.get("/conversations/:id/ws", async (c) => {
  const id = c.req.param("id");
  if (!CONVERSATION_ID.test(id)) return c.json({ error: "invalid conversation id" }, 400);
  if (c.req.header("Upgrade") !== "websocket") return c.text("expected websocket", 426);
  // Browsers can't set headers on a WebSocket, so the token rides in the subprotocol list
  // ("mujeeb, <token>"), which keeps it out of URLs and logs.
  const [proto, token] = (c.req.header("Sec-WebSocket-Protocol") ?? "")
    .split(",")
    .map((p) => p.trim());
  const session =
    proto === "mujeeb" && token ? await verifySession(c.env.SESSION_SECRET, token) : null;
  if (!session || session.id !== id) return c.json({ error: "invalid token" }, 401);
  // The DO trusts only these headers: set here after verification, overwriting any client value.
  const req = new Request(c.req.raw);
  req.headers.set("x-conversation-id", id);
  req.headers.set("x-session", JSON.stringify(session));
  const stub = c.env.CONVERSATION.get(c.env.CONVERSATION.idFromName(id));
  return stub.fetch(req);
});

/** Cron sweep: index every pending source; one failure marks that source "error" and moves on. */
async function scheduled(event: ScheduledController, env: Env) {
  const deps = depsFromEnv(env);
  if (event.cron === CRON_RESET) return resetDemo(deps);
  for (const { id: tenantId } of await deps.db.tenant.findMany({ select: { id: true } })) {
    for (const source of await scoped(deps.db, tenantId).pendingSources()) {
      try {
        await indexSource(deps, tenantId, source);
      } catch (err) {
        console.error(`index failed: ${source.title}`, err);
        await deps.db.source.updateMany({
          where: { id: source.id, tenantId },
          data: { status: "error" },
        });
      }
    }
  }
}

export default { fetch: app.fetch, scheduled };
