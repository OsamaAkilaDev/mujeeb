import { expect, test } from "vitest";
import { chunk } from "../src/knowledge/chunk.ts";
import { normalizeArabic } from "../src/knowledge/normalize.ts";

test("normalizeArabic unifies letters and strips diacritics", () => {
  expect(normalizeArabic("أَهْلاً بالمكتبة")).toBe("اهلا بالمكتبه");
});

test("chunk splits a long doc at headings, each chunk starts with its heading", () => {
  const section = (h: string) =>
    `## ${h}\n\n${Array.from({ length: 50 }, (_, i) => `${`word${i} `.repeat(15).trim()}.`).join(" ")}`;
  const chunks = chunk(["# Doc", section("One"), section("Two"), section("Three")].join("\n\n"));
  expect(chunks.length).toBeGreaterThanOrEqual(4);
  for (const c of chunks) expect(c).toMatch(/^#{1,6} (Doc|One|Two|Three)/);
});
