import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import { runTurn } from "./agent/turn.ts";
import { type Deps, depsFromEnv } from "./deps.ts";
import { LIMIT, take } from "./limits.ts";
import { Session } from "./token.ts";

const Inbound = z.object({ type: z.literal("message"), text: z.string().min(1).max(4000) });

function parse(raw: string | ArrayBuffer) {
  if (typeof raw !== "string") return null;
  try {
    return Inbound.safeParse(JSON.parse(raw)).data ?? null;
  } catch {
    return null;
  }
}

/** A refusal goes only to the socket that sent the message. */
function refuse(ws: WebSocket, event: { type: string; code?: string }) {
  try {
    ws.send(JSON.stringify(event));
  } catch {} // socket already closing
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
  // Turns running or waiting. Reserved synchronously in webSocketMessage, released in a finally.
  private inFlight = 0;
  // limit key -> when its current window ends, for windows a check found full (in memory only)
  private full = new Map<string, number>();

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }
    const conversationId = request.headers.get("x-conversation-id");
    if (!conversationId) return new Response("missing conversation", { status: 400 });
    // Set by the Worker after it verified the token; clients can't reach the DO any other way.
    const session = Session.safeParse(JSON.parse(request.headers.get("x-session") ?? "null")).data;
    if (!session) return new Response("missing session", { status: 400 });
    // The phone socket is the demo stand-in for SMS. It only exists for a persona session.
    const role = new URL(request.url).searchParams.get("role") === "phone" ? "phone" : "chat";
    if (role === "phone" && !session.demoPhone) return new Response("no persona", { status: 403 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({
      conversationId,
      demoPhone: session.demoPhone,
      ip: session.ip,
      tenantId: session.tenantId,
    });
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "mujeeb" },
    });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const msg = parse(raw);
    // only the chat socket talks to the agent; the phone socket is receive-only
    if (!msg || !this.ctx.getTags(ws).includes("chat")) {
      ws.send(JSON.stringify({ type: "error", error: "invalid message" }));
      return;
    }
    const { conversationId, ip, tenantId } = ws.deserializeAttachment() as {
      conversationId: string;
      ip: string;
      tenantId: string;
    };
    this.deps ??= {
      ...depsFromEnv(this.env),
      emit: (event) => this.broadcast(event),
      waitUntil: (p) => this.ctx.waitUntil(p.catch((e) => console.error("background", e))),
    };
    const deps = this.deps;
    // Cap: one running plus LIMIT.waitingTurns waiting. No await before the reservation.
    if (this.inFlight > LIMIT.waitingTurns) return refuse(ws, { type: "error", code: "slow_down" });
    this.inFlight++;
    // Checks run inside the chain so turns keep their arrival order. A refused message
    // stops at its check: it never reaches the next one, is never persisted, and gets no model call.
    this.turn = this.turn
      .then(async () => {
        const slow = { type: "error", code: "slow_down" };
        const rules = [
          [`ip:${ip}`, "turns", LIMIT.turnsPerIp, slow],
          [`ip:${ip}`, "turns-day", LIMIT.turnsPerIpDay, { type: "busy" }],
          [`tenant:${tenantId}`, "turns", LIMIT.turnsPerTenant, { type: "busy" }],
        ] as const;
        // windows already known to be full are refused before any take, without a round trip
        const now = Date.now();
        for (const [name, bucket, , refusal] of rules)
          if ((this.full.get(`${name}/${bucket}`) ?? 0) > now) return refuse(ws, refusal);
        for (const [name, bucket, rule, refusal] of rules) {
          const at = Date.now(); // read before the call: a window must not be remembered past its end
          const r = await take(this.env, name, bucket, rule);
          if (r === "error") return refuse(ws, slow);
          if (r === "over") {
            this.full.set(
              `${name}/${bucket}`,
              (Math.floor(at / rule.windowMs) + 1) * rule.windowMs,
            );
            return refuse(ws, refusal);
          }
        }
        await this.runTurn(deps, { conversationId, storage: this.ctx.storage }, msg.text);
      })
      .catch((e) => {
        console.error("turn failed", e);
        this.broadcast({ type: "error", error: "try again" });
      })
      .finally(() => {
        this.inFlight--;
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
    const otp = event.type === "otp";
    for (const socket of this.ctx.getWebSockets(otp ? "phone" : undefined)) {
      // a code goes only to the phone of the persona it was issued for
      if (
        otp &&
        (socket.deserializeAttachment() as { demoPhone?: string }).demoPhone !== event.phone
      )
        continue;
      try {
        socket.send(data);
      } catch {} // a socket mid-close must not stop delivery to the others
    }
  }
}
