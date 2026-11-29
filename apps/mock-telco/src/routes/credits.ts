import { createRoute, z } from "@hono/zod-openapi";
import {
  Credit,
  CustomerId,
  customerExists,
  ErrorBody,
  json,
  newApp,
  newId,
  notFound,
} from "../schemas.ts";

const app = newApp();
const MAX_CREDIT_AED = 500;

app.openapi(
  createRoute({
    method: "post",
    path: "/credits",
    summary: "Apply a credit to a customer's balance (idempotent)",
    request: {
      headers: z.object({
        "idempotency-key": z.string().min(1).max(100).openapi({ example: "conv_123-credit-1" }),
      }),
      body: {
        content: {
          "application/json": {
            schema: z.object({
              customerId: CustomerId,
              amountAed: z.number().positive().max(MAX_CREDIT_AED).multipleOf(0.01),
              reason: z.string().min(1).max(200),
            }),
          },
        },
      },
    },
    responses: {
      201: json(Credit, "Applied (or the original result for a repeated key)"),
      404: notFound,
      422: json(ErrorBody, "Idempotency-Key reused with a different body"),
    },
  }),
  async (c) => {
    const key = c.req.valid("header")["idempotency-key"];
    const db = c.env.DB;
    const replay = async () => {
      const prior = await db
        .prepare("SELECT response FROM idempotency WHERE key = ?")
        .bind(key)
        .first<{ response: string }>();
      return prior ? (JSON.parse(prior.response) as z.infer<typeof Credit>) : null;
    };

    const { customerId, amountAed, reason } = c.req.valid("json");
    // A key replays only the request it was first used for; anything else is a caller bug.
    const answer = (p: z.infer<typeof Credit>) =>
      p.customerId === customerId && p.amountAed === amountAed && p.reason === reason
        ? c.json(p, 201)
        : c.json({ error: "Idempotency-Key reused with a different body" }, 422);

    const prior = await replay();
    if (prior) return answer(prior);

    if (!(await customerExists(db, customerId)))
      return c.json({ error: "customer not found" }, 404);

    const credit = {
      id: newId("cr"),
      customerId,
      amountAed,
      reason,
      createdAt: new Date().toISOString(),
    };
    try {
      // One transaction; the idempotency insert goes first so a concurrent duplicate aborts the whole batch.
      await db.batch([
        db
          .prepare("INSERT INTO idempotency (key, response) VALUES (?, ?)")
          .bind(key, JSON.stringify(credit)),
        db
          .prepare(
            "INSERT INTO credits (id, customer_id, amount_aed, reason, created_at) VALUES (?, ?, ?, ?, ?)",
          )
          .bind(credit.id, customerId, amountAed, reason, credit.createdAt),
        db
          .prepare("UPDATE customers SET balance_aed = balance_aed - ? WHERE id = ?")
          .bind(amountAed, customerId),
      ]);
    } catch (err) {
      const raced = await replay();
      if (raced) return answer(raced);
      throw err;
    }
    return c.json(credit, 201);
  },
);

export default app;
