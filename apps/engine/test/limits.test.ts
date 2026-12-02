import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { createDb } from "@mujeeb/db";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { ConversationDO } from "../src/conversation-do.ts";
import { LIMIT } from "../src/limits.ts";
import { signSession } from "../src/token.ts";
import { verifyTurnstile } from "../src/turnstile.ts";
import { ipKey } from "../src/util.ts";
import { siteverify } from "./turnstile-stub.ts";

const PASS = "1x0000000000000000000000000000000AA";
const FAIL = "2x0000000000000000000000000000000AA";
const db = createDb(env);
const slug = `t-${crypto.randomUUID().slice(0, 8)}`;
let tenantId = "";
beforeAll(async () => {
  tenantId = (await db.tenant.create({ data: { slug, name: "Limits Test" } })).id;
});
afterAll(() => db.tenant.deleteMany({ where: { slug } }));

const KEY = `gsk_${"a1B2".repeat(10)}`;
const rand = () => crypto.randomUUID();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const limitsOf = (name: string) => env.LIMITS.get(env.LIMITS.idFromName(name));
const fill = (
  name: string,
  bucket: string,
  { limit, windowMs }: { limit: number; windowMs: number },
) => Promise.all(Array.from({ length: limit }, () => limitsOf(name).take(bucket, limit, windowMs)));

/** The daily budget is one object for everyone, so a test that spends it gives it back. */
const resetShared = () =>
  runInDurableObject(limitsOf("shared"), (_i, state) => state.storage.deleteAll());

test("take allows the limit, refuses the next, and resets in the next window", async () => {
  const stub = limitsOf(`ip:${rand()}`);
  await sleep(205 - (Date.now() % 200)); // start of a 200 ms window, so the 3 takes share it
  expect([
    await stub.take("b", 2, 200),
    await stub.take("b", 2, 200),
    await stub.take("b", 2, 200),
  ]).toEqual([true, true, false]);
  await sleep(200);
  expect(await stub.take("b", 2, 200)).toBe(true);
});

test("the alarm keeps a counter in use, drops the idle one and then all storage", async () => {
  const stub = limitsOf(`ip:${rand()}`);
  await stub.take("old", 5, 60_000);
  await stub.take("live", 5, 60_000);
  await runInDurableObject(stub, async (i, state) => {
    state.storage.sql.exec("UPDATE counters SET used = 0 WHERE bucket = 'old'");
    await i.alarm();
    expect(state.storage.sql.exec("SELECT bucket FROM counters").toArray()).toEqual([
      { bucket: "live" },
    ]);
    state.storage.sql.exec("UPDATE counters SET used = 0");
    await i.alarm();
    expect(() => state.storage.sql.exec("SELECT * FROM counters").toArray()).toThrow();
  });
  expect(await stub.take("live", 5, 60_000)).toBe(true); // the live instance recreates its table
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
  const create = (ip: string) =>
    exports.default.fetch(
      new Request(`https://e/v1/${slug}/conversations`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({ channel: "web", turnstileToken: "tok" }),
      }),
    );
  const count = () => db.conversation.count({ where: { tenantId } });
  const ip = `9.9.9.${Math.floor(Math.random() * 200)}`;
  try {
    env.TURNSTILE_SECRET = FAIL;
    expect((await create(ip)).status).toBe(403);
    expect(await count()).toBe(0);
    env.TURNSTILE_SECRET = PASS;
    expect((await create(ip)).status).toBe(201);
    expect(await count()).toBe(1);
    const noToken = await exports.default.fetch(
      new Request(`https://e/v1/${slug}/conversations`, {
        method: "POST",
        body: JSON.stringify({ channel: "web" }),
      }),
    );
    expect(noToken.status).toBe(400);
    // 10 per hour: 2 used above, 8 more pass, then 429 even though Turnstile would also fail
    for (let i = 0; i < 8; i++) expect((await create(ip)).status).toBe(201);
    env.TURNSTILE_SECRET = FAIL;
    expect((await create(ip)).status).toBe(429);
  } finally {
    env.TURNSTILE_SECRET = PASS;
  }
});

