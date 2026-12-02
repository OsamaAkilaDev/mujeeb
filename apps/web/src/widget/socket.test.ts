import { expect, test, vi } from "vitest";
import { connect } from "./socket.ts";

test("a socket the server closed for abuse waits 30s; an expired one ends the session", async () => {
  vi.useFakeTimers();
  const opened: { onclose(e: object): void }[] = [];
  class Fake {
    onclose = (_: object) => {};
    constructor() {
      opened.push(this);
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", Fake);
  vi.stubGlobal("location", { origin: "http://x" });
  const expired = vi.fn();
  const token = `${btoa(JSON.stringify({ exp: Date.now() + 1e7 }))}.sig`;
  connect({ id: "c", token }, "chat", { event() {}, expired });

  opened[0]?.onclose({ code: 1008, reason: "too many refused messages" });
  await vi.advanceTimersByTimeAsync(29_000);
  expect(opened).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(opened).toHaveLength(2);
  expect(expired).not.toHaveBeenCalled();

  opened[1]?.onclose({ code: 1008, reason: "expired" });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(opened).toHaveLength(2);
  expect(expired).toHaveBeenCalledOnce();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
