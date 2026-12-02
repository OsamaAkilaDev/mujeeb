import { vi } from "vitest";
import { siteverify } from "./turnstile-stub.ts";

// No engine test may reach the real Turnstile: its URL is answered here, everything else passes through.
const real = globalThis.fetch;
vi.spyOn(globalThis, "fetch").mockImplementation(((u: never, i?: RequestInit) =>
  String(u).includes("challenges.cloudflare.com") ? siteverify(u, i) : real(u, i)) as never);