type Event = { type: string; code?: string };
const newSession = async (
  demoPhone?: string,
  tenant = rand(),
  ip = rand(),
  exp = Date.now() + 1e6,
) => {
  const id = rand();
  const token = await signSession(env.SESSION_SECRET, {
    id,
    exp,
    ip,
    tenantId: tenant,
    demoPhone,
  });
  return { id, token };
};
const connect = async (
  s: { id: string; token: string },
  role = "chat",
  run?: ConversationDO["runTurn"],
) => {
  if (run)
    await runInDurableObject(
      env.CONVERSATION.get(env.CONVERSATION.idFromName(s.id)),
      (i: ConversationDO) => {
        i.runTurn = run;
        // these sessions have no conversation row
        i.history = async () => ({ type: "history", status: "bot", messages: [] });
      },
    );
  const res = await exports.default.fetch(
    new Request(`https://e/conversations/${s.id}/ws?role=${role}`, {
      headers: { Upgrade: "websocket", "sec-websocket-protocol": `mujeeb, ${s.token}` },
    }),
  );
  const socket = res.webSocket;
  if (!socket) throw new Error("no websocket");
  socket.accept();
  const got: Event[] = [];
  const closed: { code?: number; reason?: string } = {};
  socket.addEventListener("close", ({ code, reason }) => Object.assign(closed, { code, reason }));
  socket.addEventListener("message", (e) => {
    const ev = JSON.parse(e.data as string);
    if (ev.type !== "history") got.push(ev);
  });
  return {
    got,
    closed,
    socket,
    send: (text: string, groqKey?: string) =>
      socket.send(JSON.stringify({ type: "message", text, groqKey })),
  };
};
const until = async (f: () => boolean) => {
  for (let i = 0; i < 100 && !f(); i++) await sleep(20);
};
/** A turn that counts its runs. */
const counting = () => {
  const ran: string[] = [];
  return {
    ran,
    run: (async (_d: unknown, _c: unknown, text: string) =>
      void ran.push(text)) as ConversationDO["runTurn"],
  };
};

test("over the per-minute IP limit: slow_down, and the shared budget is untouched", async () => {
  await resetShared();
  const ip = rand();
  await fill(`ip:${ip}`, "turns", LIMIT.turnsPerIp);
  const t = counting();
  const c = await connect(await newSession(undefined, rand(), ip), "chat", t.run);
  c.send("hi");
  await until(() => c.got.length > 0);
  expect(c.got).toEqual([{ type: "error", code: "slow_down" }]);
  expect(t.ran).toEqual([]);
  // a refused message never reached the shared check: its first take still succeeds at limit 1
  expect(await limitsOf("shared").take("turns", 1, 86_400_000)).toBe(true);
});

test("over the daily IP limit: busy", async () => {
  const ip = rand();
  await fill(`ip:${ip}`, "turns-day", LIMIT.turnsPerIpDay);
  const t = counting();
  const c = await connect(await newSession(undefined, rand(), ip), "chat", t.run);
  c.send("hi");
  await until(() => c.got.length > 0);
  expect(c.got).toEqual([{ type: "busy" }]);
  expect(t.ran).toEqual([]);
});

test("over the shared budget: every tenant gets busy and no turn runs", async () => {
  await resetShared();
  const { limit, windowMs } = LIMIT.turnsShared;
  await fill("shared", "turns", { limit: limit - 1, windowMs });
  try {
    const t = counting();
    const a = await connect(await newSession(), "chat", t.run); // each session is a new tenant and IP
    a.send("last one");
    await until(() => t.ran.length > 0);
    const b = await connect(await newSession(), "chat", t.run);
    b.send("hi");
    await until(() => b.got.length > 0);
    expect(b.got).toEqual([{ type: "busy" }]);
    expect(t.ran).toEqual(["last one"]);
  } finally {
    await resetShared();
  }
});

test.each([
  ["IP", LIMIT.turnsPerIpDay.tokens],
  ["shared", LIMIT.turnsShared.tokens],
])("a turn's tokens count towards the %s cap, and the next turn gets busy", async (what, cap) => {
  await resetShared();
  const ip = rand();
  const from = () => newSession(undefined, rand(), what === "IP" ? ip : rand());
  try {
    // after the first turn one token is left, so the second still runs and passes the cap
    for (const n of [cap - 1, 1]) {
      const a = await connect(await from(), "chat", (async (deps) => {
        deps.spent?.(n);
        deps.emit({ type: "done" });
      }) as ConversationDO["runTurn"]);
      a.send("hi");
      await until(() => a.got.length > 0);
      expect(a.got).toEqual([{ type: "done" }]);
      await sleep(100); // counted after the turn
    }
    const t = counting();
    const b = await connect(await from(), "chat", t.run);
    b.send("hi");
    await until(() => b.got.length > 0);
    expect(b.got).toEqual([{ type: "busy" }]);
    expect(t.ran).toEqual([]);
    b.send("hi", KEY); // the visitor's own key has no token cap
    await until(() => t.ran.length > 0);
    expect(t.ran).toEqual(["hi"]);
  } finally {
    await resetShared();
  }
});

test("a token counter that can't be written doesn't fail the turn", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  const s = await newSession();
  const c = await connect(s, "chat", (async (deps) => {
    deps.spent?.(1n as never); // adding it to a number throws
    deps.emit({ type: "done" });
  }) as ConversationDO["runTurn"]);
  c.send("hi");
  await until(() => c.got.length > 0 && logged.mock.calls.length > 0);
  await sleep(100);
  expect(c.got).toEqual([{ type: "done" }]);
  expect(logged).toHaveBeenCalled();
  logged.mockRestore();
});

test("a third waiting message is refused with slow_down, only to its sender; the slot frees after", async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const ran: string[] = [];
  const s = await newSession();
  const c = await connect(s, "chat", async (_d, _c, text) => {
    ran.push(text);
    await gate;
  });
  const bystander = await connect(s);
  for (const t of ["a", "b", "c", "d"]) c.send(t);
  await until(() => c.got.length > 0);
  expect(c.got).toEqual([{ type: "error", code: "slow_down" }]);
  release();
  await until(() => ran.length === 3);
  expect(ran).toEqual(["a", "b", "c"]);
  await sleep(50);
  c.send("e"); // the queue drained, so the slot is free again
  await until(() => ran.length === 4);
  expect(ran).toEqual(["a", "b", "c", "e"]);
  expect(bystander.got).toEqual([]);
});

