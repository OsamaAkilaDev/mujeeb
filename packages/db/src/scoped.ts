// Type-only import: the same code runs on the Node client and the workerd client.
import type { ActionCallStatus, Prisma, PrismaClient } from "./generated/prisma/client.ts";

export type ChunkHit = {
  id: string;
  sourceId: string;
  title: string;
  content: string;
  score: number;
};

const RRF_K = 60;

/** Every query here is filtered by tenantId. Engine code reads tenant data only through this. */
export function scoped(db: PrismaClient, tenantId: string) {
  return {
    findCustomerByIdentity(channel: string, externalId: string) {
      return db.customer.findFirst({
        where: { tenantId, identities: { some: { tenantId, channel, externalId } } },
      });
    },

    /** Demo personas: the only customers a visitor may act as. */
    async demoPersonas() {
      const rows = await db.customer.findMany({
        where: { tenantId, demo: true },
        select: {
          id: true,
          name: true,
          identities: { where: { channel: "phone" }, select: { externalId: true } },
        },
        orderBy: { name: "asc" },
      });
      return rows.flatMap((r) =>
        r.identities[0] ? [{ id: r.id, name: r.name, phone: r.identities[0].externalId }] : [],
      );
    },

    findCustomer(id: string) {
      return db.customer.findFirst({ where: { id, tenantId } });
    },

    conversationOtp(conversationId: string) {
      return db.conversation.findFirst({
        where: { id: conversationId, tenantId },
        select: { otpLockedUntil: true },
      });
    },

    conversationStatus(conversationId: string) {
      return db.conversation.findFirst({
        where: { id: conversationId, tenantId },
        select: { status: true },
      });
    },

    lockOtp(conversationId: string, until: Date) {
      return db.conversation.updateMany({
        where: { id: conversationId, tenantId },
        data: { otpLockedUntil: until },
      });
    },

    markVerified(conversationId: string, customerId: string) {
      return db.conversation.updateMany({
        where: { id: conversationId, tenantId },
        data: { customerId, verifiedAt: new Date() },
      });
    },

    createConversation(data: { channel: string; configVersionId?: string }) {
      return db.conversation.create({ data: { ...data, tenantId }, select: { id: true } });
    },

    /** Demo cleanup: messages, audit rows, approvals and spans cascade. */
    deleteConversationsBefore(date: Date) {
      return db.conversation.deleteMany({ where: { tenantId, createdAt: { lt: date } } });
    },

    configVersion(id: string) {
      return db.configVersion.findFirst({ where: { id, tenantId } });
    },

    addMessage(row: {
      conversationId: string;
      role: "customer" | "assistant";
      content: string;
      citations?: Prisma.InputJsonValue;
      traceId?: string;
      flagged?: boolean;
    }) {
      return db.message.create({ data: { ...row, tenantId } });
    },

    addSpans(rows: Omit<Prisma.SpanCreateManyInput, "tenantId">[]) {
      return db.span.createMany({ data: rows.map((r) => ({ ...r, tenantId })) });
    },

    publishedConfig() {
      return db.configVersion.findFirst({
        where: { tenantId, status: "published" },
        orderBy: { createdAt: "desc" },
      });
    },

    actions() {
      return db.action.findMany({ where: { tenantId, enabled: true } });
    },

    /** The conversation as people said it, oldest first. Messages the guard flagged are left out. */
    async recentMessages(conversationId: string, n: number) {
      const rows = await db.message.findMany({
        where: {
          tenantId,
          conversationId,
          flagged: false,
          role: { in: ["customer", "assistant", "agent"] },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: n,
      });
      return rows.reverse();
    },

    /** Audit row for one action call; a pending_approval call gets its Approval in the same transaction. */
    async recordActionCall(row: {
      id: string;
      conversationId: string;
      actionName: string;
      input: Prisma.InputJsonValue;
      output?: Prisma.InputJsonValue;
      status: ActionCallStatus;
      reason?: string;
    }) {
      const call = db.actionCall.create({ data: { ...row, tenantId } });
      if (row.status !== "pending_approval") return void (await call);
      const approval = db.approval.create({
        data: { tenantId, conversationId: row.conversationId, actionCallId: row.id },
      });
      await db.$transaction([call, approval]);
    },

    /** Inputs of this conversation's calls to one action that went through or await approval. */
    async spentInputs(conversationId: string, actionName: string) {
      const rows = await db.actionCall.findMany({
        where: { tenantId, conversationId, actionName, status: { in: ["ok", "pending_approval"] } },
        select: { input: true },
      });
      return rows.map((r) => r.input);
    },

    setConversationStatus(
      conversationId: string,
      status: "bot" | "waiting_human" | "human" | "closed",
    ) {
      return db.conversation.updateMany({
        where: { id: conversationId, tenantId },
        data: { status },
      });
    },

    pendingSources() {
      return db.source.findMany({ where: { tenantId, status: "pending" } });
    },

    /**
     * Hybrid search: vector top-2k + full-text top-2k, merged with Reciprocal Rank Fusion.
     * Full text runs one branch per language (guarded by `lang`), so each can use its GIN index.
     */
    searchChunks(queryEmbedding: number[], queryText: string, lang: "en" | "ar", k: number) {
      const vec = JSON.stringify(queryEmbedding);
      const pool = k * 2;
      return db.$queryRaw<ChunkHit[]>`
        WITH v AS (
          SELECT id, row_number() OVER (ORDER BY embedding <=> ${vec}::vector) AS r
          FROM "Chunk"
          WHERE "tenantId" = ${tenantId} AND embedding IS NOT NULL
          ORDER BY embedding <=> ${vec}::vector
          LIMIT ${pool}
        ),
        f AS (
          SELECT id, row_number() OVER (ORDER BY rank DESC) AS r
          FROM (
            SELECT id, ts_rank(tsv_en, q) AS rank
            FROM "Chunk", websearch_to_tsquery('english', ${queryText}) q
            WHERE ${lang} = 'en' AND "tenantId" = ${tenantId} AND tsv_en @@ q
            UNION ALL
            SELECT id, ts_rank(tsv_ar, q) AS rank
            FROM "Chunk", websearch_to_tsquery('arabic', ${queryText}) q
            WHERE ${lang} = 'ar' AND "tenantId" = ${tenantId} AND tsv_ar @@ q
          ) s
          ORDER BY rank DESC
          LIMIT ${pool}
        )
        SELECT c.id, c."sourceId", s.title, COALESCE(c.display, c.content) AS content,
          (COALESCE(1.0 / (${RRF_K} + v.r), 0) + COALESCE(1.0 / (${RRF_K} + f.r), 0))::float8 AS score
        FROM v
        FULL JOIN f ON v.id = f.id
        JOIN "Chunk" c ON c.id = COALESCE(v.id, f.id)
        JOIN "Source" s ON s.id = c."sourceId" AND s."tenantId" = c."tenantId"
        ORDER BY score DESC
        LIMIT ${k}`;
    },
  };
}
