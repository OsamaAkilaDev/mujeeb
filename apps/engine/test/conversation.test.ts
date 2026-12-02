import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { createDb } from "@mujeeb/db";
import { afterAll, beforeAll, expect, test } from "vitest";
import { rimalConfig } from "../../../scripts/configs.ts";
import type { ConversationDO } from "../src/conversation-do.ts";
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
      log.push(JSON.parse(e.data as string).text);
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
  expect((await chat.done).map((e) => e.type)).toEqual(["message"]);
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
