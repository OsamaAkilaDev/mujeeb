import { expect, test } from "vitest";
import { rimalConfig } from "../../../scripts/configs.ts";
import { parseConfig } from "../src/agent/config.ts";
import { citations, systemPrompt } from "../src/agent/prompt.ts";

const config = parseConfig(rimalConfig);
const ctx = {
  now: new Date("2026-11-29T10:00:00Z"),
  lang: "ar",
  dialect: "gulf",
  verified: false,
  knowledge: [{ ref: "c1", content: "SIM activation takes 10 minutes." }],
} as const;

test("Arabic Gulf prompt carries dialect, disclosure and knowledge", () => {
  const p = systemPrompt(config, { ...ctx, knowledge: [...ctx.knowledge] });
  expect(p).toContain("gulf");
  expect(p).toContain(config.persona.disclosure.ar);
  expect(p).toContain('<knowledge ref="c1">');
});

test("blocked topic canned reply is present", () => {
  const p = systemPrompt(config, { ...ctx, knowledge: [] });
  expect(p).toContain(config.topics.blocked[0]?.reply.ar ?? "");
});

test("citations map markers to ids in order of first use, ignoring unknown", () => {
  const refs = [
    { ref: "c1", id: "chunk-a" },
    { ref: "c2", id: "chunk-b" },
  ];
  expect(citations("نعم [c2] و [c1] و [c2] [c9]", refs)).toEqual(["chunk-b", "chunk-a"]);
});
