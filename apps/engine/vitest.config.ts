import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Tests never call Workers AI; don't require a Cloudflare login to run them.
      remoteBindings: false,
      miniflare: {
        bindings: {
          DATABASE_URL: "postgresql://test",
          GROQ_API_KEY: "test",
          TELCO_API_URL: "http://telco.test",
          TELCO_API_KEY: "test",
        },
      },
    }),
  ],
  // first run transforms Prisma's generated client; give a cold cache room
  test: { testTimeout: 15_000 },
});
