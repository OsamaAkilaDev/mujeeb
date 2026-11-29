import { createDb, type PrismaClient } from "@mujeeb/db";

export type Deps = {
  db: PrismaClient;
  embed(texts: string[]): Promise<number[][]>;
};

export const depsFromEnv = (env: Env): Deps => ({
  db: createDb(env),
  async embed(texts) {
    const res = await env.AI.run("@cf/baai/bge-m3", { text: texts });
    return (res as { data: number[][] }).data;
  },
});
