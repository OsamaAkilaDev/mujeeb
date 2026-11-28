import { OpenAPIHono, z } from "@hono/zod-openapi";

export const newApp = () => new OpenAPIHono<{ Bindings: Env }>();

export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`;

export const ErrorBody = z.object({ error: z.string() }).openapi("Error");
export const notFound = {
  content: { "application/json": { schema: ErrorBody } },
  description: "Not found",
};
export const json = <T extends z.ZodType>(schema: T, description: string) => ({
  content: { "application/json": { schema } },
  description,
});

export const CustomerId = z.string().openapi({ example: "c_fatima" });

export const Customer = z
  .object({
    id: CustomerId,
    name: z.string(),
    phone: z.string().openapi({ example: "+971501234567" }),
    email: z.string(),
    language: z.enum(["ar", "en"]),
    emirate: z.string(),
    area: z.string(),
    plan: z.string(),
    planType: z.enum(["postpaid", "prepaid", "fiber"]),
    balanceAed: z.number().openapi({ description: "Amount owed in AED; credits reduce it" }),
  })
  .openapi("Customer");

export const CUSTOMER_COLS =
  "id, name, phone, email, language, emirate, area, plan, plan_type AS planType, balance_aed AS balanceAed";

export const Bill = z
  .object({
    id: z.string(),
    customerId: CustomerId,
    period: z.string().openapi({ example: "2026-11" }),
    amountAed: z.number(),
    status: z.enum(["paid", "unpaid"]),
    dueDate: z.string(),
  })
  .openapi("Bill");

export const Order = z
  .object({
    id: z.string(),
    customerId: CustomerId,
    type: z.enum(["sim", "device", "fiber"]),
    item: z.string(),
    status: z.enum(["processing", "shipped", "delivered", "scheduled"]),
    eta: z.string().nullable(),
  })
  .openapi("Order");

export const Outage = z
  .object({
    id: z.string(),
    emirate: z.string(),
    area: z.string(),
    service: z.enum(["fiber", "mobile"]),
    status: z.enum(["active", "resolved"]),
    startedAt: z.string(),
    eta: z.string().nullable(),
    description: z.string(),
  })
  .openapi("Outage");

export const Appointment = z
  .object({
    id: z.string(),
    customerId: CustomerId,
    type: z.enum(["fiber_install", "technician"]),
    slot: z.string(),
    status: z.enum(["booked", "cancelled"]),
  })
  .openapi("Appointment");

export const Ticket = z
  .object({
    id: z.string(),
    customerId: CustomerId,
    category: z.string(),
    description: z.string(),
    status: z.enum(["open", "resolved"]),
    createdAt: z.string(),
  })
  .openapi("Ticket");

export const Credit = z
  .object({
    id: z.string(),
    customerId: CustomerId,
    amountAed: z.number(),
    reason: z.string(),
    createdAt: z.string(),
  })
  .openapi("Credit");

export const customerExists = async (db: D1Database, id: string) =>
  (await db.prepare("SELECT 1 FROM customers WHERE id = ?").bind(id).first()) !== null;
