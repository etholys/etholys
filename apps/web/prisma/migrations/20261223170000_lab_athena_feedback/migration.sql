-- Athena: 👍/👎 por resposta, perfil do Auto e respostas refeitas com modelo mais forte.
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "autoReason" TEXT;
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "rating" INTEGER;
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "replaced" BOOLEAN NOT NULL DEFAULT false;
