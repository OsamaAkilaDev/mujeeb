import { createRoute, z } from "@hono/zod-openapi";
import { json, newApp, Outage } from "../schemas.ts";

const app = newApp();

app.openapi(
  createRoute({
    method: "get",
    path: "/outages",
    summary: "List active outages, optionally for one area",
    request: { query: z.object({ area: z.string().optional().openapi({ example: "Al Barsha" }) }) },
    responses: { 200: json(z.array(Outage), "Active outages") },
  }),
  async (c) => {
    const { area } = c.req.valid("query");
    const { results } = await c.env.DB.prepare(
      "SELECT id, emirate, area, service, status, started_at AS startedAt, eta, description FROM outages WHERE status = 'active' AND (?1 IS NULL OR area = ?1 COLLATE NOCASE)",
    )
      .bind(area ?? null)
      .all<z.infer<typeof Outage>>();
    return c.json(results, 200);
  },
);

export default app;
