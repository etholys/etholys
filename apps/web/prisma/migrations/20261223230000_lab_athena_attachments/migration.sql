-- Athena: anexos (imagens, PDF, Word, Excel, texto) guardados na base de dados.
CREATE TABLE IF NOT EXISTS "LabAthenaAttachment" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "messageId" TEXT,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "text" TEXT,
    "pages" INTEGER,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LabAthenaAttachment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "LabAthenaAttachment_messageId_idx" ON "LabAthenaAttachment"("messageId");
CREATE INDEX IF NOT EXISTS "LabAthenaAttachment_ownerId_createdAt_idx" ON "LabAthenaAttachment"("ownerId", "createdAt");

DO $$ BEGIN
  ALTER TABLE "LabAthenaAttachment"
    ADD CONSTRAINT "LabAthenaAttachment_messageId_fkey"
    FOREIGN KEY ("messageId") REFERENCES "LabAthenaMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
