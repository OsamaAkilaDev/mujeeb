import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Gate tests write audit rows to the dev Neon database, like packages/db's tests.
const rootEnv = parseEnv(readFileSync(`${import.meta.dirname}/../../.env`, "utf8"));

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Tests never call Workers AI; don't require a Cloudflare login to run them.
      remoteBindings: false,
      miniflare: {
        bindings: {
          DATABASE_URL: rootEnv.DATABASE_URL ?? "",
          GROQ_API_KEY: "test",
          TELCO_API_URL: "http://telco.test",
          TELCO_API_KEY: "test",
          SESSION_SECRET: "test-session-secret",
          ADMIN_KEY: "test-admin-key",
          // Cloudflare's documented always-pass test secret; test/setup.ts answers siteverify, so no test reaches Turnstile
          TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
          TURNSTILE_SITEKEY: "1x00000000000000000000AA",
        },
      },
    }),
  ],
  // first run transforms Prisma's generated client; give a cold cache room
  test: { setupFiles: ["./test/setup.ts"], testTimeout: 15_000, hookTimeout: 60_000 },
});
