-- Athena modo Auto: cada resposta guarda o modelo e o esforço usados.
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "modelId" TEXT;
ALTER TABLE "LabAthenaMessage" ADD COLUMN IF NOT EXISTS "effort" TEXT;
