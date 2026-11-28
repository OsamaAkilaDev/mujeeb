import { createRoute, z } from "@hono/zod-openapi";
import { CustomerId, customerExists, json, newApp, newId, notFound, Ticket } from "../schemas.ts";

const app = newApp();

app.openapi(
  createRoute({
    method: "post",
    path: "/tickets",
    summary: "Open a support ticket",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              customerId: CustomerId,
              category: z.string().min(1).max(50),
              description: z.string().min(1).max(2000),
            }),
          },
        },
      },
    },
    responses: { 201: json(Ticket, "Opened"), 404: notFound },
  }),
  async (c) => {
    const { customerId, category, description } = c.req.valid("json");
    if (!(await customerExists(c.env.DB, customerId)))
      return c.json({ error: "customer not found" }, 404);
    const row = {
      id: newId("t"),
      customerId,
      category,
      description,
      status: "open" as const,
      createdAt: new Date().toISOString(),
    };
    await c.env.DB.prepare(
      "INSERT INTO tickets (id, customer_id, category, description, status, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(row.id, customerId, category, description, row.status, row.createdAt)
      .run();
    return c.json(row, 201);
  },
);

export default app;
