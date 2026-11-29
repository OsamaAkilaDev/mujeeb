import { createDb, type PrismaClient } from "@mujeeb/db";
import { type ChainEntry, modelChain, type Tier } from "./llm/router.ts";

export type Deps = {
  db: PrismaClient;
  embed(texts: string[]): Promise<number[][]>;
  fetch: typeof fetch;
  /** Pushes an event to the conversation socket (wired to the DO broadcast in Task 8). */
  emit(event: { type: string; [k: string]: unknown }): void;
  /** Model fallback chain per tier (tests pass mock models). */
  chain(tier: Tier): ChainEntry[];
  /** Keeps background work (span writes) alive past the response; Task 8 wires ctx.waitUntil. */
  waitUntil(p: Promise<unknown>): void;
  /** String env values only (secrets + URLs); bindings stay out. */
  env: { TELCO_API_URL: string; [key: string]: string | undefined };
};

export const depsFromEnv = (env: Env): Deps => ({
  db: createDb(env),
  async embed(texts) {
    const res = await env.AI.run("@cf/baai/bge-m3", { text: texts });
    return (res as { data: number[][] }).data;
  },
  fetch: (input, init) => fetch(input, init),
  emit: () => {},
  chain: (tier) => modelChain(env, tier),
  waitUntil: (p) => void p.catch(() => {}),
  env: {
    ...Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === "string")),
    TELCO_API_URL: env.TELCO_API_URL,
  },
});
