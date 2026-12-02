import type { Action } from "./state.ts";

export type Session = { id: string; token: string };

/** The token is `base64url(JSON).signature`; its payload carries the expiry. */
export function expired(token: string) {
  try {
    const body = (token.split(".")[0] ?? "").replaceAll("-", "+").replaceAll("_", "/");
    return Number(JSON.parse(atob(body)).exp) <= Date.now();
  } catch {
    return true;
  }
}

/** A conversation socket that reconnects with backoff until closed or the session expires. */
export function connect(
  { id, token }: Session,
  role: "chat" | "phone",
  on: {
    event(e: Action & { type: string }): void;
    online?(up: boolean): void;
    expired?(): void;
  },
) {
  let ws: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  let closed = false;
  // A refused token looks like any failed connection. After 5 failures, if the server itself is up,
  // one more immediate try decides; a failure there means the session is dead.
  let lastChance = false;
  const serverUp = () =>
    fetch("/health", { signal: AbortSignal.timeout(5000) })
      .then(async (r) => (await r.json()).ok === true)
      .catch(() => false);
  const open = () => {
    // never synchronously: the caller must have the connection before it is told to drop it
    if (expired(token)) return void queueMicrotask(() => closed || on.expired?.());
    const url = `${location.origin.replace(/^http/, "ws")}/conversations/${id}/ws?role=${role}`;
    ws = new WebSocket(url, ["mujeeb", token]);
    ws.onopen = () => {
      tries = 0;
      lastChance = false;
      on.online?.(true);
    };
    ws.onmessage = (m) => on.event(JSON.parse(String(m.data)));
    ws.onclose = async (e) => {
      if (closed) return;
      on.online?.(false);
      if (lastChance || (e.code === 1008 && e.reason === "expired")) return on.expired?.();
      // closed for too many refused messages: stay away for a while, whatever the count so far
      if (e.code === 1008) {
        timer = setTimeout(open, 30_000);
        return;
      }
      if (tries >= 5 && (await serverUp())) {
        lastChance = true;
        if (!closed) open();
        return;
      }
      if (closed) return;
      timer = setTimeout(open, Math.min(30_000, 1000 * 2 ** tries++));
    };
  };
  open();
  return {
    send(data: unknown) {
      if (ws?.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(data));
      return true;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      ws?.close();
    },
  };
}
