# Enrollment System — Architecture Contract

This document is the implementation contract for the epic. It describes the data
model, API surface, UI, QR flow, integration and file ownership. If code and this
document disagree, stop and raise it on the task Issue; do not silently diverge.

## 1. Domain model

### 1.1 Student SSOT

The canonical student record is the existing `User` row (`role = "student"`) plus
its `StudentProfile`. Every module must read this record; no module may keep a
second student list or a copied placement string.

Additive changes:

```prisma
model User {
  // existing fields...
  /// Supabase auth id. Null for imported/provisioned students who have not
  /// claimed an account yet. Existing rows are backfilled with authId = id.
  authId        String?  @unique
  provisioned   Boolean  @default(false)
  claimedAt     DateTime?
}

model StudentProfile {
  // existing fields...
  /// active | inactive | graduated | transferred | dropped (D-ENR-20)
  status          String   @default("active")
  statusChangedAt DateTime?
  statusNote      String?
  graduatedAt     DateTime?
  graduationYear  String?
  /// regular | irregular | transferee (D-ENR-21)
  studentType     String   @default("regular")
  photoId         String?  @unique
  photo           StudentPhoto? @relation(fields: [photoId], references: [id], onDelete: SetNull)
}
```

Status semantics:

- `active` — currently enrolled/attending; included in event audiences.
- `inactive` — temporarily not attending; excluded from live audiences.
- `graduated` — alumni (D-ENR-20); excluded from live audiences, visible in the
  Alumni tab, historical records remain readable.
- `transferred` — left for another school; excluded from live audiences.
- `dropped` — dropped out; excluded from live audiences.

`studentType` is independent of status: a transferee can be `active`. A
transferee may have no block section and may enroll in individual offerings.

`authId` backfill: every existing row gets `authId = id`. `authenticate()` looks
up by `authId` first, then falls back to `id` for rows created before the
backfill. New imported students get an internal UUID `id`, `authId = null`,
`provisioned = true`. When they claim an account, the claim flow sets `authId`
and `claimedAt`; all foreign keys stay stable.

### 1.2 Photos

```prisma
model StudentPhoto {
  id         String   @id @default(uuid())
  userId     String
  storageKey String
  mime       String
  size       Int
  status     String   @default("pending") // pending | approved | rejected
  uploadedBy String?
  reviewedBy String?
  reviewedAt DateTime?
  createdAt  DateTime @default(now())
  user       User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId, status])
  @@map("student_photos")
}
```

- Private storage only. Reuse the attendance-photo storage pattern (R2 when
  configured, filesystem outside production). Never a public URL.
- `GET /api/enrollment/students/:id/photo` is authenticated and audited; it
  streams the current approved photo. Pending/rejected photos are visible only to
  the owner and managers.
- Bulk upload: ZIP filenames are student numbers; CSV/XLSX maps
  `studentNo,fileName`. Reject unknown students and non-image files; report
  every row.

### 1.3 QR credential

```prisma
model StudentQrCredential {
  id        String   @id @default(uuid())
  userId    String   @unique
  version   Int      @default(1)
  issuedAt  DateTime @default(now())
  issuedBy  String?
  revokedAt DateTime?
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@map("student_qr_credentials")
}
```

Token format: `USCSTU1:<base64url(JSON{u,v,i})>.<hmacSha256Base64url(body)>`

- `u` = User.id, `v` = credential version, `i` = issuedAt unix seconds.
- Secret: `STUDENT_QR_SECRET`, falling back to `QR_SECRET`. Never exposed.
- Verification checks the signature, the current version, and `revokedAt`.
- Regenerating increments `version` and invalidates every printed copy.
- The token contains no PII. A phone camera that opens it sees nothing useful
  without an authenticated portal session.
- The existing 30-second rotating attendance QR (`/api/attendance/qr-token`) is
  untouched and remains the primary attendance path.

### 1.4 Semester configuration

Extend `Semester` (D-ENR-08):

