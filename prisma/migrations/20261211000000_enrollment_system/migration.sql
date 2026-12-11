-- Enrollment system, student SSOT, ID QR and geofence tagging (T-0014).
-- Additive only: new tables, nullable/defaulted columns, indexes and FKs.
-- No existing column is dropped, narrowed or rewritten, and the raw index
-- objects that predate Prisma (partial unique indexes, tsvector indexes) are
-- left untouched.

-- ---------------------------------------------------------------------------
-- 1. Student SSOT
-- ---------------------------------------------------------------------------

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "authId" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "provisioned" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3);

-- Existing users authenticate by id; the backfill makes the new lookup work
-- without changing any foreign key.
UPDATE "users" SET "authId" = "id" WHERE "authId" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "users_authId_key" ON "users"("authId");

ALTER TABLE "student_profiles" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "student_profiles" ADD COLUMN IF NOT EXISTS "statusChangedAt" TIMESTAMP(3);
ALTER TABLE "student_profiles" ADD COLUMN IF NOT EXISTS "statusNote" TEXT;
ALTER TABLE "student_profiles" ADD COLUMN IF NOT EXISTS "graduatedAt" TIMESTAMP(3);
ALTER TABLE "student_profiles" ADD COLUMN IF NOT EXISTS "graduationYear" TEXT;
ALTER TABLE "student_profiles" ADD COLUMN IF NOT EXISTS "studentType" TEXT NOT NULL DEFAULT 'regular';
ALTER TABLE "student_profiles" ADD COLUMN IF NOT EXISTS "photoId" TEXT;

CREATE INDEX IF NOT EXISTS "student_profiles_status_idx" ON "student_profiles"("status");
CREATE INDEX IF NOT EXISTS "student_profiles_studentType_idx" ON "student_profiles"("studentType");
CREATE UNIQUE INDEX IF NOT EXISTS "student_profiles_photoId_key" ON "student_profiles"("photoId");

