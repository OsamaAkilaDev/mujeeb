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
  // A token the server refuses looks like any failed connection. If the server itself is up, give up.
  const refused = async () =>
    tries >= 5 &&
    (await fetch("/health")
      .then((r) => r.ok)
      .catch(() => false));
  const open = () => {
    if (expired(token)) return on.expired?.();
    const url = `${location.origin.replace(/^http/, "ws")}/conversations/${id}/ws?role=${role}`;
    ws = new WebSocket(url, ["mujeeb", token]);
    ws.onopen = () => {
      tries = 0;
      on.online?.(true);
    };
    ws.onmessage = (m) => on.event(JSON.parse(String(m.data)));
    ws.onclose = async () => {
      if (closed) return;
      on.online?.(false);
      if ((await refused()) && !closed) return on.expired?.();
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
