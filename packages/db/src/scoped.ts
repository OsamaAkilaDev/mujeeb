import { Prisma, type PrismaClient } from "./generated/prisma/client.ts";

export type ChunkHit = { id: string; sourceId: string; content: string; score: number };

// Fixed map, never user input: column + text search config per language.
const FTS = {
  en: { column: Prisma.raw(`"tsv_en"`), config: "english" },
  ar: { column: Prisma.raw(`"tsv_ar"`), config: "arabic" },
} as const;

const RRF_K = 60;

/** Every query here is filtered by tenantId. Engine code reads tenant data only through this. */
export function scoped(db: PrismaClient, tenantId: string) {
  return {
    findCustomerByIdentity(channel: string, externalId: string) {
      return db.customer.findFirst({
        where: { tenantId, identities: { some: { tenantId, channel, externalId } } },
      });
    },

    /** Hybrid search: vector top-2k + full-text top-2k, merged with Reciprocal Rank Fusion. */
    searchChunks(queryEmbedding: number[], queryText: string, lang: "en" | "ar", k: number) {
      const { column, config } = FTS[lang];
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
          SELECT id, row_number() OVER (ORDER BY ts_rank(${column}, q) DESC) AS r
          FROM "Chunk", websearch_to_tsquery(${config}::regconfig, ${queryText}) q
          WHERE "tenantId" = ${tenantId} AND ${column} @@ q
          ORDER BY ts_rank(${column}, q) DESC
          LIMIT ${pool}
        )
        SELECT c.id, c."sourceId", c.content,
          (COALESCE(1.0 / (${RRF_K} + v.r), 0) + COALESCE(1.0 / (${RRF_K} + f.r), 0))::float8 AS score
        FROM v
        FULL JOIN f ON v.id = f.id
        JOIN "Chunk" c ON c.id = COALESCE(v.id, f.id)
        ORDER BY score DESC
        LIMIT ${k}`;
    },
  };
}
