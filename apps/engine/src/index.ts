import { createDb, scoped } from "@mujeeb/db";
import { Hono } from "hono";
import { z } from "zod";
import { depsFromEnv } from "./deps.ts";
import { missingEnv } from "./env.ts";
import { indexSource } from "./knowledge/ingest.ts";

export { ConversationDO } from "./conversation-do.ts";

const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const enc = (s: string) => new TextEncoder().encode(s);

/** base64url(HMAC-SHA256(secret, conversationId)): the socket token for one conversation. */
async function sign(secret: string, id: string) {
  if (!secret) throw new Error("SESSION_SECRET is not set");
  const key = await crypto.subtle.importKey(
    "raw",
    enc(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc(id)));
  return btoa(String.fromCharCode(...mac))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

const safeEqual = (a: string, b: string) => {
  const x = enc(a);
  const y = enc(b);
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
};

const CreateConversation = z.object({
  channel: z.literal("web"),
  configVersionId: z.string().min(1).max(64).optional(),
});

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => {
  const missing = missingEnv(c.env);
  if (missing.length) return c.json({ ok: false, missing }, 503);
  return c.json({ ok: true });
});

app.post("/v1/:tenant/conversations", async (c) => {
  const body = CreateConversation.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid body" }, 400);
  const { channel, configVersionId } = body.data;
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
  const { id } = await tdb.createConversation({ channel, configVersionId });
  return c.json({ id, token: await sign(c.env.SESSION_SECRET, id) }, 201);
});

app.get("/conversations/:id/ws", async (c) => {
  const id = c.req.param("id");
  if (!CONVERSATION_ID.test(id)) return c.json({ error: "invalid conversation id" }, 400);
  const token = c.req.query("token") ?? "";
  if (!safeEqual(token, await sign(c.env.SESSION_SECRET, id)))
    return c.json({ error: "invalid token" }, 401);
  if (c.req.header("Upgrade") !== "websocket") return c.text("expected websocket", 426);
  // The DO learns its conversation only from this header, set after the token check.
  const req = new Request(c.req.raw);
  req.headers.set("x-conversation-id", id);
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
