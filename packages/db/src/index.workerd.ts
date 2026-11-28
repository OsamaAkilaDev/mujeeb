// Entry for Cloudflare Workers (package.json "workerd" condition). Same API as index.ts.
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "./generated/prisma-workerd/client.ts";

export function createDb(env: { DATABASE_URL: string }): PrismaClient {
  return new PrismaClient({ adapter: new PrismaNeon({ connectionString: env.DATABASE_URL }) });
}

export * from "./generated/prisma-workerd/client.ts";
export { type ChunkHit, scoped } from "./scoped.ts";