```prisma
model Semester {
  // existing: id, name, startsOn, endsOn, createdAt
  academicYear      String?
  term              String?   // first | second | summer
  enrollmentOpensAt DateTime?
  enrollmentClosesAt DateTime?
  addDropDeadline   DateTime?
  isCurrent         Boolean  @default(false)
  maxUnits          Int      @default(24)
  status            String   @default("planned") // planned | open | closed | archived
  updatedAt         DateTime @updatedAt
}
```

- Only one `isCurrent = true`; enforce with a partial unique index
  `CREATE UNIQUE INDEX ... WHERE "isCurrent" = true`.
- `isCurrent` wins when resolving the current term; fall back to the date-covering
  semester for older data.
- Enrollment windows: a write is refused outside the window unless the actor is a
  manager and supplies an override reason. Add/drop after the deadline needs an
  override.
- Existing retention and budget code keeps reading `startsOn`/`endsOn`.

### 1.5 Catalog and curriculum

```prisma
model Course {
  id          String   @id @default(uuid())
  code        String   @unique
  title       String
  description String?
  units       Int      @default(3)
  collegeId   String?
  archived    Boolean  @default(false)
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  college     College? @relation(fields: [collegeId], references: [id], onDelete: SetNull)
  curriculum  ProgramCurriculum[]
  offerings   CourseOffering[]
  prerequisites CoursePrerequisite[] @relation("CoursePrerequisites")
  requiredBy    CoursePrerequisite[] @relation("CourseRequiredBy")
  @@index([collegeId])
  @@map("courses")
}

model ProgramCurriculum {
  id        String   @id @default(uuid())
  programId String
  courseId  String
  yearLevel Int
  term      String   // first | second | summer
  required  Boolean  @default(true)
  createdAt DateTime @default(now())
  program   Program  @relation(fields: [programId], references: [id], onDelete: Cascade)
  course    Course   @relation(fields: [courseId], references: [id], onDelete: Cascade)
  @@unique([programId, courseId, yearLevel, term])
  @@index([programId, yearLevel, term])
  @@map("program_curriculum")
}

model CoursePrerequisite {
  id                   String @id @default(uuid())
  courseId             String
  prerequisiteCourseId String
  createdAt            DateTime @default(now())
  course               Course @relation("CoursePrerequisites", fields: [courseId], references: [id], onDelete: Cascade)
  prerequisite         Course @relation("CourseRequiredBy", fields: [prerequisiteCourseId], references: [id], onDelete: Cascade)
  @@unique([courseId, prerequisiteCourseId])
  @@map("course_prerequisites")
}
```

Course codes are unique across the campus. A course may be general education
(`collegeId = null`) or owned by a college. Curriculum entries are per program,
year level and term. A course can appear in several programs.

### 1.6 Offerings and meetings

```prisma
model CourseOffering {
  id             String   @id @default(uuid())
  semesterId     String
  courseId       String
  sectionId      String?  // existing block Section; null for irregular/transferee
  programId      String?
  collegeId      String?
  yearLevel      Int?
  instructorName String?
  capacity       Int?
  status         String   @default("open") // open | closed | cancelled
  notes          String?
  archived       Boolean  @default(false)
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  semester       Semester @relation(fields: [semesterId], references: [id], onDelete: Restrict)
  course         Course   @relation(fields: [courseId], references: [id], onDelete: Restrict)
  section        Section? @relation(fields: [sectionId], references: [id], onDelete: SetNull)
  program        Program? @relation(fields: [programId], references: [id], onDelete: SetNull)
  college        College? @relation(fields: [collegeId], references: [id], onDelete: SetNull)
  meetings       CourseMeeting[]
  lines          EnrollmentCourse[]
  @@index([semesterId, courseId])
  @@index([sectionId])
  @@index([programId, yearLevel])
  @@map("course_offerings")
}

model CourseMeeting {
  id          String @id @default(uuid())
  offeringId  String
  dayOfWeek   Int    // 1 = Monday … 7 = Sunday
  startMinute Int    // minutes after midnight
  endMinute   Int
  room        String?
  offering    CourseOffering @relation(fields: [offeringId], references: [id], onDelete: Cascade)
  @@unique([offeringId, dayOfWeek, startMinute])
  @@index([offeringId])
  @@map("course_meetings")
}
```

