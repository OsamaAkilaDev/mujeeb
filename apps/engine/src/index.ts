import { Hono } from "hono";
import { missingEnv } from "./env.ts";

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

export default app;
