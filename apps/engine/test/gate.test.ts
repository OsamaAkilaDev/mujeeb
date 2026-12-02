import { env } from "cloudflare:test";
import { type Action, createDb } from "@mujeeb/db";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { rimalConfig } from "../../../scripts/configs.ts";
import { runAction, type TurnCtx } from "../src/actions/gate.ts";
import { mask } from "../src/actions/mask.ts";
import { parseConfig } from "../src/agent/config.ts";
import type { Deps } from "../src/deps.ts";

const db = createDb(env);
let tenantId = "";
let conversationId = "";
const actions: Record<string, Action> = {};

const fetchSpy = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
  Response.json(
    { id: "t_1", customerId: "c_fatima", status: "open", secret: "x" },
    { status: 201 },
  ),
);
const deps = {
  db,
  embed: async () => [],
  emit: () => {},
  fetch: fetchSpy as unknown as typeof fetch,
  chain: () => [],
  waitUntil: () => {},
  env: { TELCO_API_URL: "http://telco.test", TELCO_API_KEY: "k" },
} satisfies Deps;

const ctx = (verified: boolean): TurnCtx => ({
  tenantId,
  conversationId,
  config: parseConfig(rimalConfig),
  verifiedCustomer: verified ? { id: "x", telcoCustomerId: "c_fatima", name: "Fatima" } : undefined,
  storage: {} as DurableObjectStorage,
});

const calls = () => db.actionCall.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" } });

beforeAll(async () => {
  const tenant = await db.tenant.create({
    data: { slug: `gate-${crypto.randomUUID().slice(0, 8)}`, name: "Gate test" },
  });
  tenantId = tenant.id;
  conversationId = (await db.conversation.create({ data: { tenantId } })).id;
  const base = { tenantId, authEnv: "TELCO_API_KEY", kind: "write" as const, method: "POST" };
  actions.ticket = await db.action.create({
    data: {
      ...base,
      name: "create_ticket",
      description: "Open a ticket",
      urlTemplate: "{base}/tickets",
      inputSchema: {
        type: "object",
        properties: { category: { type: "string" }, description: { type: "string" } },
        required: ["category", "description"],
        additionalProperties: false,
      },
      outputFields: ["id", "status"],
    },
  });
  actions.credit = await db.action.create({
    data: {
      ...base,
      name: "apply_credit",
      description: "Apply a credit",
      urlTemplate: "{base}/credits",
      inputSchema: {
        type: "object",
        properties: { amountAed: { type: "number" }, reason: { type: "string" } },
        required: ["amountAed", "reason"],
        additionalProperties: false,
      },
      outputFields: ["id"],
      approvalField: "amountAed",
      approvalMax: 50,
    },
  });
});

afterAll(async () => {
  if (tenantId) await db.tenant.delete({ where: { id: tenantId } });
});

test("refuses a write before OTP and never calls the telco", async () => {
  fetchSpy.mockClear();
  const r = await runAction(deps, ctx(false), actions.ticket as Action, {
    category: "billing",
    description: "wrong charge",
  });
  expect(r.status).toBe("refused");
  expect(fetchSpy).toHaveBeenCalledTimes(0);
  expect((await calls())[0]?.status).toBe("refused");
});

test("fills customer from the verified customer, ignoring LLM input", async () => {
  fetchSpy.mockClear();
  const r = await runAction(deps, ctx(true), actions.ticket as Action, {
    customerId: "c_ahmed",
    category: "billing",
    description: "wrong charge",
  });
  expect(r).toEqual({ status: "ok", data: { untrusted_data: { id: "t_1", status: "open" } } });
  const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  expect(url).toBe("http://telco.test/tickets");
  expect(JSON.parse(init.body as string)).toEqual({
    category: "billing",
    description: "wrong charge",
    customerId: "c_fatima",
  });
  expect(JSON.stringify(fetchSpy.mock.calls)).not.toContain("c_ahmed");
  expect(new Headers(init.headers).get("idempotency-key")).toMatch(
    new RegExp(`^${conversationId}-`),
  );
});

test("credit over threshold creates an approval, not a telco call", async () => {
  fetchSpy.mockClear();
  const r = await runAction(deps, ctx(true), actions.credit as Action, {
    amountAed: 400,
    reason: "outage",
  });
  expect(r.status).toBe("pending_approval");
  expect(fetchSpy).toHaveBeenCalledTimes(0);
  const [call] = await calls();
  expect(call?.status).toBe("pending_approval");
  const approval = await db.approval.findFirst({ where: { tenantId, actionCallId: call?.id } });
  expect(approval?.status).toBe("pending");
});

test("credits are capped per conversation, not per call", async () => {
  fetchSpy.mockClear();
  const fresh = {
    ...ctx(true),
    conversationId: (await db.conversation.create({ data: { tenantId } })).id,
  };
  const credit = { amountAed: 30, reason: "outage" };
  expect((await runAction(deps, fresh, actions.credit as Action, credit)).status).toBe("ok");
  expect((await runAction(deps, fresh, actions.credit as Action, credit)).status).toBe(
    "pending_approval",
  );
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

test("mask hides phone, email, Emirates ID and card number", () => {
  const masked = mask({
    note: "call +971 50 123 4567 or 0501234567, mail fatima@example.ae",
    ids: ["784-1990-1234567-1", "784199012345671"],
    card: { n: "4111 1111 1111 1111" },
    amountAed: 400,
  });
  expect(masked).toEqual({
    note: "call [phone] or [phone], mail [email]",
    ids: ["[emirates_id]", "[emirates_id]"],
    card: { n: "[card]" },
    amountAed: 400,
  });
});

test("a foreign record reads the same as a missing one", async () => {
  const order = await db.action.create({
    data: {
      tenantId,
      name: "order_status",
      description: "Order status",
      kind: "read",
      method: "GET",
      authEnv: "TELCO_API_KEY",
      urlTemplate: "{base}/orders/{orderId}",
      inputSchema: { type: "object", properties: { orderId: { type: "string" } } },
      outputFields: ["id", "status"],
    },
  });
  const read = async (res: Response) => {
    fetchSpy.mockResolvedValueOnce(res);
    const r = await runAction(deps, ctx(true), order, { orderId: "o_1" });
    return { r: JSON.stringify(r), audit: (await calls())[0] };
  };
  const missing = await read(Response.json({ error: "order not found" }, { status: 404 }));
  const foreign = await read(Response.json({ id: "o_1", customerId: "c_ahmed" }));
  expect(foreign.r).toBe(missing.r);
  expect(foreign.audit).toMatchObject({
    status: "refused",
    reason: "record belongs to another customer",
  });
});
