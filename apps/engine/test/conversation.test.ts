import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { createDb } from "@mujeeb/db";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { rimalConfig } from "../../../scripts/configs.ts";
import type { ConversationDO } from "../src/conversation-do.ts";
import { LIMIT } from "../src/limits.ts";
import { signSession } from "../src/token.ts";

const db = createDb(env);
const slug = `t-${crypto.randomUUID().slice(0, 8)}`;
let otherVersionId = "";
let realId = "";
let foreignId = "";
const fatima = { phone: "+971501234567", id: "" };
const ahmed = { phone: "+971502345678", id: "" };

beforeAll(async () => {
  const tenant = await db.tenant.create({ data: { slug, name: "Conv Test" } });
  for (const [p, name] of [
    [fatima, "Fatima Al Mansoori"],
    [ahmed, "Ahmed Hassan"],
  ] as const) {
    const c = await db.customer.create({ data: { tenantId: tenant.id, name, demo: true } });
    p.id = c.id;
    await db.customerIdentity.create({
      data: { tenantId: tenant.id, customerId: c.id, channel: "phone", externalId: p.phone },
    });
  }
  await db.configVersion.create({
    data: { tenantId: tenant.id, status: "published", config: rimalConfig },
  });
  // Not a persona, but it has a phone: only the demo filter keeps it private.
  const real = await db.customer.create({ data: { tenantId: tenant.id, name: "Real Person" } });
  realId = real.id;
  await db.customerIdentity.create({
    data: {
      tenantId: tenant.id,
      customerId: real.id,
      channel: "phone",
      externalId: "+971509998877",
    },
  });
  const other = await db.tenant.create({ data: { slug: `${slug}-o`, name: "Other" } });
  // A demo persona of another tenant must not be usable here.
  const foreign = await db.customer.create({
    data: { tenantId: other.id, name: "Foreign Demo", demo: true },
  });
  foreignId = foreign.id;
  await db.customerIdentity.create({
    data: {
      tenantId: other.id,
      customerId: foreign.id,
      channel: "phone",
      externalId: "+971507776655",
    },
  });
  otherVersionId = (await db.configVersion.create({ data: { tenantId: other.id, config: {} } })).id;
});
afterAll(() => db.tenant.deleteMany({ where: { slug: { startsWith: slug } } }));

const create = (body: unknown, headers: Record<string, string> = {}, tenant = slug) =>
  exports.default.fetch(
    new Request(`https://e/v1/${tenant}/conversations`, {
      method: "POST",
      // a fresh IP per call: creation is limited to 10/hour per IP
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": `10.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`,
        ...headers,
      },
      body: JSON.stringify({ turnstileToken: "t", ...(body as object) }),
    }),
  );

const ws = (id: string, token?: string, role = "chat") =>
  exports.default.fetch(
    new Request(`https://e/conversations/${id}/ws?role=${role}`, {
      headers: {
        Upgrade: "websocket",
        ...(token ? { "sec-websocket-protocol": `mujeeb, ${token}` } : {}),
      },
    }),
  );

const persona = async (p: { id: string }) =>
  (await (await create({ channel: "web", personaId: p.id })).json()) as {
    id: string;
    token: string;
  };

test("ws without a valid token is 401", async () => {
  const res = await create({ channel: "web" });
  expect(res.status).toBe(201);
  const { id, token } = (await res.json()) as { id: string; token: string };

  expect((await ws(id)).status).toBe(401);
  expect((await ws(id, "x")).status).toBe(401);
  // first signature char: all 6 of its bits count (the last char of a 32-byte MAC has 2 spare bits)
  const at = token.indexOf(".") + 1;
  const forged = `${token.slice(0, at)}${token[at] === "A" ? "B" : "A"}${token.slice(at + 1)}`;
  expect((await ws(id, forged)).status).toBe(401);
  const other = (await (await create({ channel: "web" })).json()) as { token: string };
  expect((await ws(id, other.token)).status).toBe(401);
  const ok = await ws(id, token);
  expect(ok.status).toBe(101);
  expect(ok.headers.get("sec-websocket-protocol")).toBe("mujeeb");

  const info = (await (await exports.default.fetch(`https://e/v1/${slug}`)).json()) as {
    name: string;
    personas: { name: string }[];
  };
  expect(info.name).toBe("Conv Test");
  expect(info.personas.map((p) => p.name)).toEqual(["Ahmed Hassan", "Fatima Al Mansoori"]);
  expect((await exports.default.fetch("https://e/v1/no-such-tenant")).status).toBe(404);
  expect((await create({ channel: "web", personaId: "nope" })).status).toBe(404);
  // non-demo customer of this tenant, and a demo persona of another tenant: neither is usable or listed
  expect((await create({ channel: "web", personaId: realId })).status).toBe(404);
  expect((await create({ channel: "web", personaId: foreignId })).status).toBe(404);
  expect(JSON.stringify(info)).not.toContain("Real Person");

  expect((await create({ channel: "web" }, {}, "no-such-tenant")).status).toBe(404);
  // Sandbox configs need the admin key, and only the tenant's own versions.
  expect((await create({ channel: "web", configVersionId: otherVersionId })).status).toBe(403);
  const admin = { "x-admin-key": env.ADMIN_KEY };
  expect((await create({ channel: "web", configVersionId: otherVersionId }, admin)).status).toBe(
    404,
  );
});

