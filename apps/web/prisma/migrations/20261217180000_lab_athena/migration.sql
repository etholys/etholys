-- Athena: assistente interno do Lab (conversas e projetos por utilizador).
CREATE TABLE IF NOT EXISTS "LabAthenaProject" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "instructions" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LabAthenaProject_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "LabAthenaChat" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "projectId" TEXT,
    "title" TEXT NOT NULL DEFAULT 'Nova conversa',
    "modelId" TEXT NOT NULL,
    "effort" TEXT NOT NULL DEFAULT 'medium',
    "webSearch" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LabAthenaChat_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "LabAthenaMessage" (
    "id" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "searchQueries" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LabAthenaMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "LabAthenaProject_ownerId_idx" ON "LabAthenaProject"("ownerId");
CREATE INDEX IF NOT EXISTS "LabAthenaChat_ownerId_updatedAt_idx" ON "LabAthenaChat"("ownerId", "updatedAt");
CREATE INDEX IF NOT EXISTS "LabAthenaChat_projectId_idx" ON "LabAthenaChat"("projectId");
CREATE INDEX IF NOT EXISTS "LabAthenaMessage_chatId_createdAt_idx" ON "LabAthenaMessage"("chatId", "createdAt");

DO $$ BEGIN
  ALTER TABLE "LabAthenaProject"
    ADD CONSTRAINT "LabAthenaProject_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "LabAthenaChat"
    ADD CONSTRAINT "LabAthenaChat_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "LabAthenaChat"
    ADD CONSTRAINT "LabAthenaChat_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "LabAthenaProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "LabAthenaMessage"
    ADD CONSTRAINT "LabAthenaMessage_chatId_fkey"
    FOREIGN KEY ("chatId") REFERENCES "LabAthenaChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
