import { DurableObject } from "cloudflare:workers";
import { scoped } from "@mujeeb/db";
import { z } from "zod";
import { runTurn } from "./agent/turn.ts";
import { type Deps, depsFromEnv } from "./deps.ts";
import { LIMIT, spend, take } from "./limits.ts";
import { modelChain } from "./llm/router.ts";
import { Session } from "./token.ts";
import { GROQ_KEYS, redact, withTimeout } from "./util.ts";

const Inbound = z.object({
  type: z.literal("message"),
  text: z
    .string()
    .min(1)
    .max(LIMIT.messageChars)
    // a key pasted into the chat box must not be saved or reach a model
    .transform((t) => t.replace(GROQ_KEYS, "[groq_key]")),
  /** The client's id for this message: echoed on its events, so the client knows what became of it. */
  nonce: z.string().max(40).optional(),
  groqKey: z.unknown().optional(), // checked on its own, so a malformed key gets its own answer
});
const GroqKey = z
  .string()
  .regex(/^gsk_[A-Za-z0-9]{20,100}$/)
  .optional();

/** What a socket keeps across hibernation. */
type Attachment = {
  conversationId: string;
  demoPhone?: string;
  exp: number;
  ip: string;
  tenantId: string;
};
type Event = { type: string; [k: string]: unknown };
type ErrorCode = "try_again" | "slow_down" | "key_rejected" | "invalid_message";
const error = (code: ErrorCode): Event => ({ type: "error", code });

