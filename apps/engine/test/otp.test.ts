import { env } from "cloudflare:test";
import { createDb } from "@mujeeb/db";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { rimalConfig } from "../../../scripts/configs.ts";
import type { TurnCtx } from "../src/actions/gate.ts";
import { toolsFor } from "../src/actions/gate.ts";
import { parseConfig } from "../src/agent/config.ts";
import { verifyCustomer } from "../src/agent/otp.ts";
import type { Deps } from "../src/deps.ts";

const db = createDb(env);
const phone = "+971501112233";
let tenantId = "";
let customerId = "";
let conversationId = "";
let sent: string[] = [];

const deps: Deps = {
  db,
  embed: async () => [],
  fetch,
  emit: (e) => void (e.type === "otp" && sent.push(e.code as string)),
  chain: () => [],
  waitUntil: () => {},
  env: { TELCO_API_URL: "http://telco.test" },
};
const store = new Map<string, unknown>();
const storage = {
  get: async (k: string) => store.get(k),
  put: async (k: string, v: unknown) => void store.set(k, v),
  delete: async (k: string) => store.delete(k),
} as unknown as DurableObjectStorage;
let ctx: TurnCtx;

beforeAll(async () => {
  tenantId = (
    await db.tenant.create({
      data: { slug: `otp-${crypto.randomUUID().slice(0, 8)}`, name: "Otp" },
    })
  ).id;
  customerId = (
    await db.customer.create({
      data: {
        tenantId,
        name: "Fatima Ali",
        telcoCustomerId: "c_fatima",
      },
    })
  ).id;
  await db.customerIdentity.create({
    data: { tenantId, customerId, channel: "phone", externalId: phone },
  });
});
afterEach(async () => {
  vi.useRealTimers();
  store.clear();
  sent = [];
  conversationId = (await db.conversation.create({ data: { tenantId } })).id;
  ctx = { tenantId, conversationId, config: parseConfig(rimalConfig), storage };
});
afterAll(() => db.tenant.delete({ where: { id: tenantId } }));

// afterEach doesn't run before the first test
beforeAll(async () => {
  conversationId = (await db.conversation.create({ data: { tenantId } })).id;
  ctx = { tenantId, conversationId, config: parseConfig(rimalConfig), storage };
});

test("verifies with the right code", async () => {
  const sentReply = await verifyCustomer(deps, ctx, { phone: "0501112233" });
  expect(sent).toHaveLength(1);
  expect(JSON.stringify(sentReply)).not.toContain(sent[0]);
  const ok = await verifyCustomer(deps, ctx, { code: sent[0] });
  expect(ok.status).toBe("ok");
  expect(ok.message).toContain("Fatima");
  expect(ctx.verifiedCustomer?.telcoCustomerId).toBe("c_fatima");
  const conv = await db.conversation.findUniqueOrThrow({ where: { id: conversationId } });
  expect(conv.customerId).toBe(customerId);
  expect(conv.verifiedAt).not.toBeNull();
  expect(store.has("otp")).toBe(false);
  const audit = await db.actionCall.findMany({ where: { tenantId, conversationId } });
  expect(JSON.stringify(audit)).not.toContain(sent[0]);
  expect(JSON.stringify(audit)).not.toContain("501112233");
});

test("unknown phone gets the same reply and no code", async () => {
  const known = await verifyCustomer(deps, ctx, { phone });
  sent = [];
  const unknown = await verifyCustomer(deps, ctx, { phone: "+971509999999" });
  expect(unknown).toEqual(known);
  expect(sent).toHaveLength(0);
  expect((await verifyCustomer(deps, ctx, { code: "123456" })).status).toBe("refused");
});

test("locks after 3 wrong codes", async () => {
  await verifyCustomer(deps, ctx, { phone });
  const right = sent[0];
  for (let i = 0; i < 3; i++) await verifyCustomer(deps, ctx, { code: "000000" });
  expect((await verifyCustomer(deps, ctx, { code: right })).status).toBe("refused");
  expect((await verifyCustomer(deps, ctx, { phone })).status).toBe("refused");
  expect(ctx.verifiedCustomer).toBeUndefined();
  const conv = await db.conversation.findUniqueOrThrow({ where: { id: conversationId } });
  expect(conv.otpLockedUntil?.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
});

test("expired code is refused", async () => {
  await verifyCustomer(deps, ctx, { phone });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 6 * 60_000);
  const r = await verifyCustomer(deps, ctx, { code: sent[0] });
  expect(r.status).toBe("refused");
  expect(ctx.verifiedCustomer).toBeUndefined();
});

test("parallel wrong codes through the tool cannot beat the attempt limit", async () => {
  await verifyCustomer(deps, ctx, { phone });
  const right = sent[0] as string;
  const run = toolsFor(deps, ctx, []).verify_customer?.execute as (i: unknown) => Promise<unknown>;
  await Promise.all(Array.from({ length: 10 }, (_, i) => `00000${i}`).map((code) => run({ code })));
  expect(((await run({ code: right })) as { status: string }).status).toBe("refused");
  expect(ctx.verifiedCustomer).toBeUndefined();
});

test("audit never holds the raw phone", async () => {
  await verifyCustomer(deps, ctx, { phone: "(050)1112233" });
  const audit = await db.actionCall.findMany({ where: { tenantId, conversationId } });
  expect(JSON.stringify(audit)).not.toContain("1112233");
});

test("Arabic-Indic digits work for phone and code", async () => {
  await verifyCustomer(deps, ctx, { phone: "٠٥٠١١١٢٢٣٣" });
  expect(sent).toHaveLength(1);
  const arabicCode = (sent[0] as string).replace(/\d/g, (d) =>
    String.fromCharCode(0x660 + Number(d)),
  );
  const ok = await verifyCustomer(deps, ctx, { code: arabicCode });
  expect(ok.status).toBe("ok");
});
