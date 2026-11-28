import { exports } from "cloudflare:workers";
import { expect, test } from "vitest";

async function connect(conversationId: string) {
  const res = await exports.default.fetch(
    new Request(`https://e/conversations/${conversationId}/ws`, {
      headers: { Upgrade: "websocket" },
    }),
  );
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  if (!ws) throw new Error("no websocket");
  ws.accept();
  return ws;
}

const nextMessage = (ws: WebSocket) =>
  new Promise<unknown>((resolve) =>
    ws.addEventListener("message", (e) => resolve(JSON.parse(e.data as string)), { once: true }),
  );

test("broadcast reaches other sockets and survives one closing", async () => {
  const ws1 = await connect("c1");
  const ws2 = await connect("c1");
  const ws3 = await connect("c1");
  ws3.close(1000, "bye");

  const received = nextMessage(ws2);
  ws1.send(JSON.stringify({ type: "ping", text: "hi" }));
  expect(await received).toEqual({ type: "echo", text: "hi" });
});

test("conversations are isolated", async () => {
  const a = await connect("iso-a");
  const b = await connect("iso-b");
  let leaked = false;
  b.addEventListener("message", () => {
    leaked = true;
  });
  const own = nextMessage(a);
  a.send(JSON.stringify({ type: "ping", text: "only a" }));
  expect(await own).toEqual({ type: "echo", text: "only a" });
  expect(leaked).toBe(false);
});

test("invalid messages get an error, not a crash", async () => {
  const ws = await connect("c2");
  const reply = nextMessage(ws);
  ws.send("not json");
  expect(await reply).toEqual({ type: "error", error: "invalid message" });
});

test("rejects bad conversation ids and non-websocket requests", async () => {
  const bad = await exports.default.fetch(
    new Request("https://e/conversations/bad%20id!/ws", { headers: { Upgrade: "websocket" } }),
  );
  expect(bad.status).toBe(400);
  const plain = await exports.default.fetch(new Request("https://e/conversations/c3/ws"));
  expect(plain.status).toBe(426);
});
