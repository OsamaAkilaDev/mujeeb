import { applyD1Migrations, env } from "cloudflare:test";
import { exports } from "cloudflare:workers";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
await exports.default.fetch(
  new Request("https://t/reset", { method: "POST", headers: { "x-api-key": "test" } }),
);
