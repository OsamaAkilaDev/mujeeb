import { createRoute, z } from "@hono/zod-openapi";
import {
  Appointment,
  CustomerId,
  customerExists,
  json,
  newApp,
  newId,
  notFound,
} from "../schemas.ts";

const app = newApp();
const COLS = "id, customer_id AS customerId, type, slot, status";

app.openapi(
  createRoute({
    method: "post",
    path: "/appointments",
    summary: "Book an appointment",
    request: {
      body: {
        content: {
          "application/json": {
            schema: z.object({
              customerId: CustomerId,
              type: z.enum(["fiber_install", "technician"]),
              slot: z.iso.datetime().openapi({ example: "2026-12-03T09:00:00Z" }),
            }),
          },
        },
      },
    },
    responses: { 201: json(Appointment, "Booked"), 404: notFound },
  }),
  async (c) => {
    const { customerId, type, slot } = c.req.valid("json");
    if (!(await customerExists(c.env.DB, customerId)))
      return c.json({ error: "customer not found" }, 404);
    const row = { id: newId("ap"), customerId, type, slot, status: "booked" as const };
    await c.env.DB.prepare(
      "INSERT INTO appointments (id, customer_id, type, slot, status) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(row.id, customerId, type, slot, row.status)
      .run();
    return c.json(row, 201);
  },
);

app.openapi(
  createRoute({
    method: "patch",
    path: "/appointments/{id}",
    summary: "Reschedule an appointment",
    request: {
      params: z.object({ id: z.string() }),
      body: { content: { "application/json": { schema: z.object({ slot: z.iso.datetime() }) } } },
    },
    responses: { 200: json(Appointment, "Rescheduled"), 404: notFound },
  }),
  async (c) => {
    const row = await c.env.DB.prepare(
      `UPDATE appointments SET slot = ? WHERE id = ? RETURNING ${COLS}`,
    )
      .bind(c.req.valid("json").slot, c.req.valid("param").id)
      .first<z.infer<typeof Appointment>>();
    return row ? c.json(row, 200) : c.json({ error: "appointment not found" }, 404);
  },
);

export default app;
