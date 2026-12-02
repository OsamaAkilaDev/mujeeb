import { env } from "cloudflare:test";
import { createDb } from "@mujeeb/db";
import { expect, test } from "vitest";
import type { Deps } from "../src/deps.ts";
import { resetDemo } from "../src/reset.ts";

test("deletes old demo conversations and leaves recent ones and non-demo tenants alone", async () => {
  const db = createDb(env);
  const mk = (demo: boolean) =>
    db.tenant.create({
      data: {
        slug: `reset-${crypto.randomUUID().slice(0, 8)}`,
        name: "Reset",
        customers: { create: { name: "C", demo } },
      },
    });
  const [a, b, plain] = [await mk(true), await mk(true), await mk(false)];
  const old = new Date(Date.now() - 25 * 3600_000);
  const seed = async (tenantId: string, createdAt?: Date) => {
    const c = await db.conversation.create({ data: { tenantId, createdAt }, select: { id: true } });
    await db.message.create({
      data: { tenantId, conversationId: c.id, role: "customer", content: "hi" },
    });
    return c;
  };
  try {
    const oldA = await seed(a.id, old);
    const newA = await seed(a.id);
    await seed(b.id, old);
    const oldPlain = await seed(plain.id, old);
    const calls: { url: string; key: string | null }[] = [];
    const real = db.conversation.deleteMany.bind(db.conversation);
    // tenant a's delete throws: tenant b must still be processed
    db.conversation.deleteMany = ((args: { where: { tenantId: string } }) => {
      if (args.where.tenantId === a.id) throw new Error("boom");
      return real(args as never);
    }) as never;
    const deps = {
      db,
      fetch: async (url: string, init: RequestInit) => {
        calls.push({ url, key: new Headers(init.headers).get("x-api-key") });
        return new Response("{}");
      },
      env: { TELCO_API_URL: "http://telco.test", TELCO_API_KEY: "k" },
    } as unknown as Deps;
    await resetDemo(deps, [a.id, b.id, plain.id]);
    db.conversation.deleteMany = real;
    const left = (
      await db.conversation.findMany({ where: { tenantId: { in: [a.id, b.id, plain.id] } } })
    ).map((c) => c.id);
    expect(left.sort()).toEqual([oldA.id, newA.id, oldPlain.id].sort());
    expect(calls).toEqual([{ url: "http://telco.test/reset", key: "k" }]);
  } finally {
    await db.tenant.deleteMany({ where: { id: { in: [a.id, b.id, plain.id] } } });
  }
});
