import { env, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { createDb } from "@mujeeb/db";
import { afterAll, beforeAll, expect, test } from "vitest";
import type { ConversationDO } from "../src/conversation-do.ts";

const db = createDb(env);
const slug = `t-${crypto.randomUUID().slice(0, 8)}`;
let otherVersionId = "";

beforeAll(async () => {
  await db.tenant.create({ data: { slug, name: "Conv Test" } });
  const other = await db.tenant.create({ data: { slug: `${slug}-o`, name: "Other" } });
  otherVersionId = (await db.configVersion.create({ data: { tenantId: other.id, config: {} } })).id;
});
afterAll(() => db.tenant.deleteMany({ where: { slug: { startsWith: slug } } }));

const create = (body: unknown, headers: Record<string, string> = {}, tenant = slug) =>
  exports.default.fetch(
    new Request(`https://e/v1/${tenant}/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );

const ws = (id: string, token?: string) =>
  exports.default.fetch(
    new Request(`https://e/conversations/${id}/ws${token ? `?token=${token}` : ""}`, {
      headers: { Upgrade: "websocket" },
    }),
  );

test("ws without a valid token is 401", async () => {
  const res = await create({ channel: "web" });
  expect(res.status).toBe(201);
  const { id, token } = (await res.json()) as { id: string; token: string };

  expect((await ws(id)).status).toBe(401);
  expect((await ws(id, "x")).status).toBe(401);
  const forged = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
  expect((await ws(id, forged)).status).toBe(401);
  const other = (await (await create({ channel: "web" })).json()) as { token: string };
  expect((await ws(id, other.token)).status).toBe(401);
  expect((await ws(id, token)).status).toBe(101);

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

test("otp codes reach only the phone socket", async () => {
  const { id, token } = (await (await create({ channel: "web" })).json()) as {
    id: string;
    token: string;
  };
  const stub = env.CONVERSATION.get(env.CONVERSATION.idFromName(id));
  await runInDurableObject(stub, (instance: ConversationDO) => {
    instance.runTurn = async (deps) => {
      deps.emit({ type: "otp", code: "123456" });
      deps.emit({ type: "message", text: "done" });
    };
  });
  const open = async (role: string) => {
    const s = (await ws(id, `${token}&role=${role}`)).webSocket;
    if (!s) throw new Error("no websocket");
    s.accept();
    const got: string[] = [];
    const done = new Promise<string[]>((resolve) =>
      s.addEventListener("message", (e) => {
        got.push(JSON.parse(e.data as string).type);
        if (got.includes("message")) resolve(got);
      }),
    );
    return { s, done };
  };
  const chat = await open("chat");
  const phone = await open("phone");
  chat.s.send(JSON.stringify({ type: "message", text: "hi" }));
  expect(await phone.done).toEqual(["otp", "message"]);
  expect(await chat.done).toEqual(["message"]);
});
