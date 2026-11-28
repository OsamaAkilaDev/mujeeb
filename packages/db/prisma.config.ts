import { config } from "dotenv";
import { defineConfig } from "prisma/config";

config({ path: "../../.env", quiet: true });

// Migrations need a direct connection: Neon's pooler (PgBouncer, transaction mode) breaks
// Prisma's advisory locks. Neon's direct host is the pooled host without "-pooler".
const url = process.env.DATABASE_URL?.replace("-pooler.", ".");

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url },
});
