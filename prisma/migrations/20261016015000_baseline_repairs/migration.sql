-- Repair migration: two schema objects were applied to production manually but
-- never recorded in a migration, so a fresh database could not replay the
-- chain. Both statements are idempotent and additive: safe on the existing
-- database, and required on a new one.
--
--   1. `settings` — declared in schema.prisma; the retention migration at
--      20261016020000 adds columns to it.
--   2. `users.canManageContent` — read by the RBAC backfill at 20261018140000.

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "canManageContent" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "settings" (
  "id"                         TEXT NOT NULL,
  "currentAcademicYear"        TEXT NOT NULL DEFAULT '2026-2027',
  "signatureRetentionSemesters" INTEGER NOT NULL DEFAULT 1,
  "purgeGraceDays"             INTEGER NOT NULL DEFAULT 30,
  "lastPurgeAt"                TIMESTAMP(3),
  "lastPurgeCount"             INTEGER,
  "updatedAt"                  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "settings_pkey" PRIMARY KEY ("id")
);

-- The application expects exactly one settings row; seed it only when absent.
INSERT INTO "settings" ("id")
SELECT 'singleton'
WHERE NOT EXISTS (SELECT 1 FROM "settings");
