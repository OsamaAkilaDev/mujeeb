import { afterAll, beforeAll, expect, test } from "vitest";
import { createDb, scoped } from "../src/index.ts";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL missing — see .env.example");
const db = createDb({ DATABASE_URL: url });

const run = crypto.randomUUID().slice(0, 8);
let A = "";
let B = "";

// 1024-dim unit vector with 1 at index i
const e = (i: number) => Array.from({ length: 1024 }, (_, j) => (j === i ? 1 : 0));

beforeAll(async () => {
  for (const tag of ["a", "b"]) {
    const t = await db.tenant.create({ data: { slug: `test-${run}-${tag}`, name: `Test ${tag}` } });
    const c = await db.customer.create({ data: { tenantId: t.id, name: `Fatima ${tag}` } });
    await db.customerIdentity.create({
      data: { tenantId: t.id, customerId: c.id, channel: "web", externalId: "fatima@example.com" },
    });
    if (tag === "a") A = t.id;
    else B = t.id;
  }

  const source = await db.source.create({ data: { tenantId: A, kind: "faq", title: "FAQ" } });
  const chunks = [
    { content: "Fiber installation takes 3 days", lang: "en", vec: e(0) },
    { content: "انقطاع الخدمة في المنطقة", lang: "ar", vec: e(1) },
  ];
  for (const c of chunks) {
    const row = await db.chunk.create({
      data: { tenantId: A, sourceId: source.id, content: c.content, lang: c.lang },
    });
    await db.$executeRaw`UPDATE "Chunk" SET embedding = ${JSON.stringify(c.vec)}::vector WHERE id = ${row.id}`;
  }
});

afterAll(async () => {
  await db.tenant.deleteMany({ where: { slug: { startsWith: `test-${run}` } } });
});

test("customer lookup is tenant-scoped", async () => {
  expect((await scoped(db, A).findCustomerByIdentity("web", "fatima@example.com"))?.tenantId).toBe(
    A,
  );
  expect((await scoped(db, B).findCustomerByIdentity("web", "fatima@example.com"))?.tenantId).toBe(
    B,
  );
  expect(await scoped(db, A).findCustomerByIdentity("web", "nobody@example.com")).toBeNull();
});

test("hybrid search finds vector match and arabic inflection", async () => {
  const v = await scoped(db, A).searchChunks(e(0), "fiber", "en", 1);
  expect(v[0]?.content).toContain("Fiber");

  // e(5) is orthogonal to both chunks, so with k=1 only the FTS match can lift the Arabic chunk to the top.
  // "الانقطاع" (with article) stems to the same root as "انقطاع"; bare plurals like "انقطاعات" don't (see README).
  const a = await scoped(db, A).searchChunks(e(5), "الانقطاع", "ar", 1);
  expect(a[0]?.content).toBe("انقطاع الخدمة في المنطقة");

  const other = await scoped(db, B).searchChunks(e(0), "fiber", "en", 5);
  expect(other).toHaveLength(0);
});

test("rejects a child row whose tenantId differs from its parent's", async () => {
  const parent = await db.customer.findFirstOrThrow({ where: { tenantId: A } });
  await expect(
    db.customerIdentity.create({
      data: { tenantId: B, customerId: parent.id, channel: "web", externalId: "cross@example.com" },
    }),
  ).rejects.toMatchObject({ code: "P2003" });
});
