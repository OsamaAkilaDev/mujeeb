import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "./generated/prisma/client.ts";

export function createDb(env: { DATABASE_URL: string }): PrismaClient {
  return new PrismaClient({ adapter: new PrismaNeon({ connectionString: env.DATABASE_URL }) });
}
