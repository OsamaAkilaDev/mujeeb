import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { runTurn } from "./agent/turn.ts";
import { type Deps, depsFromEnv } from "./deps.ts";

const Inbound = z.object({ type: z.literal("message"), text: z.string().min(1).max(4000) });

function parse(raw: string | ArrayBuffer) {
  if (typeof raw !== "string") return null;
  try {
    return Inbound.safeParse(JSON.parse(raw)).data ?? null;
  } catch {
    return null;
  }
}

/**
 * One instance per conversation. Holds only live sockets (Hibernation API, so idle
 * connections aren't billed). Postgres stays the source of truth for messages.
 * Sockets are tagged by role: `phone` (the demo phone panel) is the only one that sees OTP codes.
 */
export class ConversationDO extends DurableObject<Env> {
  /** Overridable so tests can swap in a fake turn. */
  runTurn = runTurn;
  // Turn lock: turns run one at a time, in arrival order. The chain is in memory and lost on
  // hibernation, which only happens when idle (no turn in flight), so nothing is dropped.
  private turn: Promise<void> = Promise.resolve();
  private deps?: Deps;

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const conversationId = request.headers.get("x-conversation-id");
    if (!conversationId) return new Response("missing conversation", { status: 400 });
    // ponytail: demo stand-in for SMS: the requester receives the code; 1b must gate role=phone
    // to the demo page's persona flow or deliver by SMS.
    const role = new URL(request.url).searchParams.get("role") === "phone" ? "phone" : "chat";
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ conversationId });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const msg = parse(raw);
    if (!msg) {
      ws.send(JSON.stringify({ type: "error", error: "invalid message" }));
      return;
    }
    const { conversationId } = ws.deserializeAttachment() as { conversationId: string };
    this.deps ??= {
      ...depsFromEnv(this.env),
      emit: (event) => this.broadcast(event),
      waitUntil: (p) => this.ctx.waitUntil(p.catch((e) => console.error("background", e))),
    };
    const deps = this.deps;
    this.turn = this.turn
      .then(() => this.runTurn(deps, { conversationId, storage: this.ctx.storage }, msg.text))
      .catch((e) => {
        console.error("turn failed", e);
        this.broadcast({ type: "error", error: "try again" });
      });
    await this.turn;
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    try {
      ws.close(code, reason);
    } catch {} // already closed
  }

  private broadcast(event: { type: string; [k: string]: unknown }) {
    const data = JSON.stringify(event);
    for (const socket of this.ctx.getWebSockets(event.type === "otp" ? "phone" : undefined)) {
      try {
        socket.send(data);
      } catch {} // a socket mid-close must not stop delivery to the others
    }
  }
}
