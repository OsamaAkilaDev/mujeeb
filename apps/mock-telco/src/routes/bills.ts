import { createRoute, z } from "@hono/zod-openapi";
import { Bill, customerExists, json, newApp, notFound } from "../schemas.ts";

const app = newApp();

app.openapi(
  createRoute({
    method: "get",
    path: "/customers/{id}/bills",
    summary: "List a customer's bills, newest first",
    request: { params: z.object({ id: z.string() }) },
    responses: { 200: json(z.array(Bill), "Bills"), 404: notFound },
  }),
  async (c) => {
    const { id } = c.req.valid("param");
    if (!(await customerExists(c.env.DB, id))) return c.json({ error: "customer not found" }, 404);
    const { results } = await c.env.DB.prepare(
      "SELECT id, customer_id AS customerId, period, amount_aed AS amountAed, status, due_date AS dueDate FROM bills WHERE customer_id = ? ORDER BY period DESC",
    )
      .bind(id)
      .all<z.infer<typeof Bill>>();
    return c.json(results, 200);
  },
);

export default app;
