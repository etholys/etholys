-- CHORUS address book (per user + company)
CREATE TABLE IF NOT EXISTS "MeetContact" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MeetContact_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MeetContact_ownerId_companyId_email_key"
  ON "MeetContact"("ownerId", "companyId", "email");

CREATE INDEX IF NOT EXISTS "MeetContact_ownerId_companyId_idx"
  ON "MeetContact"("ownerId", "companyId");

CREATE INDEX IF NOT EXISTS "MeetContact_companyId_email_idx"
  ON "MeetContact"("companyId", "email");

ALTER TABLE "MeetContact"
  DROP CONSTRAINT IF EXISTS "MeetContact_companyId_fkey";
ALTER TABLE "MeetContact"
  ADD CONSTRAINT "MeetContact_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MeetContact"
  DROP CONSTRAINT IF EXISTS "MeetContact_ownerId_fkey";
ALTER TABLE "MeetContact"
  ADD CONSTRAINT "MeetContact_ownerId_fkey"
  FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