test("tenant info is cached for 10 minutes, unknown tenants included", async () => {
  const cached = `${slug}-cache`;
  const get = async () => {
    const res = await exports.default.fetch(`https://e/v1/${cached}`);
    return [res.status, ((await res.json()) as { name?: string }).name];
  };
  expect(await get()).toEqual([404, undefined]);
  const { id: tenantId } = await db.tenant.create({ data: { slug: cached, name: "Cached" } });
  await db.configVersion.create({ data: { tenantId, status: "published", config: rimalConfig } });
  expect(await get()).toEqual([404, undefined]);
  const t0 = Date.now();
  const now = vi.spyOn(Date, "now").mockImplementation(() => t0 + 10 * 60_000 + 5000);
  try {
    expect(await get()).toEqual([200, "Cached"]);
    await db.tenant.update({ where: { id: tenantId }, data: { name: "Renamed" } });
    expect(await get()).toEqual([200, "Cached"]);
  } finally {
    now.mockRestore();
  }
});

test("two messages sent back to back produce two turns in order", async () => {
  const { id, token } = (await (await create({ channel: "web" })).json()) as {
    id: string;
    token: string;
  };
  const stub = env.CONVERSATION.get(env.CONVERSATION.idFromName(id));
  await runInDurableObject(stub, (instance: ConversationDO) => {
    instance.runTurn = async (deps, conv, text) => {
      deps.emit({ type: "log", text: `start ${text} ${conv.conversationId === id}` });
      await new Promise((r) => setTimeout(r, 50));
      deps.emit({ type: "log", text: `end ${text}` });
    };
  });

  const socket = (await ws(id, token)).webSocket;
  if (!socket) throw new Error("no websocket");
  socket.accept();
  const log: string[] = [];
  const done = new Promise<void>((resolve) =>
    socket.addEventListener("message", (e) => {
      const ev = JSON.parse(e.data as string);
      if (ev.type === "history") return;
      log.push(ev.text);
      if (log.length === 4) resolve();
    }),
  );
  socket.send(JSON.stringify({ type: "message", text: "a" }));
  socket.send(JSON.stringify({ type: "message", text: "b" }));
  await done;
  expect(log).toEqual(["start a true", "end a", "start b true", "end b"]);
});

const open = async (id: string, token: string, role: string, until: string) => {
  const s = (await ws(id, token, role)).webSocket;
  if (!s) throw new Error("no websocket");
  s.accept();
  const got: { type: string; phone?: string }[] = [];
  const done = new Promise<typeof got>((resolve) =>
    s.addEventListener("message", (e) => {
      got.push(JSON.parse(e.data as string));
      if (got.some((g) => g.type === until)) resolve(got);
    }),
  );
  return { s, done };
};

test("a code for another phone never reaches this session's phone socket", async () => {
  const { id, token } = await persona(fatima);
  const stub = env.CONVERSATION.get(env.CONVERSATION.idFromName(id));
  await runInDurableObject(stub, (instance: ConversationDO) => {
    instance.runTurn = async (deps) => {
      deps.emit({ type: "otp", phone: ahmed.phone, code: "111111" });
      deps.emit({ type: "otp", phone: fatima.phone, code: "222222" });
      deps.emit({ type: "message", text: "done" });
    };
  });
  const chat = await open(id, token, "chat", "message");
  const phone = await open(id, token, "phone", "message");
  chat.s.send(JSON.stringify({ type: "message", text: "hi" }));
  expect((await phone.done).map((e) => e.type === "otp" && e.phone)).toEqual([fatima.phone, false]);
  expect((await chat.done).map((e) => e.type)).toEqual(["history", "message"]);
});