test("a waiting message refused after its sender reconnected still reaches the new socket", async () => {
  const ip = rand();
  const s = await newSession(undefined, rand(), ip);
  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const old = await connect(s, "chat", (() => gate) as ConversationDO["runTurn"]);
  old.send("running");
  old.socket.send(JSON.stringify({ type: "message", text: "waiting", nonce: "n2" }));
  await sleep(300);
  const back = await connect(s); // its history lists n2 as waiting
  await sleep(300);
  await fill(`ip:${ip}`, "turns", LIMIT.turnsPerIp).catch(() => {});
  release();
  await until(() => back.got.length > 0);
  expect(back.got).toEqual([{ type: "error", code: "slow_down", nonce: "n2", relayed: true }]);
});

test("a message on a phone socket is refused as invalid", async () => {
  const t = counting();
  const s = await newSession("+971501234567");
  const phone = await connect(s, "phone", t.run);
  phone.send("hi");
  await until(() => phone.got.length > 0);
  expect(phone.got).toEqual([{ type: "error", code: "invalid_message" }]);
  expect(t.ran).toEqual([]);
});

test("a turn on the visitor's own key keeps the per-minute IP limit", async () => {
  const ip = rand();
  await fill(`ip:${ip}`, "turns", LIMIT.turnsPerIp);
  const t = counting();
  const c = await connect(await newSession(undefined, rand(), ip), "chat", t.run);
  c.send("hi", KEY);
  await until(() => c.got.length > 0);
  expect(c.got).toEqual([{ type: "error", code: "slow_down" }]);
  expect(t.ran).toEqual([]);
});

test("keyed turns have their own daily IP limit; a key in the text is redacted", async () => {
  const ip = rand();
  const { limit, windowMs } = LIMIT.keyedTurnsPerIpDay;
  await fill(`ip:${ip}`, "keyed-day", { limit: limit - 1, windowMs });
  // filling the shared-key day proves the keyed turn doesn't use it
  await fill(`ip:${ip}`, "turns-day", LIMIT.turnsPerIpDay);
  const t = counting();
  const c = await connect(await newSession(undefined, rand(), ip), "chat", t.run);
  c.send(`use ${KEY} please`, KEY);
  await until(() => t.ran.length > 0);
  expect(t.ran).toEqual(["use [groq_key] please"]);
  c.send("again", KEY);
  await until(() => c.got.length > 0);
  expect(c.got).toEqual([{ type: "busy" }]);
  expect(t.ran).toHaveLength(1);
});

test("a socket is closed after 20 refused frames in a minute, and then ignored", async () => {
  const t = counting();
  const c = await connect(await newSession(), "chat", t.run);
  for (let i = 0; i < 10; i++) c.send(""); // invalid_message
  for (let i = 0; i < 9; i++) c.send("hi", "gsk_short"); // key_rejected
  await until(() => c.got.length === 19);
  await sleep(50);
  expect(c.closed.code).toBeUndefined();
  c.send("");
  c.send("after the 20th");
  await until(() => c.closed.code !== undefined);
  expect(c.closed.code).toBe(1008);
  expect(c.got).toHaveLength(20);
  expect(t.ran).toEqual([]);
});

test("the first message after the token expired closes the socket", async () => {
  const t = counting();
  const s = await newSession(undefined, rand(), rand(), Date.now() + 1500);
  const c = await connect(s, "chat", t.run);
  await sleep(1600);
  expect(c.closed.code).toBeUndefined();
  c.send("hi");
  await until(() => c.closed.code !== undefined);
  expect(c.closed).toEqual({ code: 1008, reason: "expired" });
  expect(t.ran).toEqual([]);
});

test("an 11th socket on one conversation is 429", async () => {
  const s = await newSession();
  for (let i = 0; i < 10; i++) await connect(s, "chat", counting().run);
  const res = await exports.default.fetch(
    new Request(`https://e/conversations/${s.id}/ws?role=chat`, {
      headers: { Upgrade: "websocket", "sec-websocket-protocol": `mujeeb, ${s.token}` },
    }),
  );
  expect(res.status).toBe(429);
});

test("a socket that can't take its events while its history loads is closed", async () => {
  const s = await newSession();
  await runInDurableObject(
    env.CONVERSATION.get(env.CONVERSATION.idFromName(s.id)),
    (i: ConversationDO) => {
      i.history = () => new Promise((r) => setTimeout(r, 3000, { type: "history" }));
      i.runTurn = async (deps) => {
        for (let n = 0; n < 101; n++) deps.emit({ type: "log" });
      };
    },
  );
  const c = await connect(s);
  c.send("hi");
  await until(() => c.closed.code !== undefined);
  expect(c.closed.code).toBe(1013);
  expect(c.got).toEqual([]);
});
