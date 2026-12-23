-- Athena: tokens e custo estimado por resposta.
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "inputTokens" INTEGER;
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "outputTokens" INTEGER;
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "cacheReadTokens" INTEGER;
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "cacheWriteTokens" INTEGER;
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "webSearches" INTEGER;
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "costUsd" DOUBLE PRECISION;