- `sectionId` is the existing block cohort (BSIT 1-A). A block offering has one;
  an irregular/transferee offering may have none.
- `programId`, `collegeId` and `yearLevel` are denormalized for filtering and
  snapshots; validate them against the section/course when a section is present.
- Schedule conflict: two meetings overlap when same day and
  `start < otherEnd && otherStart < end`.
- Capacity counts only `EnrollmentCourse.status = "enrolled"` (not dropped or
  waitlisted).

### 1.7 Enrollment

```prisma
model Enrollment {
  id             String   @id @default(uuid())
  userId         String
  semesterId     String
  collegeId      String?
  programId      String?
  yearLevel      Int?
  sectionId      String?
  status         String   @default("draft") // draft | enrolled | dropped | completed | cancelled
  totalUnits     Int      @default(0)
  isIrregular    Boolean  @default(false)
  source         String   @default("manual") // manual | import | backfill
  overrideReason String?
  enrolledAt     DateTime?
  droppedAt      DateTime?
  dropReason     String?
  createdBy      String?
  updatedBy      String?
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  user           User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  semester       Semester @relation(fields: [semesterId], references: [id], onDelete: Restrict)
  college        College? @relation(fields: [collegeId], references: [id], onDelete: SetNull)
  program        Program? @relation(fields: [programId], references: [id], onDelete: SetNull)
  section        Section? @relation(fields: [sectionId], references: [id], onDelete: SetNull)
  lines          EnrollmentCourse[]
  @@unique([userId, semesterId])
  @@index([semesterId, status])
  @@index([programId, yearLevel])
  @@map("enrollments")
}

model EnrollmentCourse {
  id             String   @id @default(uuid())
  enrollmentId   String
  offeringId     String
  status         String   @default("enrolled") // enrolled | waitlisted | dropped | completed
  units          Int
  overrideReason String?
  droppedAt      DateTime?
  dropReason     String?
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  enrollment     Enrollment    @relation(fields: [enrollmentId], references: [id], onDelete: Cascade)
  offering       CourseOffering @relation(fields: [offeringId], references: [id], onDelete: Restrict)
  @@unique([enrollmentId, offeringId])
  @@index([offeringId, status])
  @@map("enrollment_courses")
}
```

Validation order for a line:

1. Offering belongs to the enrollment's semester, is not archived/cancelled.
2. Student is not graduated/transferred/dropped; a transferee/irregular may omit
   a block section.
3. Duplicate course: the student may not have two lines for the same `courseId`
   in the term (different offerings of the same subject are duplicates).
4. Capacity: `enrolled` count < `capacity` unless the line becomes `waitlisted`.
5. Max units: current total + units <= `semester.maxUnits` unless override.
6. Schedule conflict: no overlapping meeting with an existing `enrolled` line.
7. Prerequisite: every `CoursePrerequisite` is satisfied by a completed line in a
   previous semester or a credited `TransferredCourse`.
