-- AlterTable
ALTER TABLE "Chunk" ADD COLUMN     "display" TEXT;

-- Reindex everything so existing chunks get their original spelling back
UPDATE "Source" SET "status" = 'pending', "contentHash" = NULL;