test("phone role without a persona is 403", async () => {
  const { id, token } = (await (await create({ channel: "web" })).json()) as {
    id: string;
    token: string;
  };
  expect((await ws(id, token, "phone")).status).toBe(403);
  expect((await ws(id, token, "chat")).status).toBe(101);
});

test("an expired or altered token is 401", async () => {
  const { id, token } = await persona(fatima);
  const claims = { id, ip: "x", tenantId: "x", demoPhone: ahmed.phone };
  const expired = await signSession(env.SESSION_SECRET, { ...claims, exp: Date.now() - 1000 });
  expect((await ws(id, expired)).status).toBe(401);
  // a valid signature over a different payload: swap in a payload with another phone
  const [, sig] = token.split(".");
  const forgedPayload = btoa(JSON.stringify({ ...claims, exp: Date.now() + 1e6 }));
  expect((await ws(id, `${forgedPayload}.${sig}`, "phone")).status).toBe(401);
  // a token for another conversation's id
  const other = await signSession(env.SESSION_SECRET, {
    ...claims,
    id: "other",
    exp: Date.now() + 1e6,
  });
  expect((await ws(id, other)).status).toBe(401);
});

type Ev = {
  type: string;
  id?: string;
  code?: string;
  nonce?: string;
  status?: string;
  messages?: { id: string }[];
};
const stubOf = (id: string) => env.CONVERSATION.get(env.CONVERSATION.idFromName(id));
const join = async (id: string, token: string, role = "chat") => {
  const s = (await ws(id, token, role)).webSocket;
  if (!s) throw new Error("no websocket");
  s.accept();
  const got: Ev[] = [];
  s.addEventListener("message", (e) => void got.push(JSON.parse(e.data as string)));
  return { got, send: (m: object) => s.send(JSON.stringify({ type: "message", ...m })) };
};
const until = (f: () => boolean) => vi.waitFor(() => expect(f()).toBe(true), 5000);

test("a reconnecting chat socket gets the history", async () => {
  const { id, token } = await persona(fatima);
  const { tenantId } = await db.conversation.findUniqueOrThrow({ where: { id } });
  const cite = { ref: "c1", chunkId: "k", title: "Roaming", snippet: "Roaming costs" };
  const rows = [
    { role: "customer", content: "one" },
    { role: "customer", content: "bad", flagged: true },
    { role: "assistant", content: "two [c1]", citations: [cite] },
    { role: "assistant", content: "old", citations: ["chunk-id"] },
    { role: "system", content: "internal" },
  ] as const;
  for (const [i, r] of rows.entries())
    await db.message.create({
      data: {
        ...r,
        citations: "citations" in r ? [...r.citations] : undefined,
        tenantId,
        conversationId: id,
        createdAt: new Date(Date.now() + i),
      },
    });
  const phone = await join(id, token, "phone");
  const chat = await join(id, token);
  await until(() => chat.got.length > 0);
  expect(chat.got).toEqual([
    {
      type: "history",
      status: "bot",
      messages: [
        { id: expect.any(String), role: "customer", text: "one", citations: [] },
        { id: expect.any(String), role: "assistant", text: "two [c1]", citations: [cite] },
        { id: expect.any(String), role: "assistant", text: "old", citations: [] },
      ],
      running: false,
      waiting: [],
      saved: [],
    },
  ]);
  expect(phone.got).toEqual([]);
});

test("events during the history query come after it, once, with no half-streamed reply", async () => {
  const { id, token } = await persona(fatima);
  const loads: ((h: { type: string; [k: string]: unknown }) => void)[] = [];
  const emits: ((e: object) => void)[] = [];
  await runInDurableObject(stubOf(id), (i: ConversationDO) => {
    i.history = () => new Promise((r) => void loads.push(r));
    i.runTurn = (deps) =>
      new Promise<void>((done) => {
        emits.push((e) => ((e as Ev).type === "end" ? done() : deps.emit(e as Ev)));
      });
  });
  const load = (n: number, ...ids: string[]) =>
    runInDurableObject(stubOf(id), () =>
      loads[n]?.({ type: "history", status: "bot", messages: ids.map((x) => ({ id: x })) }),
    );
  const emit = (...events: object[]) =>
    runInDurableObject(stubOf(id), () => {
      for (const e of events) emits[0]?.(e);
    });
  const first = await join(id, token);
  first.send({ text: "hi" });
  await until(() => emits.length === 1);
  await load(0);
  await until(() => first.got.length === 1);
  await emit({ type: "message", id: "m1" }, { type: "delta", text: "He" });

  const late = await join(id, token); // joins mid-reply
  await until(() => loads.length === 2);
  await emit({ type: "delta", text: "llo" }, { type: "message", id: "m2" });
  await emit({ type: "message", id: "m3" }, { type: "delta", text: "By" });
  await load(1, "m1", "m2", "m4"); // the snapshot misses m3, and has m4 before its broadcast
  await until(() => late.got.length === 2);
  await emit({ type: "delta", text: "e" }, { type: "message", id: "m4" });
  await emit({ type: "delta", text: "New" }, { type: "message", id: "m5" }, { type: "end" });
  await until(() => late.got.some((e) => e.id === "m5"));
  expect(late.got.map((e) => e.id ?? e.type)).toEqual(["history", "m3", "delta", "m5"]);
  expect(first.got.filter((e) => e.type === "delta")).toHaveLength(5);
});

