import { createRoute, z } from "@hono/zod-openapi";
import { CUSTOMER_COLS, Customer, json, newApp, notFound } from "../schemas.ts";

const app = newApp();

app.openapi(
  createRoute({
    method: "get",
    path: "/customers/lookup",
    summary: "Find a customer by phone number",
    request: { query: z.object({ phone: z.string().openapi({ example: "+971501234567" }) }) },
    responses: { 200: json(Customer, "Customer"), 404: notFound },
  }),
  async (c) => {
    const row = await c.env.DB.prepare(`SELECT ${CUSTOMER_COLS} FROM customers WHERE phone = ?`)
      .bind(c.req.valid("query").phone)
      .first<z.infer<typeof Customer>>();
    return row ? c.json(row, 200) : c.json({ error: "customer not found" }, 404);
  },
);

app.openapi(
  createRoute({
    method: "get",
    path: "/customers/{id}",
    summary: "Get a customer's account, plan and balance",
    request: { params: z.object({ id: z.string() }) },
    responses: { 200: json(Customer, "Customer"), 404: notFound },
  }),
  async (c) => {
    const row = await c.env.DB.prepare(`SELECT ${CUSTOMER_COLS} FROM customers WHERE id = ?`)
      .bind(c.req.valid("param").id)
      .first<z.infer<typeof Customer>>();
    return row ? c.json(row, 200) : c.json({ error: "customer not found" }, 404);
  },
);

export default app;
