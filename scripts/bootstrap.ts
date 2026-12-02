// One-command local setup: `pnpm bootstrap`. Safe to re-run.
// .env (repo root) is the single place for secrets; each Worker's .dev.vars is generated from it.
// `pnpm bootstrap --prod` only migrates + seeds the prod database (DATABASE_URL_PROD).
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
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
  // Generated once and kept in .env; never printed.
  for (const key of ["SESSION_SECRET", "ADMIN_KEY"]) {
    if (env[key]) continue;
    env[key] = randomBytes(32).toString("base64url");
    appendFileSync(".env", `\n${key}=${env[key]}\n`);
    console.log(`  Generated ${key} in .env`);
  }
  // Cloudflare's documented always-pass Turnstile pair; only when missing, only for local.
  for (const [key, value] of Object.entries({
    TURNSTILE_SITEKEY: "1x00000000000000000000AA",
    TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
  })) {
    if (env[key]) continue;
    env[key] = value;
    appendFileSync(".env", `\n${key}=${value}\n`);
    console.log(`  Wrote the Turnstile test ${key} to .env`);
  }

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
      "SESSION_SECRET",
      "ADMIN_KEY",
      "TURNSTILE_SECRET",
      "TURNSTILE_SITEKEY",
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
  demo = false,
) {
  const identity = await db.customerIdentity.findUnique({
    where: { tenantId_channel_externalId: { tenantId, channel: "phone", externalId: phone } },
  });
  if (identity) {
    await db.customer.update({
      where: { id: identity.customerId },
      data: { name, telcoCustomerId, demo },
    });
    return;
  }
  const customer = await db.customer.create({ data: { tenantId, name, telcoCustomerId, demo } });
  await db.customerIdentity.create({
    data: { tenantId, customerId: customer.id, channel: "phone", externalId: phone },
  });
}

const rimal = await upsertTenant("rimal", "Rimal Telecom", "ar-AE");
// Demo personas: the customers a visitor may act as (Arabic-speaking Fatima and Ahmed, English-speaking Sara).
const personas = new Set(["c_fatima", "c_ahmed", "c_sara"]);
for (const [id, name, phone] of telcoCustomers) {
  await upsertCustomer(rimal.id, name, phone, id, personas.has(id));
}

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
// Rimal's actions: data, not code. `{base}` is TELCO_API_URL; `{customer}` and a write's customerId
// are always the verified customer (the engine fills them), so no inputSchema names a customer.
const obj = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const rimalActions = [
  {
    name: "get_account",
    description: "Get the verified customer's account: plan, plan type, balance owed and area.",
    method: "GET",
    urlTemplate: "{base}/customers/{customer}",
    inputSchema: obj({}),
    outputFields: ["name", "plan", "planType", "balanceAed", "language", "emirate", "area"],
    kind: "read",
    requiresOtp: true,
  },
  {
    name: "list_bills",
    description: "List the verified customer's bills, newest first.",
    method: "GET",
    urlTemplate: "{base}/customers/{customer}/bills",
    inputSchema: obj({}),
    outputFields: ["id", "period", "amountAed", "status", "dueDate"],
    kind: "read",
    requiresOtp: true,
  },
  {
    name: "order_status",
    description: "Get the status of one of the verified customer's orders (SIM, device or fiber).",
    method: "GET",
    urlTemplate: "{base}/orders/{id}",
    inputSchema: obj({ id: { type: "string", pattern: "^o_[A-Za-z0-9]+$", maxLength: 40 } }),
    outputFields: ["id", "type", "item", "status", "eta"],
    kind: "read",
    requiresOtp: true,
  },
  {
    name: "check_outage",
    description: "List active outages in an area (e.g. Al Barsha).",
    method: "GET",
    urlTemplate: "{base}/outages",
    inputSchema: obj({ area: { type: "string", minLength: 1, maxLength: 100 } }),
    outputFields: ["emirate", "area", "service", "status", "eta", "description"],
    kind: "read",
    requiresOtp: false,
  },
  {
    name: "book_appointment",
    description: "Book a fiber install or technician visit for the verified customer.",
    method: "POST",
    urlTemplate: "{base}/appointments",
    inputSchema: obj({
      type: { type: "string", enum: ["fiber_install", "technician"] },
      slot: {
        type: "string",
        format: "date-time",
        description: "ISO 8601, e.g. 2026-12-03T09:00:00Z",
      },
    }),
    outputFields: ["id", "type", "slot", "status"],
    kind: "write",
    requiresOtp: true,
  },
  {
    name: "create_ticket",
    description: "Open a support ticket for the verified customer.",
    method: "POST",
    urlTemplate: "{base}/tickets",
    inputSchema: obj({
      category: { type: "string", minLength: 1, maxLength: 50 },
      description: { type: "string", minLength: 1, maxLength: 2000 },
    }),
    outputFields: ["id", "category", "status", "createdAt"],
    kind: "write",
    requiresOtp: true,
  },
  {
    name: "apply_credit",
    description: "Apply a goodwill credit (AED) to the verified customer's balance.",
    method: "POST",
    urlTemplate: "{base}/credits",
    inputSchema: obj({
      amountAed: { type: "number", exclusiveMinimum: 0, maximum: 500, multipleOf: 0.01 },
      reason: { type: "string", minLength: 1, maxLength: 200 },
    }),
    outputFields: ["id", "amountAed", "reason", "createdAt"],
    kind: "write",
    requiresOtp: true,
    idempotent: true,
    approvalField: "amountAed",
    approvalMax: 50,
  },
] as const;
for (const a of rimalActions) {
  const data = { ...a, authEnv: "TELCO_API_KEY", outputFields: [...a.outputFields] };
  await db.action.upsert({
    where: { tenantId_name: { tenantId: rimal.id, name: a.name } },
    update: data,
    create: { ...data, tenantId: rimal.id },
  });
}

await publishConfig(wadi.id, wadiConfig);

// Knowledge docs -> pending Sources; the engine's cron sweep indexes them. Changed content and failed sources re-queue.
for (const file of readdirSync("scripts/knowledge").filter((f) => f.endsWith(".md"))) {
  const content = readFileSync(`scripts/knowledge/${file}`, "utf8");
  // visitors see the title on source cards; sources seeded earlier were titled by file name
  const slug = file.replace(/\.md$/, "");
  const title = content.match(/^# (.+)$/m)?.[1]?.trim() ?? slug;
  const existing = await db.source.findFirst({
    where: { tenantId: rimal.id, title: { in: [title, slug] } },
  });
  if (existing && existing.title !== title)
    await db.source.update({ where: { id: existing.id }, data: { title } });
  if (!existing) {
    await db.source.create({ data: { tenantId: rimal.id, kind: "faq", title, content } });
  } else if (existing.content !== content || existing.status === "error") {
    await db.source.update({ where: { id: existing.id }, data: { content, status: "pending" } });
  }
}

const counts = await Promise.all([db.tenant.count(), db.customer.count()]);
console.log(`\n✓ Ready. ${counts[0]} tenants, ${counts[1]} customers. Run \`pnpm dev\`.`);
if (!env.GROQ_API_KEY)
  console.log("  Note: GROQ_API_KEY is empty, so /health reports it until you add one.");
await db.$disconnect();
