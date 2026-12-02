export type Citation = { ref: string; chunkId: string; title: string; snippet: string };
export type Message = {
  id: string;
  role: "customer" | "assistant" | "agent";
  text: string;
  citations: readonly Citation[];
};
export type Status = "bot" | "waiting_human" | "human" | "closed";
export type ErrorCode =
  | "try_again"
  | "slow_down"
  | "key_rejected"
  | "invalid_message"
  | "start_failed"
  | "too_many_chats"
  | "expired";
/** Socket events, plus what the widget does itself. `nonce` says which sent message an event is about. */
export type Action =
  | {
      type: "history";
      status: Status;
      messages: readonly Message[];
      /** The server is working on a reply right now. */
      running: boolean;
      /** Messages the server still has to finish, and recent ones it saved. */
      waiting: readonly string[];
      saved: readonly string[];
    }
  | { type: "delta"; text: string }
  | ({ type: "message"; nonce?: string } & Message)
  | { type: "status"; status: Status }
  // relayed: a refusal sent to every tab. history: this error came instead of the history.
  | { type: "busy"; nonce?: string; relayed?: true }
  | { type: "error"; code: ErrorCode; nonce?: string; relayed?: true; history?: "failed" }
  | { type: "sent"; text: string; nonce: string }
  | { type: "taken" }
  | { type: "reset"; error?: ErrorCode };

export type State = {
  messages: Message[];
  /** The reply being streamed. */
  draft: string;
  /** Sent, not confirmed by the server yet. */
  pending: { text: string; nonce: string } | null;
  /** Text to put back in the composer because it was never saved. */
  unsent: string | null;
  /** The server is working on a reply. */
  thinking: boolean;
  /** The last reply that arrived live, for screen readers. History is never announced. */
  news: Message | null;
  status: Status;
  busy: boolean;
  error: ErrorCode | null;
};

export const initial: State = {
  messages: [],
  draft: "",
  pending: null,
  unsent: null,
  thinking: false,
  news: null,
  status: "bot",
  busy: false,
  error: null,
};

const clean = ({ id, role, text, citations }: Message): Message => ({ id, role, text, citations });

export function reduce(s: State, a: Action): State {
  const p = s.pending;
  switch (a.type) {
    case "sent":
      return { ...s, pending: { text: a.text, nonce: a.nonce }, busy: false, error: null };
    case "history": {
      const messages = a.messages.map(clean);
      const known = new Set(s.messages.map((m) => m.id));
      // an engine restart forgets the nonces, so a new row with the same text also counts
      const saved =
        p &&
        (a.saved.includes(p.nonce) ||
          messages.some((m) => m.role === "customer" && m.text === p.text && !known.has(m.id)));
      const waiting = p && !saved && a.waiting.includes(p.nonce);
      return {
        ...s,
        messages,
        status: a.status,
        draft: "",
        pending: waiting ? p : null,
        unsent: p && !saved && !waiting ? p.text : s.unsent,
        // running with a reply already last means that turn is just finishing
        thinking: a.status === "bot" && a.running && messages.at(-1)?.role === "customer",
      };
    }
    case "delta":
      return { ...s, draft: s.draft + a.text };
    case "message": {
      const pending = p && a.nonce === p.nonce ? null : p;
      if (s.messages.some((m) => m.id === a.id)) return { ...s, pending };
      const message = clean(a);
      const messages = [...s.messages, message];
      return a.role === "customer"
        ? { ...s, messages, pending, thinking: s.status === "bot" }
        : { ...s, messages, draft: "", thinking: false, news: message };
    }
    case "status":
      return { ...s, status: a.status };
    case "busy":
    case "error": {
      const own = p && (a.nonce === p.nonce || (a.type === "error" && a.history === "failed"));
      if (a.relayed && !own) return { ...s, thinking: false };
      const next = {
        ...s,
        busy: a.type === "busy",
        error: a.type === "error" ? a.code : null,
      };
      const idle = a.relayed || (a.type === "error" && a.history === "failed");
      return own
        ? // refused before it was saved: the text goes back to the composer, other turns go on
          { ...next, pending: null, unsent: p.text, ...(idle && { draft: "", thinking: false }) }
        : { ...next, draft: "", thinking: false };
    }
    case "taken":
      return { ...s, unsent: null };
    case "reset":
      return { ...initial, unsent: p?.text ?? null, error: a.error ?? null };
  }
}

/** Reply text split on its [cN] markers: strings, and the 1-based number of each known source. */
export function parts(text: string, citations: readonly Citation[]): (string | number)[] {
  return text
    .replace(/\[c?\d*$/, "") // a marker still being streamed
    .split(/\[(c\d+)\]/)
    .flatMap((p, i): (string | number)[] => {
      if (i % 2 === 0) return p ? [p] : [];
      const n = citations.findIndex((c) => c.ref === p) + 1;
      return n ? [n] : [];
    });
}

/** The engine refuses longer messages (LIMIT.messageChars). */
export const MAX_CHARS = 1000;

/** Owner rule: numbers are shown as 0-9, including the ones a customer types. */
export const digits = (s: string) =>
  s
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 0xf))
    .replaceAll("\u066b", ".")
    .replaceAll("\u066c", ",");

const LATIN = /\p{Script=Latin}/u;

/**
 * Text split so every odd item must be isolated left-to-right, or RTL text reverses its parts:
 * dates, times, ranges and spaced phones. Plain numbers and anything attached to a Latin word
 * ("5G", "AED 35", "TKT-1024") already render correctly and break when isolated.
 * One forward scan over runs of digits, so it stays linear on hostile input.
 */
export function numbers(s: string): string[] {
  const out: string[] = [];
  let from = 0;
  const isolate = (at: number, len: number) => {
    out.push(s.slice(from, at), s.slice(at, at + len));
    from = at + len;
  };
  // "." "," ":" "/" belong to a number only when a digit follows
  for (const m of s.matchAll(/\+?\d(?:[\d-]|[.,:/](?=\d))*(?:[  ]\d(?:[\d-]|[.,:/](?=\d))*)*/g)) {
    const run = m[0].replace(/-+$/, "");
    if (LATIN.test(s.slice(Math.max(0, m.index - 2), m.index))) continue;
    if (/^[.,:/-]?\p{Script=Latin}/u.test(s.slice(m.index + run.length, m.index + run.length + 2)))
      continue;
    // a UAE or international phone: its groups stay together
    const phone = run.match(/^(?:\+|0|971|800|600)[\d-]*(?:[  ][\d-]+(?![\d.,:/-]))*/)?.[0] ?? "";
    const count = phone.replace(/\D/g, "").length;
    const isPhone = /^\+|[  ]/.test(phone) && count >= 7 && count <= 15;
    if (isPhone) isolate(m.index, phone.length);
    const rest = isPhone ? phone.length : 0;
    for (const part of run.slice(rest).matchAll(/[^  ]+/g))
      if (/\d[-/:]\d/.test(part[0])) isolate(m.index + rest + part.index, part[0].length);
  }
  return [...out, s.slice(from)];
}
