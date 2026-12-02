import { env } from "cloudflare:test";
import { createDb } from "@mujeeb/db";
import { expect, test } from "vitest";
import type { Deps } from "../src/deps.ts";
import { chunk } from "../src/knowledge/chunk.ts";
import { indexSource, searchKnowledge } from "../src/knowledge/ingest.ts";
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

test("an Arabic source is matched on normalized text but returned in its original spelling", async () => {
  const db = createDb(env);
  const { id: tenantId } = await db.tenant.create({
    data: { slug: `know-${crypto.randomUUID().slice(0, 8)}`, name: "Knowledge" },
  });
  try {
    const original = "يمكنك إلغاء الباقةِ في أيّ وقت.";
    const source = await db.source.create({
      data: { tenantId, kind: "faq", title: "إلغاء", content: original },
    });
    const embedded: string[] = [];
    const deps = {
      db,
      embed: async (texts: string[]) => {
        embedded.push(...texts);
        return texts.map(() => [1, ...Array(1023).fill(0)]);
      },
    } as unknown as Deps;
    await indexSource(deps, tenantId, source);
    const hits = await searchKnowledge(deps, tenantId, "الباقة", "ar");
    expect(hits.map((h) => h.content)).toEqual([original]);
    expect(hits[0]?.score).toBeGreaterThan(1.5 / 61); // full text matched too, not only the vector
    expect(embedded).toEqual([normalizeArabic(original), "الباقه"]);
  } finally {
    await db.tenant.delete({ where: { id: tenantId } });
  }
});