test("a message's nonce comes back with its events and, after a reconnect, in the history", async () => {
  const { id, token } = await persona(fatima);
  let release = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  await runInDurableObject(env.CONVERSATION.getByName(id), (o: ConversationDO) => {
    o.runTurn = async (deps, _c, text) => {
      if (text === "bad") return deps.emit({ type: "error", code: "try_again" });
      deps.emit({ type: "message", role: "customer", id: "m1", text });
      await gate;
      deps.emit({ type: "message", role: "assistant", id: "m2", text: "ok" });
    };
  });
  const a = await join(id, token);
  a.send({ text: "hi", nonce: "n1" });
  a.send({ text: "bad", nonce: "n2" });
  await until(() => a.got.some((e) => e.type === "message"));
  const b = await join(id, token);
  await until(() => b.got.length > 0);
  expect(b.got[0]).toMatchObject({ running: true, waiting: ["n1", "n2"], saved: ["n1"] });
  release();
  await until(() => a.got.some((e) => e.type === "error"));
  expect(a.got.filter((e) => e.type !== "history").map((e) => [e.type, e.nonce])).toEqual([
    ["message", "n1"],
    ["message", undefined],
    ["error", "n2"],
  ]);
});

test("a failed history query sends try_again and keeps the socket usable", async () => {
  const { id, token } = await persona(fatima);
  await runInDurableObject(stubOf(id), (i: ConversationDO) => {
    i.history = () => Promise.reject(new Error("db down"));
    i.runTurn = async (deps) => deps.emit({ type: "message", id: "m1" });
  });
  const chat = await join(id, token);
  await until(() => chat.got.length > 0);
  chat.send({ text: "hi" });
  await until(() => chat.got.length > 1);
  expect(chat.got).toEqual([
    { type: "error", code: "try_again", history: "failed" },
    { type: "message", id: "m1" },
  ]);
});

test("a rejected visitor key says so and never uses the shared chain", async () => {
  const { id, token } = await persona(fatima);
  // the daily budget is spent: a turn on the visitor's own key doesn't need it
  const { limit, windowMs } = LIMIT.turnsShared;
  const counter = env.LIMITS.get(env.LIMITS.idFromName("shared"));
  for (let i = 0; i < limit; i++) await counter.take("turns", limit, windowMs);

  const key = `gsk_${"a1B2".repeat(10)}`;
  const auth: (string | null)[] = [];
  const pass = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation((async (
    url: string,
    init?: RequestInit,
  ) => {
    if (!/groq|googleapis|openrouter/.test(String(url))) return pass(url, init);
    auth.push(new Headers(init?.headers).get("authorization"));
    return Response.json({ error: { message: "Invalid API Key" } }, { status: 401 });
  }) as typeof fetch);
  try {
    const chat = await join(id, token);
    await until(() => chat.got.length === 1);
    chat.send({ text: "hi" }); // no key: refused, and the refusal is remembered
    await until(() => chat.got.length === 2);
    chat.send({ text: "hi", groqKey: "gsk_short" });
    await until(() => chat.got.length === 3);
    expect(auth).toEqual([]);
    chat.send({ text: "hi", groqKey: key });
    await until(() => chat.got.length === 4);
    expect(chat.got.slice(1)).toEqual([
      { type: "busy" },
      { type: "error", code: "key_rejected" },
      { type: "error", code: "key_rejected" },
    ]);
    expect(auth).toEqual([`Bearer ${key}`]);
  } finally {
    spy.mockRestore();
    await runInDurableObject(counter, (_i, state) => state.storage.deleteAll());
  }
});
