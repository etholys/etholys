-- Athena: limite de gasto mensal (geral e por pessoa).
CREATE TABLE IF NOT EXISTS "LabAthenaBudget" (
    "id" TEXT NOT NULL,
    "defaultMonthlyUsd" DOUBLE PRECISION,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LabAthenaBudget_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "LabAthenaUserBudget" (
    "userId" TEXT NOT NULL,
    "monthlyUsd" DOUBLE PRECISION,
    "unlimited" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LabAthenaUserBudget_pkey" PRIMARY KEY ("userId")
);

DO $$ BEGIN
  ALTER TABLE "LabAthenaUserBudget"
    ADD CONSTRAINT "LabAthenaUserBudget_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
