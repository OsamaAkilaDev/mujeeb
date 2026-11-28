import { DurableObject } from "cloudflare:workers";

const MAX_TEXT = 4000;

type Inbound = { type: "ping"; text: string };

function parse(raw: string | ArrayBuffer): Inbound | null {
  if (typeof raw !== "string") return null;
  try {
    const msg = JSON.parse(raw) as Partial<Inbound>;
    if (msg.type === "ping" && typeof msg.text === "string" && msg.text.length <= MAX_TEXT) {
      return { type: "ping", text: msg.text };
    }
  } catch {}
  return null;
}

/**
 * One instance per conversation. Holds only live sockets (Hibernation API, so idle
 * connections aren't billed). Postgres stays the source of truth for messages.
 */
export class ConversationDO extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const msg = parse(raw);
    if (!msg) {
      ws.send(JSON.stringify({ type: "error", error: "invalid message" }));
      return;
    }
    // Phase 0: echo to every socket on this conversation. The agent turn replaces this in Phase 1.
    this.broadcast({ type: "echo", text: msg.text });
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    try {
      ws.close(code, reason);
    } catch {} // already closed
  }

  private broadcast(payload: unknown) {
    const data = JSON.stringify(payload);
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(data);
      } catch {} // a socket mid-close must not stop delivery to the others
    }
  }
}
