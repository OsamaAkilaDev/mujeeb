import { env } from "cloudflare:test";
import { expect, test } from "vitest";
import app from "../src/index.ts";

test("health is ok when all env is set", async () => {
  const res = await app.fetch(new Request("https://e/health"), env);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});

test("health lists missing env", async () => {
  const res = await app.fetch(new Request("https://e/health"), { ...env, GROQ_API_KEY: "" });
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({ ok: false, missing: ["GROQ_API_KEY"] });
});
