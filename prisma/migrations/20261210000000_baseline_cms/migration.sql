-- Repair migration: the CMS/public-event tables are declared in schema.prisma
-- but were applied to production manually and were never recorded in a
-- migration. Idempotent and additive: safe on the existing database, required
-- on a new one.

CREATE TABLE IF NOT EXISTS "public_events" (
  "id"           TEXT NOT NULL,
  "title"        TEXT NOT NULL,
  "date"         TIMESTAMP(3) NOT NULL,
  "endDate"      TIMESTAMP(3),
  "description"  TEXT NOT NULL,
  "location"     TEXT NOT NULL,
  "venue"        TEXT,
  "status"       TEXT NOT NULL DEFAULT 'upcoming',
  "featured"     BOOLEAN NOT NULL DEFAULT false,
  "coverImage"   TEXT,
  "gallery"      JSONB,
  "trailerUrl"   TEXT,
  "tags"         JSONB,
  "icon"         TEXT,
  "academicYear" TEXT NOT NULL,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "public_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "cms_officers" (
  "id"           TEXT NOT NULL,
  "name"         TEXT NOT NULL,
  "position"     TEXT NOT NULL,
  "tier"         TEXT NOT NULL,
  "email"        TEXT,
  "photo"        TEXT,
  "academicYear" TEXT NOT NULL,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cms_officers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "cms_projects" (
  "id"           TEXT NOT NULL,
  "title"        TEXT NOT NULL,
  "description"  TEXT NOT NULL,
  "icon"         TEXT NOT NULL,
  "category"     TEXT NOT NULL,
  "academicYear" TEXT NOT NULL,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cms_projects_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "site_content" (
  "id"        TEXT NOT NULL,
  "key"       TEXT NOT NULL,
  "content"   JSONB NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "site_content_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "site_content_key_key" ON "site_content"("key");

CREATE TABLE IF NOT EXISTS "contact_submissions" (
  "id"        TEXT NOT NULL,
  "name"      TEXT NOT NULL,
  "email"     TEXT NOT NULL,
  "message"   TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "contact_submissions_pkey" PRIMARY KEY ("id")
);
