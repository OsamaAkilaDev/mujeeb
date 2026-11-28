import type { MiddlewareHandler } from "hono";

const enc = new TextEncoder();

/** x-api-key check with a constant-time compare. */
export const requireApiKey: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const given = enc.encode(c.req.header("x-api-key") ?? "");
  const expected = enc.encode(c.env.TELCO_API_KEY);
  const ok =
    expected.byteLength > 0 &&
    given.byteLength === expected.byteLength &&
    crypto.subtle.timingSafeEqual(given, expected);
  if (!ok) return c.json({ error: "unauthorized" }, 401);
  await next();
};
