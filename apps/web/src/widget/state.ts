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
  | "start_failed";
/** Socket events, plus what the widget does itself. */
export type Action =
  | { type: "history"; status: Status; messages: readonly Message[] }
  | { type: "delta"; text: string }
  | ({ type: "message" } & Message)
  | { type: "status"; status: Status }
  | { type: "busy" }
  | { type: "error"; code: ErrorCode }
  | { type: "sent"; text: string }
  | { type: "taken" }
  | { type: "reset" };

export type State = {
  messages: Message[];
  /** The reply being streamed. */
  draft: string;
  /** Sent, not confirmed by the server yet. */
  pending: string | null;
  /** Text to put back in the composer because it was never saved. */
  unsent: string | null;
  /** A reply is expected. */
  thinking: boolean;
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
  status: "bot",
  busy: false,
  error: null,
};

const clean = ({ id, role, text, citations }: Message): Message => ({ id, role, text, citations });

export function reduce(s: State, a: Action): State {
  switch (a.type) {
    case "sent":
      return { ...s, pending: a.text, unsent: null, thinking: true, busy: false, error: null };
    case "history": {
      const messages = a.messages.map(clean);
      const saved =
        s.pending && messages.findLast((m) => m.role === "customer")?.text === s.pending;
      return {
        ...s,
        messages,
        status: a.status,
        draft: "",
        pending: null,
        unsent: s.pending && !saved ? s.pending : s.unsent,
        thinking: a.status === "bot" && messages.at(-1)?.role === "customer",
      };
    }
    case "delta":
      return { ...s, draft: s.draft + a.text };
    case "message": {
      if (s.messages.some((m) => m.id === a.id)) return s;
      const messages = [...s.messages, clean(a)];
      return a.role === "customer"
        ? { ...s, messages, pending: null, thinking: s.status === "bot" }
        : { ...s, messages, draft: "", thinking: false };
    }
    case "status":
      return { ...s, status: a.status };
    case "busy":
    case "error":
      // still pending = never saved, so the text goes back to the composer
      return {
        ...s,
        draft: "",
        pending: null,
        unsent: s.pending ?? s.unsent,
        thinking: false,
        busy: a.type === "busy",
        error: a.type === "error" ? a.code : null,
      };
    case "taken":
      return { ...s, unsent: null };
    case "reset":
      return initial;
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

/** Owner rule: numbers are shown as 0-9, including the ones a customer types. */
export const digits = (s: string) => s.replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 0xf));

/** Text split so every odd item is a number, date or phone to isolate left-to-right. */
export const numbers = (s: string) => s.split(/(\+?\d(?:[\d.,:/-]*\d)?)/);
