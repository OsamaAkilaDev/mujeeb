import { createDb, scoped } from "@mujeeb/db";
import { Hono } from "hono";
import { z } from "zod";
import { parseConfig } from "./agent/config.ts";
import { normalizePhone } from "./agent/otp.ts";
import { depsFromEnv } from "./deps.ts";
import { missingEnv } from "./env.ts";
import { indexSource } from "./knowledge/ingest.ts";
import { hmac, SESSION_TTL_MS, signSession, verifySession } from "./token.ts";

export { ConversationDO } from "./conversation-do.ts";

const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const enc = (s: string) => new TextEncoder().encode(s);

/** IPv6 is cut to its /64 so one visitor can't mint addresses to dodge a per-IP limit. */
function ipKey(ip: string | undefined) {
  if (!ip) return "local";
  if (!ip.includes(":")) return ip;
  const [head = "", tail = ""] = ip.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = ip.includes("::") ? [...h, ...Array(8 - h.length - t.length).fill("0"), ...t] : h;
  return groups.slice(0, 4).join(":");
}

const safeEqual = (a: string, b: string) => {
  const x = enc(a);
  const y = enc(b);
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
};

const CreateConversation = z.object({
  channel: z.literal("web"),
  configVersionId: z.string().min(1).max(64).optional(),
  personaId: z.string().min(1).max(64).optional(),
});

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => {
  const missing = missingEnv(c.env);
  if (missing.length) return c.json({ ok: false, missing }, 503);
  return c.json({ ok: true });
});

app.get("/v1/:tenant", async (c) => {
  const db = createDb(c.env);
  const tenant = await db.tenant.findUnique({
    where: { slug: c.req.param("tenant") },
    select: { id: true, name: true },
  });
  const row = tenant && (await scoped(db, tenant.id).publishedConfig());
  if (!tenant || !row) return c.json({ error: "unknown tenant" }, 404);
  const { persona } = parseConfig(row.config);
  return c.json({
    name: tenant.name,
    agentName: persona.name,
    disclosure: persona.disclosure,
    personas: await scoped(db, tenant.id).demoPersonas(),
  });
});

app.post("/v1/:tenant/conversations", async (c) => {
  const body = CreateConversation.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid body" }, 400);
  const { channel, configVersionId, personaId } = body.data;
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
  const secret = c.env.SESSION_SECRET;
  const token = await signSession(secret, {
    id,
    exp: Date.now() + SESSION_TTL_MS,
    ip: await hmac(secret, ipKey(c.req.header("cf-connecting-ip"))),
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
async function scheduled(_event: ScheduledController, env: Env) {
  const deps = depsFromEnv(env);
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
