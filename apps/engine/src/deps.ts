import { createDb, type PrismaClient } from "@mujeeb/db";

export type Deps = {
  db: PrismaClient;
  embed(texts: string[]): Promise<number[][]>;
  fetch: typeof fetch;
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
  env: {
    ...Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === "string")),
    TELCO_API_URL: env.TELCO_API_URL,
  },
});
