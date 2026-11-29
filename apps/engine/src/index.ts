import { scoped } from "@mujeeb/db";
import { Hono } from "hono";
import { depsFromEnv } from "./deps.ts";
import { missingEnv } from "./env.ts";
import { indexSource } from "./knowledge/ingest.ts";

export { ConversationDO } from "./conversation-do.ts";

const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => {
  const missing = missingEnv(c.env);
  if (missing.length) return c.json({ ok: false, missing }, 503);
  return c.json({ ok: true });
});

app.get("/conversations/:id/ws", async (c) => {
  const id = c.req.param("id");
  if (!CONVERSATION_ID.test(id)) return c.json({ error: "invalid conversation id" }, 400);
  if (c.req.header("Upgrade") !== "websocket") return c.text("expected websocket", 426);
  const stub = c.env.CONVERSATION.get(c.env.CONVERSATION.idFromName(id));
  return stub.fetch(c.req.raw);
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
        await deps.db.source.update({ where: { id: source.id }, data: { status: "error" } });
      }
    }
  }
}

export default { fetch: app.fetch, scheduled };
