import { createRoute, z } from "@hono/zod-openapi";
import { json, newApp, notFound, Order } from "../schemas.ts";

const app = newApp();

app.openapi(
  createRoute({
    method: "get",
    path: "/orders/{id}",
    summary: "Get an order's status",
    request: { params: z.object({ id: z.string().openapi({ example: "o_1001" }) }) },
    responses: { 200: json(Order, "Order"), 404: notFound },
  }),
  async (c) => {
    const row = await c.env.DB.prepare(
      "SELECT id, customer_id AS customerId, type, item, status, eta FROM orders WHERE id = ?",
    )
      .bind(c.req.valid("param").id)
      .first<z.infer<typeof Order>>();
    return row ? c.json(row, 200) : c.json({ error: "order not found" }, 404);
  },
);

export default app;
