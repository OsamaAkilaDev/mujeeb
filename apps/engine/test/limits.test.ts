import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { createDb } from "@mujeeb/db";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { ConversationDO } from "../src/conversation-do.ts";
import { signSession } from "../src/token.ts";
import { verifyTurnstile } from "../src/turnstile.ts";
import { ipKey } from "../src/util.ts";

const PASS = "1x0000000000000000000000000000000AA";
const FAIL = "2x0000000000000000000000000000000AA";
const db = createDb(env);
const slug = `t-${crypto.randomUUID().slice(0, 8)}`;
let tenantId = "";
beforeAll(async () => {
  tenantId = (await db.tenant.create({ data: { slug, name: "Limits Test" } })).id;
});
afterAll(() => db.tenant.deleteMany({ where: { slug } }));

// Stand-in for Cloudflare's siteverify: Cloudflare's documented test secrets pass (1x) or fail (2x).
const siteverify = async (_url: unknown, init?: RequestInit) => {
  const secret = new URLSearchParams(String(init?.body)).get("secret") ?? "";
  return Response.json({ success: secret.startsWith("1x") });
};

const rand = () => crypto.randomUUID();

test("take allows the limit, refuses the next, and resets in the next window", async () => {
  const stub = env.LIMITS.get(env.LIMITS.idFromName(`ip:${rand()}`));
  expect([
    await stub.take("b", 2, 200),
    await stub.take("b", 2, 200),
    await stub.take("b", 2, 200),
  ]).toEqual([true, true, false]);
  await new Promise((r) => setTimeout(r, 250));
  expect(await stub.take("b", 2, 200)).toBe(true);
});

test("verifyTurnstile fails closed on a network error", async () => {
  expect(await verifyTurnstile(PASS, "t", undefined, siteverify as typeof fetch)).toBe(true);
  expect(await verifyTurnstile(FAIL, "t", undefined, siteverify as typeof fetch)).toBe(false);
  const down = (async () => {
    throw new Error("down");
  }) as typeof fetch;
  expect(await verifyTurnstile(PASS, "t", undefined, down)).toBe(false);
});

test("ipKey: compressed IPv6 to its /64, IPv4-mapped to the IPv4, IPv4 as is", () => {
  expect(ipKey("2001:DB8::1")).toBe("2001:db8:0:0");
  expect(ipKey("2001:0db8:0:0:5:6:7:8")).toBe("2001:db8:0:0");
  expect(ipKey("::ffff:1.2.3.4")).toBe("1.2.3.4");
  expect(ipKey("::ffff:102:304")).toBe("1.2.3.4");
  expect(ipKey("1.2.3.4")).toBe("1.2.3.4");
});

test("a failed Turnstile check creates no conversation; the IP limit comes first", async () => {
  const real = globalThis.fetch;
  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(((u: never, i?: RequestInit) =>
      String(u).includes("challenges.cloudflare.com") ? siteverify(u, i) : real(u, i)) as never);
  const create = (ip: string, turnstileToken = "tok") =>
    exports.default.fetch(
      new Request(`https://e/v1/${slug}/conversations`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({ channel: "web", turnstileToken }),
      }),
    );
  const count = () => db.conversation.count({ where: { tenantId } });
  try {
    const ip = `9.9.9.${Math.floor(Math.random() * 200)}`;
    const original = env.TURNSTILE_SECRET;
    env.TURNSTILE_SECRET = FAIL;
    expect((await create(ip)).status).toBe(403);
    expect(await count()).toBe(0);
    env.TURNSTILE_SECRET = original;
    expect((await create(ip)).status).toBe(201);
    expect(await count()).toBe(1);
    expect(
      (
        await exports.default.fetch(
          new Request(`https://e/v1/${slug}/conversations`, {
            method: "POST",
            body: JSON.stringify({ channel: "web" }),
          }),
        )
      ).status,
    ).toBe(400);
    // 10 per hour: 2 used above, 8 more pass, the next is 429 (before Turnstile is asked)
    for (let i = 0; i < 8; i++) expect((await create(ip)).status).toBe(201);
    expect((await create(ip)).status).toBe(429);
  } finally {
    spy.mockRestore();
  }
});

const connect = async (run: ConversationDO["runTurn"], tenant = rand()) => {
  const id = rand();
  const token = await signSession(env.SESSION_SECRET, {
    id,
    exp: Date.now() + 1e6,
    ip: rand(),
    tenantId: tenant,
  });
  const stub = env.CONVERSATION.get(env.CONVERSATION.idFromName(id));
  await runInDurableObject(stub, (i: ConversationDO) => {
    i.runTurn = run;
  });
  const res = await exports.default.fetch(
    new Request(`https://e/conversations/${id}/ws?role=chat`, {
      headers: { Upgrade: "websocket", "sec-websocket-protocol": `mujeeb, ${token}` },
    }),
  );
  const s = res.webSocket;
  if (!s) throw new Error("no websocket");
  s.accept();
  const got: { type: string; code?: string }[] = [];
  s.addEventListener("message", (e) => got.push(JSON.parse(e.data as string)));
  const send = (text: string) => s.send(JSON.stringify({ type: "message", text }));
  return { got, send };
};
const until = async (f: () => boolean) => {
  for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20));
};

test("over budget: the client gets busy and the turn never runs", async () => {
  const tenant = rand();
  const stub = env.LIMITS.get(env.LIMITS.idFromName(`tenant:${tenant}`));
  await Promise.all(Array.from({ length: 80 }, () => stub.take("turns", 80, 86_400_000)));
  let calls = 0;
  const c = await connect(async () => {
    calls++;
  }, tenant);
  c.send("hi");
  await until(() => c.got.length > 0);
  expect(c.got).toEqual([{ type: "busy" }]);
  expect(calls).toBe(0);
});

test("a third waiting message is refused with slow_down", async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const ran: string[] = [];
  const c = await connect(async (_d, _c, text) => {
    ran.push(text);
    await gate;
  });
  for (const t of ["a", "b", "c", "d"]) c.send(t);
  await until(() => c.got.length > 0);
  expect(c.got).toEqual([{ type: "error", code: "slow_down" }]);
  release();
  await until(() => ran.length === 3);
  expect(ran).toEqual(["a", "b", "c"]);
});