/** A chat socket between connecting and the first message or error after its history. */
type Joining = {
  /** Events held back until the history is sent; null once it has been. */
  queue: Event[] | null;
  /** Message ids the history already showed. */
  seen: Set<unknown>;
  /** Joined in the middle of a streamed reply: gets no deltas of it, only the finished message. */
  muted: boolean;
};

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
  // Turns running or waiting. Reserved synchronously in webSocketMessage, released in a finally.
  private inFlight = 0;
  // limit key -> when its current window ends, for windows a check found full (in memory only)
  private full = new Map<string, number>();
  // nonces of messages not finished yet, and of recent ones that reached the database
  private waiting = new Set<string>();
  private saved = new Set<string>();
  // waiting nonces a reconnected socket was told about: their refusal can't go to the old socket only
  private listed = new Set<string>();
  private joining = new Map<WebSocket, Joining>();
  // times of each socket's latest refusals (in memory only), and sockets closed for abuse or expiry
  private refused = new WeakMap<WebSocket, number[]>();
  private dropped = new WeakSet<WebSocket>();
  // a reply is part-way through streaming
  private streaming = false;

  private getDeps() {
    this.deps ??= {
      ...depsFromEnv(this.env),
      emit: (event) => this.broadcast(event),
      waitUntil: (p) => this.ctx.waitUntil(p.catch((e) => console.error("background", redact(e)))),
    };
    return this.deps;
  }

  /** The `history` event for a chat socket that just connected. Overridable for tests, like runTurn. */
  async history(conversationId: string, tenantId: string): Promise<Event> {
    const db = scoped(this.getDeps().db, tenantId);
    const [conversation, rows] = await Promise.all([
      db.conversationStatus(conversationId),
      db.recentMessages(conversationId, 50),
    ]);
    if (!conversation) throw new Error("conversation not found");
    return {
      type: "history",
      status: conversation.status,
      messages: rows.map((m) => ({
        id: m.id,
        role: m.role,
        text: m.content,
        // rows from before citations were displayable hold plain id strings
        citations: Array.isArray(m.citations)
          ? m.citations.filter((c) => c && typeof c === "object")
          : [],
      })),
    };
  }

  /**
   * History first, then live events. Everything sent to this socket while the query runs is queued
   * (so nothing is lost), then replayed minus the messages the history already has.
   */
  private async join(ws: WebSocket, conversationId: string, tenantId: string) {
    const j: Joining = { queue: [], seen: new Set(), muted: false };
    this.joining.set(ws, j);
    const first: Event = await withTimeout<Event>(
      this.history(conversationId, tenantId),
      10_000,
    ).catch((e) => {
      console.error("history failed", redact(e));
      return { ...error("try_again"), history: "failed" }; // says: this replaces the history
    });
    // No await from here on, so no event can slip in between.
    const queued = j.queue ?? [];
    j.queue = null;
    j.muted = this.streaming;
    for (const m of (first.messages ?? []) as { id: string }[]) j.seen.add(m.id);
    if (first.type === "history") {
      for (const n of this.waiting) this.listed.add(n);
      Object.assign(first, {
        running: this.inFlight > 0,
        waiting: [...this.waiting],
        saved: [...this.saved],
      });
    }
    for (const e of [first, ...queued])
      if (e.type !== "message" || e.nonce || !j.seen.has(e.id)) this.send(ws, e);
  }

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
    if (this.ctx.getWebSockets().length >= LIMIT.socketsPerConversation)
      return new Response("too many connections", { status: 429 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({
      conversationId,
      demoPhone: session.demoPhone,
      exp: session.exp,
      ip: session.ip,
      tenantId: session.tenantId,
    } satisfies Attachment);
    if (role === "chat") this.ctx.waitUntil(this.join(server, conversationId, session.tenantId));
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": "mujeeb" },
    });
  }

  /** 1008 tells the widget not to come straight back. */
  private drop(ws: WebSocket, reason: string) {
    this.dropped.add(ws);
    this.joining.delete(ws);
    try {
      ws.close(1008, reason);
    } catch {} // already closed
  }

  /** Answers a frame that gets no turn. A socket that keeps sending them is closed. */
  private refuse(ws: WebSocket, event: Event, relay = false) {
    if (relay) this.broadcast({ ...event, relayed: true });
    else this.send(ws, event);
    const { limit, windowMs } = LIMIT.refusedFrames;
    const now = Date.now();
    const recent = (this.refused.get(ws) ?? []).filter((t) => t > now - windowMs);
    recent.push(now);
    this.refused.set(ws, recent);
    if (recent.length >= limit) this.drop(ws, "too many refused messages");
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (this.dropped.has(ws)) return; // frames already on their way when it was closed
    const { conversationId, exp, ip } = ws.deserializeAttachment() as Attachment;
    // the token was checked when the socket opened; a socket must not outlive it
    if (exp <= Date.now()) return this.drop(ws, "expired");
    const msg = parse(raw);
    // only the chat socket talks to the agent; the phone socket is receive-only
    if (!msg || !this.ctx.getTags(ws).includes("chat"))
      return this.refuse(ws, error("invalid_message"));
    const key = GroqKey.safeParse(msg.groqKey);
    if (!key.success) return this.refuse(ws, { ...error("key_rejected"), nonce: msg.nonce });
    const groqKey = key.data;
    // A visitor's own key lives in this call only, and that turn can reach no other key.
    const { nonce } = msg;
    let tokens = 0;
    const deps: Deps = {
      ...this.getDeps(),
      ...(groqKey && { chain: (tier) => modelChain({ GROQ_API_KEY: "" }, tier, groqKey) }),
      spent: (n) => {
        tokens = n;
      },
      emit: (e) => {
        const own = e.type === "error" || (e.type === "message" && e.role === "customer");
        if (own && nonce && e.type === "message") {
          this.saved.add(nonce);
          if (this.saved.size > 20) for (const old of this.saved) if (this.saved.delete(old)) break;
        }
        this.broadcast(own ? { ...e, nonce } : e);
      },
    };
    // Cap: one running plus LIMIT.waitingTurns waiting. No await before the reservation.
    if (this.inFlight > LIMIT.waitingTurns)
      return this.refuse(ws, { ...error("slow_down"), nonce });
    this.inFlight++;
    if (nonce) this.waiting.add(nonce);
    // Checks run inside the chain so turns keep their arrival order. A refused message
    // stops at its check: it never reaches the next one, is never persisted, and gets no model call.
    this.turn = this.turn
      .then(async () => {
        const refuse = (e: Event) => this.refuse(ws, e, !!nonce && this.listed.has(nonce));
        const slow = { ...error("slow_down"), nonce };
        const busy = { type: "busy", nonce };
        // The shared daily limits protect our keys. A turn on the visitor's own key has its own,
        // because it can still write to the database.
        const daily = groqKey
          ? ([[`ip:${ip}`, "keyed-day", LIMIT.keyedTurnsPerIpDay, busy]] as const)
          : ([
              [`ip:${ip}`, "turns-day", LIMIT.turnsPerIpDay, busy],
              ["shared", "turns", LIMIT.turnsShared, busy],
            ] as const);
        const rules = [[`ip:${ip}`, "turns", LIMIT.turnsPerIp, slow], ...daily] as const;
        // windows already known to be full are refused before any take, without a round trip
        const now = Date.now();
        for (const [name, bucket, , refusal] of rules)
          if ((this.full.get(`${name}/${bucket}`) ?? 0) > now) return refuse(refusal);
        for (const [name, bucket, rule, refusal] of rules) {
          const at = Date.now(); // read before the call: a window must not be remembered past its end
          const r = await take(this.env, name, bucket, rule);
          if (r === "error") return refuse(slow);
          if (r === "over") {
            this.full.set(
              `${name}/${bucket}`,
              (Math.floor(at / rule.windowMs) + 1) * rule.windowMs,
            );
            return refuse(refusal);
          }
        }
        await this.runTurn(deps, { conversationId, storage: this.ctx.storage }, msg.text);
        if (!groqKey) await spend(this.env, ip, tokens); // before the next turn's check
      })
      .catch((e) => {
        console.error("turn failed", redact(e));
        this.broadcast({ ...error("try_again"), nonce });
      })
      .finally(() => {
        this.inFlight--;
        if (!nonce) return;
        this.waiting.delete(nonce);
        this.listed.delete(nonce);
      });
    await this.turn;
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    this.joining.delete(ws);
    try {
      ws.close(code, reason);
    } catch {} // already closed
  }

  async webSocketError(ws: WebSocket) {
    this.joining.delete(ws);
  }

  /** Everything a socket receives goes through here, so nothing can overtake its history. */
  private send(ws: WebSocket, event: Event) {
    const queue = this.joining.get(ws)?.queue;
    if (queue) {
      // deltas are never replayed: the finished message carries the whole text
      if (event.type === "delta") return;
      if (queue.length < LIMIT.eventsBeforeHistory) return void queue.push(event);
      this.joining.delete(ws);
      try {
        ws.close(1013, "too many events");
      } catch {} // already closed
      return;
    }
    try {
      ws.send(JSON.stringify(event));
    } catch {} // a socket mid-close must not stop delivery to the others
  }

  private broadcast(event: Event) {
    const ends = event.type === "message" || event.type === "error";
    if (ends) this.streaming = false;
    else if (event.type === "delta") this.streaming = true;
    const otp = event.type === "otp";
    for (const socket of this.ctx.getWebSockets(otp ? "phone" : undefined)) {
      // a code goes only to the phone of the persona it was issued for
      if (otp && (socket.deserializeAttachment() as Attachment).demoPhone !== event.phone) continue;
      const j = this.joining.get(socket);
      if (j && !j.queue) {
        if (event.type === "delta" && j.muted) continue;
        if (ends) {
          // Turns are serial, so at most one message can be in the history before its broadcast,
          // and it is the next one. After it the socket is an ordinary one.
          this.joining.delete(socket);
          // with a nonce the sender still needs it, to settle its message; clients dedupe by id
          if (j.seen.has(event.id) && !event.nonce) continue;
        }
      }
      this.send(socket, event);
    }
  }
}
