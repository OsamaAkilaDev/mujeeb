import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { expect, test } from "vitest";

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  exports.default.fetch(
    new Request(`https://t${path}`, {
      method,
      headers: { "x-api-key": "test", "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

const balance = async () =>
  ((await (await call("GET", "/customers/c_fatima")).json()) as { balanceAed: number }).balanceAed;

test("seeds an empty database on first request", async () => {
  for (const t of ["credits", "tickets", "appointments", "orders", "bills", "customers"]) {
    await env.DB.prepare(`DELETE FROM ${t}`).run();
  }
  expect(await balance()).toBe(412.5);
});

test("rejects missing api key", async () => {
  expect((await exports.default.fetch(new Request("https://t/customers/c_fatima"))).status).toBe(
    401,
  );
});

test("looks up Fatima by phone", async () => {
  const r = await call("GET", "/customers/lookup?phone=%2B971501234567");
  expect(r.status).toBe(200);
  expect(((await r.json()) as { name: string }).name).toBe("Fatima Al Mansoori");
});

test("credit is idempotent", async () => {
  const before = await balance();
  const body = { customerId: "c_fatima", amountAed: 25, reason: "outage" };
  const a = await call("POST", "/credits", body, { "Idempotency-Key": "k1" });
  const b = await call("POST", "/credits", body, { "Idempotency-Key": "k1" });
  expect(a.status).toBe(201);
  expect(((await a.json()) as { id: string }).id).toBe(((await b.json()) as { id: string }).id);
  expect(await balance()).toBe(before - 25);
});

test("reused Idempotency-Key with a different body is rejected", async () => {
  const before = await balance();
  const key = { "Idempotency-Key": "k-reuse" };
  await call("POST", "/credits", { customerId: "c_fatima", amountAed: 10, reason: "a" }, key);
  const r = await call(
    "POST",
    "/credits",
    { customerId: "c_fatima", amountAed: 50, reason: "a" },
    key,
  );
  expect(r.status).toBe(422);
  expect(await balance()).toBe(before - 10);
});

test.each([-5, 0, "ten", 501, 0.001])("rejects bad credit amount %s", async (amountAed) => {
  const r = await call(
    "POST",
    "/credits",
    { customerId: "c_fatima", amountAed, reason: "x" },
    { "Idempotency-Key": `k-${amountAed}` },
  );
  expect(r.status).toBe(400);
});

test("credit requires an Idempotency-Key", async () => {
  const r = await call("POST", "/credits", { customerId: "c_fatima", amountAed: 5, reason: "x" });
  expect(r.status).toBe(400);
});

test("reset restores seed", async () => {
  // storage is shared across tests in this file, so start from a known state
  await call("POST", "/reset");
  const seed = await balance();
  expect(seed).toBe(412.5);
  await call(
    "POST",
    "/credits",
    { customerId: "c_fatima", amountAed: 10, reason: "x" },
    {
      "Idempotency-Key": "k-reset",
    },
  );
  expect(await balance()).toBe(seed - 10);
  await call("POST", "/reset");
  expect(await balance()).toBe(seed);
});