8. Year level: offering `yearLevel` (or its section's) is compatible with the
   student's year level; a mismatch needs an override.

Overrides are recorded on the line or enrollment with `overrideReason` and the
actor in the audit log. The API returns structured validation errors:
`{ error: string, code: string, details?: {...} }`.

Status transitions:

- `draft` → `enrolled` (validated, sets `enrolledAt`).
- `enrolled` → `dropped` (sets droppedAt/reason; dropped lines remain).
- `enrolled` → `completed` (end of term; unlocks prerequisites).
- Any → `cancelled` (manager only, with reason).
- Waitlisted lines are promoted when a seat opens; promotion is audited.

### 1.8 Transferees

```prisma
model TransfereeRecord {
  id             String   @id @default(uuid())
  userId         String   @unique
  previousSchool String
  previousProgram String?
  transferDate   DateTime?
  notes          String?
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  user           User     @relation(fields: [userId], references: [id], onDelete: Cascade)
  credits        TransferredCourse[]
  @@map("transferee_records")
}

model TransferredCourse {
  id                 String   @id @default(uuid())
  transfereeRecordId String
  courseId           String?
  courseCode         String
  courseTitle        String
  units              Int
  grade              String?
  creditedTerm       String?
  status             String   @default("credited") // credited | pending | rejected
  createdAt          DateTime @default(now())
  record             TransfereeRecord @relation(fields: [transfereeRecordId], references: [id], onDelete: Cascade)
  course             Course? @relation(fields: [courseId], references: [id], onDelete: SetNull)
  @@index([transfereeRecordId])
  @@map("transferred_courses")
}
```

A `credited` transferred course whose `courseId` matches a prerequisite satisfies
it. A transferee with no block section is enrolled as `isIrregular = true`; the
UI must allow selecting individual offerings.

## 2. API surface

All routes are Nitro handlers using `defineApiHandler`, `authenticate`, the
existing audit utilities and the existing error helpers. Every write is audited.

### 2.1 Authorization

- `requireEnrollmentRead(user)`: `admin.all`, `settings.manage` or `staff.access`.
  Staff are read-only.
- `requireEnrollmentWrite(user)`: `admin.all` or `settings.manage`.
- Students may call only `/api/enrollment/mine` and their own photo/QR read
  routes; the server checks ownership.
- QR profile lookup and ID-QR check-in require `staff.access` (or a valid event
  delegation where the existing rules allow it).

### 2.2 Semesters

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/enrollment/semesters` | List with current flag and counts |
| POST | `/api/enrollment/semesters` | Create (validated, non-overlapping) |
| PATCH | `/api/enrollment/semesters/:id` | Edit fields |
| POST | `/api/enrollment/semesters/:id/activate` | Make current (single current) |
| DELETE | `/api/enrollment/semesters/:id` | Only when no enrollments/offerings reference it; otherwise archive |
| GET | `/api/enrollment/semesters/:id/summary` | Counts: offerings, enrolled students, units |

Keep `/api/semesters` working for the existing settings page; implement both on
one service.

### 2.3 Courses and curriculum

| Method | Route | Purpose |
|---|---|---|
| GET/POST | `/api/enrollment/courses` | List/search/create |
| PATCH/DELETE | `/api/enrollment/courses/:id` | Edit/archive (hard delete only when unreferenced) |
| GET/POST | `/api/enrollment/curriculum` | List by program/year/term; add |
| PATCH/DELETE | `/api/enrollment/curriculum/:id` | Edit/remove |
| GET/POST | `/api/enrollment/courses/:id/prerequisites` | List/add |
| DELETE | `/api/enrollment/courses/:id/prerequisites/:prerequisiteId` | Remove |
| POST | `/api/enrollment/import/courses` | Preview/commit (see §6) |
| POST | `/api/enrollment/import/curriculum` | Preview/commit |

### 2.4 Offerings

| Method | Route | Purpose |
|---|---|---|
| GET/POST | `/api/enrollment/offerings` | List filters: semesterId, courseId, sectionId, programId, yearLevel, status |
| GET/PATCH/DELETE | `/api/enrollment/offerings/:id` | Detail/edit/archive |
| POST | `/api/enrollment/offerings/:id/meetings` | Add meeting |
| PATCH/DELETE | `/api/enrollment/offerings/:id/meetings/:meetingId` | Edit/remove |
| GET | `/api/enrollment/offerings/:id/roster` | Enrolled + waitlisted students |

### 2.5 Enrollments

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/enrollment/enrollments` | List filters: semesterId, status, programId, yearLevel, sectionId, q |
| POST | `/api/enrollment/enrollments` | Create term enrollment (optionally auto-fill from block curriculum) |
| GET/PATCH | `/api/enrollment/enrollments/:id` | Detail/edit placement/status |
| DELETE | `/api/enrollment/enrollments/:id` | Manager only; audited |
| POST | `/api/enrollment/enrollments/:id/lines` | Add a course line |
| PATCH/DELETE | `/api/enrollment/enrollments/:id/lines/:lineId` | Edit status/drop/remove |
| POST | `/api/enrollment/enrollments/:id/complete` | Mark completed |
| POST | `/api/enrollment/enrollments/:id/drop` | Drop term with reason |
| POST | `/api/enrollment/enrollments/:id/validate` | Dry-run validation for a set of offerings |
| GET | `/api/enrollment/mine` | Student's own current/history |

### 2.6 Students, transferees, alumni

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/enrollment/students` | Canonical list; filters status, college, program, year, section, type, q; paginated |
| GET | `/api/enrollment/students/:id` | Student 360: profile, status, enrollment history, transferee credits, fines/clearance summary, QR state |
| PATCH | `/api/enrollment/students/:id/status` | Change status with reason; graduated sets graduation fields |
| PATCH | `/api/enrollment/students/:id/placement` | Correct placement |
| GET/POST | `/api/enrollment/students/:id/transferee` | Read/create/update transferee record |
| POST/PATCH/DELETE | `/api/enrollment/students/:id/transferee/credits` | Manage credited courses |
| GET | `/api/enrollment/alumni` | Graduated students; filters year/program/college |

Keep `/api/students` and `/api/students/:id` working; extend their select to the
canonical service rather than duplicating queries.

### 2.7 QR, photos, scan

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/enrollment/students/:id/qr` | Current token + version + issuedAt (manager) |
| POST | `/api/enrollment/students/:id/qr/regenerate` | Increment version (manager, audited) |
| POST | `/api/enrollment/students/:id/photo` | Upload/replace (manager or owner) |
| POST | `/api/enrollment/students/:id/photo/approve` | Approve/reject (manager) |
| GET | `/api/enrollment/students/:id/photo` | Stream current approved photo (authenticated) |
| GET | `/api/enrollment/students/by-qr?token=` | Authenticated profile lookup for the scanner; audited |
| POST | `/api/attendance/id-qr` | ID-QR check-in; verifies token, photo confirmation, geofence, rate limit, idempotency |
| GET | `/api/enrollment/qr-sheet` | PDF/PNG sheet by section/semester/course; manager |
| PATCH | `/api/events/:id` | Existing route; add geofence calibration fields if missing |

### 2.8 Import/export

| Method | Route | Purpose |
|---|---|---|
| POST | `/api/enrollment/import/:kind/preview` | Parse and validate; return rows + errors; no writes |
| POST | `/api/enrollment/import/:kind/commit` | Re-validate and write in batches; audit |
| GET | `/api/enrollment/export/:kind` | CSV/XLSX export of students/courses/curriculum/enrollments |

`kind` = `students`, `courses`, `curriculum`, `enrollments`, `photos`.

## 3. UI

### 3.1 Navigation

Add one top-level `Enrollment` item to `AppSidebar` for `super_admin`, `staff` and
`client`; only managers see write actions. Keep the existing Academics page for
colleges/programs/sections (reference data) and link to it from Enrollment.

### 3.2 Pages

- `/manage/enrollment` — overview: current semester, counts, quick actions,
  recent activity.
- `/manage/enrollment/semesters` — list/create/edit/activate; window fields.
- `/manage/enrollment/courses` — catalog CRUD, search, college filter, units,
  prerequisites.
- `/manage/enrollment/curriculum` — program/year/term matrix; add/remove courses.
- `/manage/enrollment/offerings` — semester + course + block section + meetings +
  room + instructor + capacity; conflict warnings; roster link.
- `/manage/enrollment/enrollments` — list; create; detail with line editor,
  validation panel, override, add/drop, print/export.
- `/manage/enrollment/students` — canonical student list; status tabs (All,
  Active, Inactive, Alumni, Transferred, Dropped); filters; transferee badge.
- `/manage/enrollment/students/[id]` — Student 360 with photo, status, placement,
  enrollment history, transferee credits, QR, fines/clearance summary.
- `/manage/enrollment/id-qr` — QR sheet generation and photo approval queue.
- `/manage/enrollment/import` — upload, preview, errors, commit, export.

Use the existing `Card`, `Button`, `Input`, `Label`, `Badge`, `DataTable` and
`api` helper. Do not introduce a second design system. Every form has labels,
inline errors, disabled states and a visible success message. Every list has an
empty state and a loading state. Tables paginate server-side where the existing
`useDataTable` fits.

## 4. QR and scanner flow

### 4.1 Printed QR

- Generate a QR that contains `USCSTU1:<token>`.
- QR sheet: A4/Letter PDF with labels (default 3 columns × 8 rows), each label:
  student name, student number, program/year/section, QR, and the text
  `USC Student ID — scan in the portal`.
- PNG export for a single student; PDF for a batch. Use `pdf-lib` (already a
  dependency) and a QR encoder (add `qrcode`).
- Never include contact details, fines or grades on the printed label.

### 4.2 Scanner

Extend `app/utils/scan.ts`:

- `classifyScan` returns `id-qr` for `USCSTU1:` payloads.
- The scan page handles `id-qr` as a two-step flow:
  1. `GET /api/enrollment/students/by-qr?token=...` returns identity, photo URL,
     placement, current enrollment, fines/clearance summary.
  2. Show a profile card with the photo and a `Confirm identity & check in`
     button. The officer must confirm; then `POST /api/attendance/id-qr`.
- If the token is invalid/revoked, show a clear refusal and never check in.
- If offline, queue the scan only after the officer confirms the profile; the
  queue stores the token, eventId and confirmation timestamp. The server
  re-verifies on sync.
- The existing rotating QR path remains a one-step check-in.

### 4.3 Geofence

- Existing events already have `lat`, `lng`, `radiusMeters`; the event page gets
  a calibration panel with a map/picker, "use my location" and radius input.
- Every attendance row stores `distanceMeters` and `geofenceStatus`
  (`inside` | `outside` | `unknown`), computed from the event geofence and the
  recorded officer location.
- ID-QR check-in is refused outside the geofence (with the existing accuracy
  allowance). Manual check-in keeps its current behavior but is tagged.

## 5. Integration rules

### 5.1 Student placement

`activeStudentPlacements()` becomes the one resolver:

1. If there is a current semester and an `enrolled` enrollment for the student,
   use the enrollment's college/program/year/section.
2. Otherwise use `StudentProfile` placement.
3. Include only `StudentProfile.status = "active"`.
4. Include `courseIds` and `offeringIds` from the current term's enrolled lines
   so course/offering audiences can be resolved without a second query.

### 5.2 Event audience

Extend `audienceType` to `course` and `offering`. Add to `Event`:

```prisma
audienceSemesterId String?
audienceCourseId   String?
audienceOfferingId String?
```

- `course`: students with an enrolled line in any offering of that course in the
  audience semester (default current).
- `offering`: students with an enrolled line in that offering.
- Keep `college`, `yearLevel`, `section` and `all` behavior.
- `parseAudience` validates the course/offering belongs to the semester.
- `describeAudience` returns a readable sentence.
- `EventExpected` snapshots `courseId` and `offeringId` when relevant.

### 5.3 Analytics, fines, clearance, documents

- Analytics: add `by=programId` and `by=courseId`; use the canonical placement.
- Fines: no re-keying; `Fine.userId` already points at the SSOT. Add status
  filters and enrollment context to Student 360 and exports. Graduated/transferred
  students keep historical fines; they are excluded from new event audiences.
- Clearance: same; a student's historical clearance remains valid/readable after
  graduation. New issuance uses the canonical record.
- Documents: document creation and audience selectors use the canonical student
  filters; no copied lists. Add course/offering filters where a document targets
  a class.
- Exports: include student number, status, college/program/year/section, and
  enrolled courses where relevant.

## 6. Import/export

### 6.1 Formats

- CSV (UTF-8, comma) and XLSX (first sheet).
- Course: `code,title,units,collegeCode,description`.
- Curriculum: `programCode,yearLevel,term,courseCode,required`.
- Students: `studentNo,name,email,collegeCode,programCode,yearLevel,sectionName,status,studentType,contactNumber`.
- Enrollments: `studentNo,semesterName,courseCode,sectionName,status`.
- Photos: ZIP with `<studentNo>.<jpg|png>` plus optional `mapping.csv`
  (`studentNo,fileName`).

### 6.2 Behavior

- Preview parses, normalizes and validates; returns `{ total, valid, invalid,
  rows: [...], errors: [{ row, field, message }] }`.
- Commit re-validates, writes in batches of 500 inside a transaction per batch,
  and audits `{ kind, total, written, failed }`.
- Never partially write silently: return the exact failed rows.
- Student import updates existing students by `studentNo`; it does not create
  Supabase auth accounts. New students are provisioned with `authId = null` and
  `provisioned = true` if the import explicitly allows new rows and an email is
  present; otherwise the row is reported as unmatched.
- Exports must neutralize spreadsheet formula injection (`=`, `+`, `-`, `@` at
  the start of a cell) and never include secrets.

## 7. Security and privacy

- All writes require `requireEnrollmentWrite`; all reads require
  `requireEnrollmentRead` or ownership.
- Student QR token: HMAC-SHA256, timing-safe compare, version check, revocation,
  rate limit (reuse `ScanRateLimit`/audit-based limits), audit.
- Photos: private storage, MIME/size limits (JPEG/PNG/WebP, max 5 MB), no public
  URL, authenticated stream, audit reads.
- Import: max 10 MB, max 10,000 rows, extension/MIME check, no formulas executed,
  no SQL string building.
- Exports: authorize first, then stream; include only the caller's permitted
  fields.
- Logs: never log tokens, photos, contact details or full student rows.
- The public site stays frozen; no public enrollment routes.

## 8. Performance

- Indexes: `courses(code)`, `program_curriculum(programId, yearLevel, term)`,
  `course_offerings(semesterId, courseId)`, `enrollments(userId, semesterId)`,
  `enrollment_courses(offeringId, status)`, `student_profiles(status)`,
  `student_qr_credentials(userId)`.
- Lists paginate at 50 by default (max 200); use `select` and avoid N+1.
- QR sheets and exports stream/chunk; do not load a whole campus into memory.
- Import batches of 500; report progress.
- Benchmarks: list endpoints p95 under 500 ms on the local dataset; QR lookup
  under 300 ms; enrollment validation under 200 ms for 10 lines. The benchmark
  subagent measures and reports; the implementer does not self-certify.

## 9. File ownership

| Stream | Owns |
|---|---|
| SSOT/core (parent) | `docs/enrollment/**`, `prisma/schema.prisma`, `prisma/migrations/**`, `plan/tasks/T-00xx.md`, `app/components/layout/AppSidebar.vue`, `app/types/index.ts`, `package.json` |
| Core API | `server/utils/{students,academic,enrollment,semesters}.ts`, `server/api/enrollment/**`, `server/api/semesters/**`, `server/api/students/**` |
| Admin UI | `app/pages/manage/enrollment/**`, `app/components/enrollment/**`, `app/pages/manage/students/**` |
| QR | `server/utils/student-qr.ts`, `server/api/students/[id]/qr.ts`, `server/api/attendance/id-qr.ts`, `app/pages/scan.vue`, `app/utils/scan.ts`, `app/components/enrollment/Qr*`, `app/pages/manage/enrollment/id-qr.vue` |
| Integration | `server/utils/{audience,expected,analytics-data}.ts`, `server/api/events/**`, `server/api/analytics/**`, `server/api/fines/**`, `server/api/clearance/**`, `server/api/documents/**`, `app/pages/manage/events/[id].vue`, `app/pages/manage/analytics.vue` |
| Data | `server/api/enrollment/import/**`, `server/api/enrollment/export/**`, `server/utils/enrollment-import.ts`, `app/pages/manage/enrollment/import.vue` |
| Tests | `tests/unit/enrollment*.test.ts`, `scripts/e2e/enrollment*.e2e.mts`, `tools/enrollment-*`, `scripts/e2e/run.mts` (serialized) |

Shared files (`schema.prisma`, `app/types/index.ts`, `AppSidebar.vue`,
`package.json`, `scripts/e2e/run.mts`) are changed by the parent or by one owner
at a time; every other stream rebases/merges before touching them.
