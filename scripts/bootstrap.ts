// One-command local setup: `pnpm bootstrap`. Safe to re-run.
// .env (repo root) is the single place for secrets; each Worker's .dev.vars is generated from it.
// `pnpm bootstrap --prod` only migrates + seeds the prod database (DATABASE_URL_PROD).
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { parseConfig } from "../apps/engine/src/agent/config.ts";
import { customers as telcoCustomers } from "../apps/mock-telco/src/seed.ts";
import { createDb } from "../packages/db/src/index.ts";
import { rimalConfig, wadiConfig } from "./configs.ts";

const step = (msg: string) => console.log(`\n→ ${msg}`);
const prod = process.argv.includes("--prod");
let databaseUrl = "";
// DATABASE_URL in the child env wins over .env (dotenv never overrides), so --prod targets prod.
const run = (cmd: string, cwd = ".") =>
  execSync(cmd, { cwd, stdio: "inherit", env: { ...process.env, DATABASE_URL: databaseUrl } });
const fail = (msg: string): never => {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
};

step("Checking .env");
if (!existsSync(".env")) {
  copyFileSync(".env.example", ".env");
  fail("Created .env from .env.example. Fill in DATABASE_URL (free Neon project), then re-run.");
}
const env = parseEnv(readFileSync(".env", "utf8")) as Record<string, string | undefined>;
const urlKey = prod ? "DATABASE_URL_PROD" : "DATABASE_URL";
databaseUrl = env[urlKey] ?? "";
if (!databaseUrl) {
  fail(
    `${urlKey} is empty in .env. Create a free Neon project (neon.com) and paste its connection string.`,
  );
}

if (!prod) {
  step("Writing .dev.vars for each Worker");
  const devVars = (keys: string[]) => `${keys.map((k) => `${k}=${env[k] ?? ""}`).join("\n")}\n`;
  writeFileSync(
    "apps/engine/.dev.vars",
    devVars([
      "DATABASE_URL",
      "GROQ_API_KEY",
      "GEMINI_API_KEY",
      "OPENROUTER_API_KEY",
      "TELCO_API_URL",
      "TELCO_API_KEY",
    ]),
  );
  writeFileSync("apps/mock-telco/.dev.vars", devVars(["TELCO_API_KEY"]));
}

step(`Migrating Postgres (${prod ? "prod" : "dev"}) and generating the Prisma client`);
run("pnpm exec prisma migrate deploy", "packages/db");
run("pnpm exec prisma generate", "packages/db");

if (!prod) {
  step(
    "Generating Worker types and migrating the local telco D1 (it seeds itself on first request)",
  );
  run("pnpm exec wrangler types", "apps/engine");
  run("pnpm exec wrangler types", "apps/mock-telco");
  run("pnpm exec wrangler d1 migrations apply mock-telco --local", "apps/mock-telco");
}

step("Seeding demo tenants");
const db = createDb({ DATABASE_URL: databaseUrl });

async function upsertTenant(slug: string, name: string, defaultLocale: string) {
  return db.tenant.upsert({
    where: { slug },
    update: { name, defaultLocale },
    create: { slug, name, defaultLocale },
  });
}

async function upsertCustomer(
  tenantId: string,
  name: string,
  phone: string,
  telcoCustomerId?: string,
) {
  const identity = await db.customerIdentity.findUnique({
    where: { tenantId_channel_externalId: { tenantId, channel: "phone", externalId: phone } },
  });
  if (identity) {
    await db.customer.update({
      where: { id: identity.customerId },
      data: { name, telcoCustomerId },
    });
    return;
  }
  const customer = await db.customer.create({ data: { tenantId, name, telcoCustomerId } });
  await db.customerIdentity.create({
    data: { tenantId, customerId: customer.id, channel: "phone", externalId: phone },
  });
}

const rimal = await upsertTenant("rimal", "Rimal Telecom", "ar-AE");
for (const [id, name, phone] of telcoCustomers) await upsertCustomer(rimal.id, name, phone, id);

// A second brand on the same platform, to prove tenant isolation in the demo.
const wadi = await upsertTenant("wadi", "Wadi Mobile", "en-AE");
for (const [name, phone] of [
  ["Fatima Al Mansoori", "+971501234567"], // same person, different company: must stay separate
  ["Hassan Darwish", "+971581112233"],
  ["Grace Lee", "+971582223344"],
] as const) {
  await upsertCustomer(wadi.id, name, phone);
}

// One published AgentConfig per tenant: unchanged -> leave; changed -> archive old, publish new.
async function publishConfig(tenantId: string, raw: unknown) {
  const config = parseConfig(raw);
  const current = await db.configVersion.findFirst({
    where: { tenantId, status: "published" },
    orderBy: { createdAt: "desc" },
  });
  if (current && JSON.stringify(parseConfig(current.config)) === JSON.stringify(config)) return;
  await db.configVersion.updateMany({
    where: { tenantId, status: "published" },
    data: { status: "archived" },
  });
  await db.configVersion.create({ data: { tenantId, status: "published", config } });
}
await publishConfig(rimal.id, rimalConfig);
await publishConfig(wadi.id, wadiConfig);

// Knowledge docs -> pending Sources; the engine's cron sweep indexes them. Changed content re-queues.
for (const file of readdirSync("scripts/knowledge").filter((f) => f.endsWith(".md"))) {
  const content = readFileSync(`scripts/knowledge/${file}`, "utf8");
  const title = file.replace(/\.md$/, "");
  const existing = await db.source.findFirst({ where: { tenantId: rimal.id, title } });
  if (!existing) {
    await db.source.create({ data: { tenantId: rimal.id, kind: "faq", title, content } });
  } else if (existing.content !== content) {
    await db.source.update({ where: { id: existing.id }, data: { content, status: "pending" } });
  }
}

const counts = await Promise.all([db.tenant.count(), db.customer.count()]);
console.log(`\n✓ Ready. ${counts[0]} tenants, ${counts[1]} customers. Run \`pnpm dev\`.`);
if (!env.GROQ_API_KEY)
  console.log("  Note: GROQ_API_KEY is empty, so /health reports it until you add one.");
await db.$disconnect();