-- ---------------------------------------------------------------------------
-- 2. Photos and persistent QR credential
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "student_photos" (
  "id"         TEXT NOT NULL,
  "userId"     TEXT NOT NULL,
  "storageKey" TEXT NOT NULL,
  "mime"       TEXT NOT NULL,
  "size"       INTEGER NOT NULL,
  "status"     TEXT NOT NULL DEFAULT 'pending',
  "uploadedBy" TEXT,
  "reviewedBy" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "student_photos_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "student_photos_userId_status_idx" ON "student_photos"("userId", "status");
CREATE INDEX IF NOT EXISTS "student_photos_status_idx" ON "student_photos"("status");

ALTER TABLE "student_photos"
  ADD CONSTRAINT "student_photos_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "student_profiles"
  ADD CONSTRAINT "student_profiles_photoId_fkey"
  FOREIGN KEY ("photoId") REFERENCES "student_photos"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "student_qr_credentials" (
  "id"        TEXT NOT NULL,
  "userId"    TEXT NOT NULL,
  "version"   INTEGER NOT NULL DEFAULT 1,
  "issuedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "issuedBy"  TEXT,
  "revokedAt" TIMESTAMP(3),
  CONSTRAINT "student_qr_credentials_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "student_qr_credentials_userId_key" ON "student_qr_credentials"("userId");

ALTER TABLE "student_qr_credentials"
  ADD CONSTRAINT "student_qr_credentials_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 3. Semester configuration
-- ---------------------------------------------------------------------------

ALTER TABLE "semesters" ADD COLUMN IF NOT EXISTS "academicYear" TEXT;
ALTER TABLE "semesters" ADD COLUMN IF NOT EXISTS "term" TEXT;
ALTER TABLE "semesters" ADD COLUMN IF NOT EXISTS "enrollmentOpensAt" TIMESTAMP(3);
ALTER TABLE "semesters" ADD COLUMN IF NOT EXISTS "enrollmentClosesAt" TIMESTAMP(3);
ALTER TABLE "semesters" ADD COLUMN IF NOT EXISTS "addDropDeadline" TIMESTAMP(3);
ALTER TABLE "semesters" ADD COLUMN IF NOT EXISTS "isCurrent" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "semesters" ADD COLUMN IF NOT EXISTS "maxUnits" INTEGER NOT NULL DEFAULT 24;
ALTER TABLE "semesters" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'planned';
ALTER TABLE "semesters" ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS "semesters_isCurrent_idx" ON "semesters"("isCurrent");

-- At most one current term. Partial unique indexes are raw SQL by design;
-- Prisma cannot express them. Do not "clean this up" as schema drift.
CREATE UNIQUE INDEX IF NOT EXISTS "semesters_current_unique"
  ON "semesters"("isCurrent") WHERE "isCurrent" = true;

-- ---------------------------------------------------------------------------
-- 4. Course catalog, curriculum and prerequisites
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "courses" (
  "id"          TEXT NOT NULL,
  "code"        TEXT NOT NULL,
  "title"       TEXT NOT NULL,
  "description" TEXT,
  "units"       INTEGER NOT NULL DEFAULT 3,
  "collegeId"   TEXT,
  "archived"    BOOLEAN NOT NULL DEFAULT false,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "courses_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "courses_code_key" ON "courses"("code");
CREATE INDEX IF NOT EXISTS "courses_collegeId_idx" ON "courses"("collegeId");
CREATE INDEX IF NOT EXISTS "courses_archived_idx" ON "courses"("archived");

ALTER TABLE "courses"
  ADD CONSTRAINT "courses_collegeId_fkey"
  FOREIGN KEY ("collegeId") REFERENCES "colleges"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "program_curriculum" (
  "id"        TEXT NOT NULL,
  "programId" TEXT NOT NULL,
  "courseId"  TEXT NOT NULL,
  "yearLevel" INTEGER NOT NULL,
  "term"      TEXT NOT NULL,
  "required"  BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "program_curriculum_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "program_curriculum_programId_courseId_yearLevel_term_key"
  ON "program_curriculum"("programId", "courseId", "yearLevel", "term");
CREATE INDEX IF NOT EXISTS "program_curriculum_programId_yearLevel_term_idx"
  ON "program_curriculum"("programId", "yearLevel", "term");

ALTER TABLE "program_curriculum"
  ADD CONSTRAINT "program_curriculum_programId_fkey"
  FOREIGN KEY ("programId") REFERENCES "programs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "program_curriculum"
  ADD CONSTRAINT "program_curriculum_courseId_fkey"
  FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "course_prerequisites" (
  "id"                   TEXT NOT NULL,
  "courseId"             TEXT NOT NULL,
  "prerequisiteCourseId" TEXT NOT NULL,
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "course_prerequisites_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "course_prerequisites_courseId_prerequisiteCourseId_key"
  ON "course_prerequisites"("courseId", "prerequisiteCourseId");

ALTER TABLE "course_prerequisites"
  ADD CONSTRAINT "course_prerequisites_courseId_fkey"
  FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "course_prerequisites"
  ADD CONSTRAINT "course_prerequisites_prerequisiteCourseId_fkey"
  FOREIGN KEY ("prerequisiteCourseId") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 5. Offerings and meetings
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "course_offerings" (
  "id"             TEXT NOT NULL,
  "semesterId"     TEXT NOT NULL,
  "courseId"       TEXT NOT NULL,
  "sectionId"      TEXT,
  "programId"      TEXT,
  "collegeId"      TEXT,
  "yearLevel"      INTEGER,
  "instructorName" TEXT,
  "capacity"       INTEGER,
  "status"         TEXT NOT NULL DEFAULT 'open',
  "notes"          TEXT,
  "archived"       BOOLEAN NOT NULL DEFAULT false,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "course_offerings_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "course_offerings_semesterId_courseId_idx" ON "course_offerings"("semesterId", "courseId");
CREATE INDEX IF NOT EXISTS "course_offerings_sectionId_idx" ON "course_offerings"("sectionId");
CREATE INDEX IF NOT EXISTS "course_offerings_programId_yearLevel_idx" ON "course_offerings"("programId", "yearLevel");

ALTER TABLE "course_offerings"
  ADD CONSTRAINT "course_offerings_semesterId_fkey"
  FOREIGN KEY ("semesterId") REFERENCES "semesters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_offerings"
  ADD CONSTRAINT "course_offerings_courseId_fkey"
  FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "course_offerings"
  ADD CONSTRAINT "course_offerings_sectionId_fkey"
  FOREIGN KEY ("sectionId") REFERENCES "sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "course_offerings"
  ADD CONSTRAINT "course_offerings_programId_fkey"
  FOREIGN KEY ("programId") REFERENCES "programs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "course_offerings"
  ADD CONSTRAINT "course_offerings_collegeId_fkey"
  FOREIGN KEY ("collegeId") REFERENCES "colleges"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "course_meetings" (
  "id"          TEXT NOT NULL,
  "offeringId"  TEXT NOT NULL,
  "dayOfWeek"   INTEGER NOT NULL,
  "startMinute" INTEGER NOT NULL,
  "endMinute"   INTEGER NOT NULL,
  "room"        TEXT,
  CONSTRAINT "course_meetings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "course_meetings_offeringId_dayOfWeek_startMinute_key"
  ON "course_meetings"("offeringId", "dayOfWeek", "startMinute");
CREATE INDEX IF NOT EXISTS "course_meetings_offeringId_idx" ON "course_meetings"("offeringId");

ALTER TABLE "course_meetings"
  ADD CONSTRAINT "course_meetings_offeringId_fkey"
  FOREIGN KEY ("offeringId") REFERENCES "course_offerings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 6. Enrollment and lines
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "enrollments" (
  "id"             TEXT NOT NULL,
  "userId"         TEXT NOT NULL,
  "semesterId"     TEXT NOT NULL,
  "collegeId"      TEXT,
  "programId"      TEXT,
  "yearLevel"      INTEGER,
  "sectionId"      TEXT,
  "status"         TEXT NOT NULL DEFAULT 'draft',
  "totalUnits"     INTEGER NOT NULL DEFAULT 0,
  "isIrregular"    BOOLEAN NOT NULL DEFAULT false,
  "source"         TEXT NOT NULL DEFAULT 'manual',
  "overrideReason" TEXT,
  "enrolledAt"     TIMESTAMP(3),
  "droppedAt"      TIMESTAMP(3),
  "dropReason"     TEXT,
  "createdBy"      TEXT,
  "updatedBy"      TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "enrollments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "enrollments_userId_semesterId_key" ON "enrollments"("userId", "semesterId");
CREATE INDEX IF NOT EXISTS "enrollments_semesterId_status_idx" ON "enrollments"("semesterId", "status");
CREATE INDEX IF NOT EXISTS "enrollments_programId_yearLevel_idx" ON "enrollments"("programId", "yearLevel");
CREATE INDEX IF NOT EXISTS "enrollments_sectionId_idx" ON "enrollments"("sectionId");

ALTER TABLE "enrollments"
  ADD CONSTRAINT "enrollments_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "enrollments"
  ADD CONSTRAINT "enrollments_semesterId_fkey"
  FOREIGN KEY ("semesterId") REFERENCES "semesters"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "enrollments"
  ADD CONSTRAINT "enrollments_collegeId_fkey"
  FOREIGN KEY ("collegeId") REFERENCES "colleges"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "enrollments"
  ADD CONSTRAINT "enrollments_programId_fkey"
  FOREIGN KEY ("programId") REFERENCES "programs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "enrollments"
  ADD CONSTRAINT "enrollments_sectionId_fkey"
  FOREIGN KEY ("sectionId") REFERENCES "sections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "enrollment_courses" (
  "id"             TEXT NOT NULL,
  "enrollmentId"   TEXT NOT NULL,
  "offeringId"     TEXT NOT NULL,
  "status"         TEXT NOT NULL DEFAULT 'enrolled',
  "units"          INTEGER NOT NULL,
  "overrideReason" TEXT,
  "droppedAt"      TIMESTAMP(3),
  "dropReason"     TEXT,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "enrollment_courses_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "enrollment_courses_enrollmentId_offeringId_key"
  ON "enrollment_courses"("enrollmentId", "offeringId");
CREATE INDEX IF NOT EXISTS "enrollment_courses_offeringId_status_idx" ON "enrollment_courses"("offeringId", "status");

ALTER TABLE "enrollment_courses"
  ADD CONSTRAINT "enrollment_courses_enrollmentId_fkey"
  FOREIGN KEY ("enrollmentId") REFERENCES "enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "enrollment_courses"
  ADD CONSTRAINT "enrollment_courses_offeringId_fkey"
  FOREIGN KEY ("offeringId") REFERENCES "course_offerings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 7. Transferees
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "transferee_records" (
  "id"              TEXT NOT NULL,
  "userId"          TEXT NOT NULL,
  "previousSchool"  TEXT NOT NULL,
  "previousProgram" TEXT,
  "transferDate"    TIMESTAMP(3),
  "notes"           TEXT,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "transferee_records_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "transferee_records_userId_key" ON "transferee_records"("userId");

ALTER TABLE "transferee_records"
  ADD CONSTRAINT "transferee_records_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "transferred_courses" (
  "id"                 TEXT NOT NULL,
  "transfereeRecordId" TEXT NOT NULL,
  "courseId"           TEXT,
  "courseCode"         TEXT NOT NULL,
  "courseTitle"        TEXT NOT NULL,
  "units"              INTEGER NOT NULL,
  "grade"              TEXT,
  "creditedTerm"       TEXT,
  "status"             TEXT NOT NULL DEFAULT 'credited',
  "createdAt"          TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "transferred_courses_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "transferred_courses_transfereeRecordId_idx" ON "transferred_courses"("transfereeRecordId");

ALTER TABLE "transferred_courses"
  ADD CONSTRAINT "transferred_courses_transfereeRecordId_fkey"
  FOREIGN KEY ("transfereeRecordId") REFERENCES "transferee_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "transferred_courses"
  ADD CONSTRAINT "transferred_courses_courseId_fkey"
  FOREIGN KEY ("courseId") REFERENCES "courses"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 8. Event audience, expected roster and attendance tags
-- ---------------------------------------------------------------------------

ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "audienceSemesterId" TEXT;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "audienceCourseId" TEXT;
ALTER TABLE "events" ADD COLUMN IF NOT EXISTS "audienceOfferingId" TEXT;

CREATE INDEX IF NOT EXISTS "events_audienceSemesterId_idx" ON "events"("audienceSemesterId");
CREATE INDEX IF NOT EXISTS "events_audienceCourseId_idx" ON "events"("audienceCourseId");
CREATE INDEX IF NOT EXISTS "events_audienceOfferingId_idx" ON "events"("audienceOfferingId");

ALTER TABLE "events"
  ADD CONSTRAINT "events_audienceSemesterId_fkey"
  FOREIGN KEY ("audienceSemesterId") REFERENCES "semesters"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "events"
  ADD CONSTRAINT "events_audienceCourseId_fkey"
  FOREIGN KEY ("audienceCourseId") REFERENCES "courses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "events"
  ADD CONSTRAINT "events_audienceOfferingId_fkey"
  FOREIGN KEY ("audienceOfferingId") REFERENCES "course_offerings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "event_expected" ADD COLUMN IF NOT EXISTS "programId" TEXT;
ALTER TABLE "event_expected" ADD COLUMN IF NOT EXISTS "semesterId" TEXT;
ALTER TABLE "event_expected" ADD COLUMN IF NOT EXISTS "courseId" TEXT;
ALTER TABLE "event_expected" ADD COLUMN IF NOT EXISTS "offeringId" TEXT;

CREATE INDEX IF NOT EXISTS "event_expected_courseId_idx" ON "event_expected"("courseId");
CREATE INDEX IF NOT EXISTS "event_expected_offeringId_idx" ON "event_expected"("offeringId");

ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "distanceMeters" DOUBLE PRECISION;
ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "geofenceStatus" TEXT;
ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "qrKind" TEXT;
ALTER TABLE "attendance" ADD COLUMN IF NOT EXISTS "idQrVersion" INTEGER;

CREATE INDEX IF NOT EXISTS "attendance_geofenceStatus_idx" ON "attendance"("geofenceStatus");

-- ---------------------------------------------------------------------------
-- 9. Domain checks (new columns and new tables only; existing rows are valid)
-- ---------------------------------------------------------------------------

ALTER TABLE "student_profiles"
  ADD CONSTRAINT "student_profiles_status_check"
  CHECK ("status" IN ('active', 'inactive', 'graduated', 'transferred', 'dropped'));
ALTER TABLE "student_profiles"
  ADD CONSTRAINT "student_profiles_studentType_check"
  CHECK ("studentType" IN ('regular', 'irregular', 'transferee'));

ALTER TABLE "student_photos"
  ADD CONSTRAINT "student_photos_status_check"
  CHECK ("status" IN ('pending', 'approved', 'rejected'));

ALTER TABLE "semesters"
  ADD CONSTRAINT "semesters_term_check"
  CHECK ("term" IS NULL OR "term" IN ('first', 'second', 'summer'));
ALTER TABLE "semesters"
  ADD CONSTRAINT "semesters_status_check"
  CHECK ("status" IN ('planned', 'open', 'closed', 'archived'));
ALTER TABLE "semesters"
  ADD CONSTRAINT "semesters_maxUnits_check"
  CHECK ("maxUnits" BETWEEN 1 AND 60);

ALTER TABLE "courses"
  ADD CONSTRAINT "courses_units_check"
  CHECK ("units" BETWEEN 1 AND 24);

ALTER TABLE "program_curriculum"
  ADD CONSTRAINT "program_curriculum_term_check"
  CHECK ("term" IN ('first', 'second', 'summer'));
ALTER TABLE "program_curriculum"
  ADD CONSTRAINT "program_curriculum_yearLevel_check"
  CHECK ("yearLevel" BETWEEN 1 AND 6);

ALTER TABLE "course_prerequisites"
  ADD CONSTRAINT "course_prerequisites_not_self_check"
  CHECK ("courseId" <> "prerequisiteCourseId");

ALTER TABLE "course_offerings"
  ADD CONSTRAINT "course_offerings_status_check"
  CHECK ("status" IN ('open', 'closed', 'cancelled'));
ALTER TABLE "course_offerings"
  ADD CONSTRAINT "course_offerings_capacity_check"
  CHECK ("capacity" IS NULL OR "capacity" > 0);

ALTER TABLE "course_meetings"
  ADD CONSTRAINT "course_meetings_day_check"
  CHECK ("dayOfWeek" BETWEEN 1 AND 7);
ALTER TABLE "course_meetings"
  ADD CONSTRAINT "course_meetings_time_check"
  CHECK ("startMinute" >= 0 AND "endMinute" <= 1440 AND "startMinute" < "endMinute");

ALTER TABLE "enrollments"
  ADD CONSTRAINT "enrollments_status_check"
  CHECK ("status" IN ('draft', 'enrolled', 'dropped', 'completed', 'cancelled'));
ALTER TABLE "enrollments"
  ADD CONSTRAINT "enrollments_source_check"
  CHECK ("source" IN ('manual', 'import', 'backfill'));
ALTER TABLE "enrollments"
  ADD CONSTRAINT "enrollments_totalUnits_check"
  CHECK ("totalUnits" >= 0);

ALTER TABLE "enrollment_courses"
  ADD CONSTRAINT "enrollment_courses_status_check"
  CHECK ("status" IN ('enrolled', 'waitlisted', 'dropped', 'completed'));
ALTER TABLE "enrollment_courses"
  ADD CONSTRAINT "enrollment_courses_units_check"
  CHECK ("units" > 0);

ALTER TABLE "transferred_courses"
  ADD CONSTRAINT "transferred_courses_status_check"
  CHECK ("status" IN ('credited', 'pending', 'rejected'));
ALTER TABLE "transferred_courses"
  ADD CONSTRAINT "transferred_courses_units_check"
  CHECK ("units" > 0);

ALTER TABLE "attendance"
  ADD CONSTRAINT "attendance_geofenceStatus_check"
  CHECK ("geofenceStatus" IS NULL OR "geofenceStatus" IN ('inside', 'outside', 'unknown'));
ALTER TABLE "attendance"
  ADD CONSTRAINT "attendance_qrKind_check"
  CHECK ("qrKind" IS NULL OR "qrKind" IN ('rotating', 'id'));
