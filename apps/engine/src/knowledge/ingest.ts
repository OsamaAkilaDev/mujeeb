import { scoped } from "@mujeeb/db";
import type { Deps } from "../deps.ts";
import { chunk } from "./chunk.ts";
import { normalizeArabic } from "./normalize.ts";

const hasArabic = (s: string) => /[؀-ۿ]/.test(s);

const sha256 = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

type SourceRow = { id: string; content: string | null; contentHash: string | null; status: string };

/** Re-index one source. Returns the chunk count (0 if unchanged and already ready). */
export async function indexSource(deps: Deps, tenantId: string, source: SourceRow) {
  const { db } = deps;
  const raw = source.content ?? "";
  const hash = await sha256(raw);
  if (source.status === "ready" && source.contentHash === hash) return 0;

  const pieces = chunk(normalizeArabic(raw));
  const vectors: number[][] = [];
  for (let i = 0; i < pieces.length; i += 20) {
    vectors.push(...(await deps.embed(pieces.slice(i, i + 20))));
  }

  // One transaction: a dropped connection must not leave a partial chunk set searchable.
  await db.$transaction(
    async (tx) => {
      await tx.chunk.deleteMany({ where: { tenantId, sourceId: source.id } });
      for (const [i, content] of pieces.entries()) {
        const id = crypto.randomUUID();
        const lang = hasArabic(content) ? "ar" : "en";
        await tx.$executeRaw`
          INSERT INTO "Chunk" (id, "tenantId", "sourceId", content, lang, embedding)
          VALUES (${id}, ${tenantId}, ${source.id}, ${content}, ${lang}, ${JSON.stringify(vectors[i])}::vector)`;
      }
      await tx.source.update({
        where: { id: source.id },
        data: { contentHash: hash, status: "ready" },
      });
    },
    { timeout: 30_000 },
  );
  return pieces.length;
}

export async function searchKnowledge(
  deps: Deps,
  tenantId: string,
  query: string,
  lang: "en" | "ar",
) {
  const text = normalizeArabic(query);
  const [vec] = await deps.embed([text]);
  return scoped(deps.db, tenantId).searchChunks(vec as number[], text, lang, 4);
}
