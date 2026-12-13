# Enrollment Epic — Independent Security & Permissions Review

- **Task:** T-0030 (independent review; read-only)
- **Date:** 2026-12-11
- **Reviewer:** independent subagent (security/permissions)
- **Repository/worktree:** `S:\Dev\Vue\usc-attendance-ssot`
- **Branch:** `ssot/enrollment` (HEAD `2ffd6b2`; the worktree also contains uncommitted/untracked enrollment files — see §6)
- **Scope:** `server/api/enrollment/**`, `server/api/attendance/id-qr.ts`, `server/api/events/[id]/geofence.ts`, `server/api/documents/audience.ts`, `server/api/events/audience-options.ts`, `app/pages/manage/enrollment/**`, `app/components/enrollment/**`, `app/pages/scan.vue`, plus the changed event routes and shared server utilities they call.
- **Method:** static code review only. **No** unit, API, e2e, browser, build or runtime test was executed. No feature code was changed.

## 0. Blocker summary

> **Blocker: YES — 1.**
>
> **B1 — Any staff account can change an event geofence through the general event PATCH, bypassing the new manager-only geofence route, and the bypass writes no audit row.** The epic makes geofence calibration manager-only (`server/api/events/[id]/geofence.ts:19`) and hides the calibration UI from staff (`app/pages/manage/events/[id].vue:718-725`), but the existing `PATCH/PUT /api/events/:id` accepts `lat`, `lng` and `radiusMeters` after only `requireStaff` (`server/api/events/[id].ts:99,125-127`) and does not audit the general update. A staff account can therefore relocate the venue and enlarge the radius (or set it far away), and ID-QR check-ins will pass the geofence (`server/api/attendance/id-qr.ts:162-170`). This defeats both the new authorization rule and the “audit every write” non-negotiable.
>
> **No authentication/authorization blocker was found in the enrollment routes themselves:** all 44 route files under `server/api/enrollment/**` call `authenticate()`; no anonymous access and no verified student cross-access path was found.

## 1. Findings

| Severity | file:line | Finding | Evidence | Recommended fix |
|---|---|---|---|---|
| **blocker** | `server/api/events/[id].ts:98-130` | **B1. Manager-only geofence is bypassable by staff and is unaudited.** The general event PATCH accepts geofence fields with only `requireStaff`, so the new manager-only `/geofence` route is not the only write path; the general write has no `auditWrite`. | `requireStaff(user)` at 99; `lat`/`lng`/`radiusMeters` written at 125-127 with `parseFloat`/`parseInt` and no bounds; audit calls exist only for series/delete (163, 181, 208). Staff hold `staff.access` (`prisma/migrations/20261018140000_add_rbac/migration.sql:70-77`). The manager-only route is `server/api/events/[id]/geofence.ts:19`; the UI hides its panel from staff (`app/pages/manage/events/[id].vue:718-725`). ID-QR enforcement reads the same event fields (`server/api/attendance/id-qr.ts:162-170`). | Reject `lat`/`lng`/`radiusMeters` in `[id].ts` and route all geofence writes through `/geofence`; or require `settings.manage` for those fields. Validate lat/lng/radius bounds there too and audit before/after. Add e2e: staff PATCH geofence → 403; manager → 200 + audit row. |
| **high** | `server/api/enrollment/import/enrollments.ts:110-200` | **H1. Enrollment import bypasses the enrollment engine’s validation and lifecycle.** Rows create/update enrollments and lines directly from the CSV, without checking student status, enrollment window, capacity, max units, schedule, prerequisites, year level, or allowed status transitions. | Validation only resolves references and duplicates (`server/utils/enrollment-import.ts:501-643`). Commit writes `status: 'enrolled'` (line 153), promotes drafts (165-169), and writes the CSV line status including `completed`/`dropped` (176-197). `capacity_full` is non-overrideable in the normal engine (`server/utils/enrollment-domain.ts:320-336`), but import does not call that engine. The route is manager-only (`requireSettingsManager` at 35), so this is a control bypass, not privilege escalation. | Re-run `validateEnrollmentLine`/`assertWindow` per row inside the commit transaction, reject non-active students, enforce capacity/waitlist and max units, restrict status transitions, and audit per-enrollment changes. Add e2e for a full offering, inactive student and closed window. |
| **medium** | `server/api/enrollment/students/by-qr.ts:32-49,209-222` | **M1. QR profile lookup has no rate limit and refuses are not audited.** A staff/delegated account can perform unlimited lookups, and malformed/forged/revoked token attempts leave no audit row. | The route authenticates and authorizes but never calls `assertScanBudget` (contrast `server/api/attendance/id-qr.ts:49`). Audit occurs only on the success path (209-222). Token probing and bulk profile scraping are therefore unthrottled and unlogged. | Apply `assertScanBudget` (or a separate lookup budget) before token evaluation; audit refusals with a refusal code and bounded metadata (never the token). |
| **medium** | `server/api/enrollment/students/by-qr.ts:34`; `app/pages/scan.vue:707-709`; `server/api/enrollment/students/[id]/qr.ts:95-136` | **M2. The static QR token travels in a GET query string and token/profile JSON lacks `Cache-Control: no-store`.** Query strings commonly land in access/proxy logs and browser history; the token response can be cached. | `by-qr` reads `query.token` (line 34) and the scanner builds `?token=...` (scan.vue 707-709). `qr.ts` returns the token in JSON without cache headers. Photos, QR sheets and exports already set `no-store` (`photo.ts:310`, `qr-sheet.ts:236,316`, `export/[kind].ts:279`), so the gap is inconsistent. | Move the token to a POST body (or a dedicated header) for lookup; set `Cache-Control: private, no-store` and `Vary: Authorization` on QR/profile JSON; scrub query logging if the GET shape must remain. |
| **medium** | `server/api/enrollment/students/[id]/qr.ts:114-136` | **M3. `POST /students/:id/qr` returns an existing token without an audit row.** Only the credential-creation branch audits; the idempotent existing branch returns the token unlogged. | Audit is inside `if (issue.created)` (124-133); the existing branch returns `serialize(...)` at 136 with no `auditRead`/`auditWrite`. The GET branch is audited (102-109), so a manager can bypass the read audit with POST. | Audit every token access (including the existing branch) with actor/target and a `surface` detail; or return 409/`no_credential` when it already exists and require GET for retrieval. |
| **medium** | `server/api/enrollment/students/by-qr.ts:42-49,166-168`; `server/api/enrollment/students/[id]/photo.ts:264-267`; `app/pages/scan.vue:1221-1240` | **M4. A delegated ID-QR helper cannot load the private photo, yet check-in can still be confirmed.** Delegation authorizes the profile lookup (`scan` scope) but the photo route allows only owner/manager/`staff.access`; the confirm control does not require a successfully loaded photo. | `by-qr` allows a non-staff `scan` delegate and returns `photoUrl`; `photo.ts` then returns 403 for a student helper because it checks `staff.access`, not event scope. `StudentPhoto.vue` shows “Photo unavailable”; the confirm button is disabled only by `eligible`, the checkbox and event presence (scan.vue 1227, 1240). The server only checks the boolean (`id-qr.ts:92-93`). | Allow an active event-scoped `scan` delegation to read the approved photo, or return a short-lived signed photo URL from `by-qr` after the scope check. Disable confirm until the photo has loaded. Consider requiring an approved photo or an explicit manager override for no-photo check-ins. |
| **medium** | `server/api/enrollment/students/index.ts:17-62`; `server/api/enrollment/offerings/[id]/roster.ts:15-77`; `server/api/enrollment/alumni.ts:13-51`; `server/api/documents/audience.ts:20-74`; `server/api/enrollment/enrollments/index.ts:23-72`, `[id].ts:27-31`, `[id]/lines.ts:23-28`; `server/api/enrollment/students/[id]/transferee.ts:27-34`, `transferee/credits.ts:25-31`; `server/api/enrollment/import/students.ts:69-92,192-207`, `import/enrollments.ts:76-101,253-267`, `import/photos.ts:45-63,132-147` | **M5. Sensitive bulk/list reads are not audited.** These routes return names, student numbers, emails, contact numbers, transferee notes, grades or full import previews, but write no `auditRead`. | The 360 (`students/[id].ts:91-98`), photo stream/queue and QR routes are audited; the lists and import previews are not. The architecture requires sensitive reads to be accountable, and §7 says logs must not contain full rows — audit metadata can satisfy both. | Add `auditRead` with target type (student/list/import), target id/count and surface. For large lists, one row per request with `count` is sufficient; never put PII in `details`. |
| **medium** | `server/api/enrollment/import/students.ts:173-189`; `server/api/enrollment/import/enrollments.ts:234-250`; `server/api/enrollment/import/photos.ts:116-129`; `server/api/enrollment/qr-sheet.ts:163-174,210-228` | **M6. Bulk import and QR-sheet audit is aggregate-only and cannot reconstruct per-record changes.** No student/enrollment/photo IDs, changed fields or credential-issuance IDs are recorded. | Audit details contain only counts (`total/valid/invalid/written/failed`), and the QR sheet records only `count/issuedCredentials`. A status/email/line change or bulk token issuance cannot be traced to an individual after the fact. | Record a batch id plus bounded per-row audit rows inside the same transaction (or a stored manifest linked by batch id). For QR sheets, audit the issued student IDs or a manifest hash. |
| **medium** | `server/utils/enrollment-import.ts:872-908`; `server/utils/enrollment-import.ts:30-34,810-825`; `server/api/enrollment/students/[id]/photo.ts:335-353`; `server/utils/course-catalog.ts:436-458,493-496` | **M7. Upload bodies are buffered before size checks, and ZIP/XLSX decompression is unbounded.** Photo ZIP entries are decompressed before the 5 MB per-file check; all entries are kept in memory; only the compressed upload is capped. | `readPhotoZip` calls `.async('uint8array')` for every entry and pushes it into `entries` (900-905); `validatePhotoEntries` checks 5 MB only after allocation (810-825). `MAX_BULK_PHOTO_BYTES` is applied to JSON (928-933) and compressed multipart (990), not to the decompressed total. Photo upload reads the multipart body after a `content-length` pre-check only (photo.ts 335-353), so a chunked body bypasses the early limit. XLSX has the same compressed-vs-decompressed gap. | Enforce a per-entry uncompressed limit from the ZIP metadata, cap the decompressed total, stream one entry at a time and abort on the first violation. Enforce body-size limits at the framework/proxy layer for multipart routes. Add zip-bomb tests. |
| **medium** | `server/api/enrollment/enrollments/index.ts:83-102`; `server/api/enrollment/students/[id]/status.ts:56-69`; `server/api/enrollment/semesters/[id].ts:74-82` | **M8. Writes and their audit rows are not atomic on most routes.** If `auditWrite` fails, the business write is already committed while the response is 500. | These routes perform `prisma.*.create/update/delete` and then call `auditWrite` separately. QR regenerate/revoke and photo approval already use a transaction for both (`qr/regenerate.ts:40-60`, `photo/approve.ts:65-101`), showing the intended pattern. | Wrap the write and audit in one `prisma.$transaction`, or use an outbox with guaranteed delivery. Add a fault-injection test. |
| **medium** | `server/utils/enrollment.ts:186-188,356-364` | **M9. Capacity is a count-then-create check and can be exceeded under concurrency.** Two concurrent adds can both see a free seat and both write `enrolled` lines. | `enrolledCount` reads `count(...)` before the transaction’s create; `validateEnrollmentLine` makes the decision from that number (`enrollment-domain.ts:320-328`); no row lock, serializable isolation or DB constraint protects the seat. | Lock the offering row (`SELECT ... FOR UPDATE`) or use a serializable transaction/conditional insert and re-count inside it; add a concurrency test. |
| **medium** | `server/utils/enrollment-import.ts:681-688` | **M10. Export formula-injection neutralization misses leading-whitespace and LF variants.** The check only looks at the first byte and does not include `\n`. | `safeExportCell` uses `/^[=+\-@\t\r]/` and does not `trimStart()`. A value such as `" =1+1"` or `"\n=1+1"` is not prefixed. Import rejects formulas (`formulaPayload` trims), but export is the remaining gap. | Trim the displayed value before checking, include `\n`, and test `" =1+1"`, `"\n=1+1"`, `"\t@SUM"`. |
| **low** | `server/api/enrollment/students/[id]/status.ts:45-47` | **L1. `graduatedAt` is not validated.** An invalid string becomes an Invalid Date and Prisma throws a 500; a status change needs no reason. | `new Date(String(body.graduatedAt))` is used without `Number.isNaN`; the route otherwise caps the reason at 300 chars but does not require one. | Reuse the `dateOrNull` pattern from `transferee.ts:9-14`; require a reason for graduated/status changes if policy requires it. |
| **low** | `server/api/events/[id]/geofence.ts:30-32` | **L2. Explicit null geofence fields become 0.** `Number(null) === 0` and `Number('') === 0`, so a partial body can move the venue to 0,0. | Latitude/longitude are coerced before the range check; the range check accepts 0. | Require a present number/string (reject `null` and empty string) before coercion. |
| **low** | `server/utils/course-catalog.ts:246-257` | **L3. Prerequisite cycles are not detected.** Self and duplicate edges are blocked, but A→B then B→A is accepted and makes both prerequisites unsatisfiable. | `assertPrerequisiteEdge` only compares the two IDs and the direct edge list. | Walk the prerequisite graph (bounded) before insert and reject a cycle. |
| **low** | `app/pages/manage/enrollment/courses.vue:31` (and the other page metas); `app/components/layout/AppSidebar.vue:16`; `app/pages/manage/enrollment/id-qr.vue:18` | **L4. UI role/capability checks do not match the server exactly.** Enrollment pages allow `client`, the sidebar hides Enrollment from `client`, and the ID/QR page checks legacy flags instead of the capability list. The server is correctly stricter; this is UX inconsistency, not a guard. | Page metas use `roles: ['super_admin','staff','client']`; `requireEnrollmentRead` rejects `client` (no `staff.access`). `id-qr.vue` uses `auth.canManageSettings` rather than `capabilities.includes('settings.manage')`. | Align page metas/sidebar with the server capability, and use the capability list in `id-qr.vue`. |
| **low** | `server/utils/auth.ts:83,108`; `server/utils/http.ts:95`; `server/api/enrollment/import/photos.ts:111` | **L5. Logs can contain PII.** Auth failures log the email; unhandled errors are logged raw (Prisma errors can include values); the photo import logs the storage error message. | `console.error('[auth] … email:', user.email)` / `payload.email`; `console.error('[api] unhandled error:', err)`; `console.error('… photo failed:', err.message)`. | Log user/request ids and error codes only; redact emails and row values. |
| **low** | `app/utils/scan-queue.ts:14`; `app/composables/useScanQueue.ts` | **L6. The offline queue stores raw static QR tokens (and names) in IndexedDB unencrypted.** The architecture permits the token in the queue and the server re-verifies, but a lost/shared phone retains long-lived credentials. | `QueuedScan` has `token?: string`; entries are persisted by `useScanQueue` for offline sync. The ownership lock is client-side and only prevents a different signed-in officer from syncing. | Minimize retention and clear on logout; encrypt queue records with a device key where feasible; prefer rotating tokens for offline queueing; document the residual risk. |
| **low** | `server/utils/enrollment.ts:162-168` | **L7. Prerequisite completion is not restricted to previous semesters.** Any completed line, including the current term, satisfies a prerequisite. | `completedCourseIds` queries all completed lines for the user with no semester constraint. | Filter to semesters that end before the enrollment’s semester (or completed before the term start). |

## 2. Area-by-area result

| Review item | Result |
|---|---|
| 1. Authentication on every route | **Pass.** All 44 files under `server/api/enrollment/**` call `authenticate()`. `id-qr`, `geofence`, `documents/audience` and `events/audience-options` authenticate too. No anonymous enrollment route found; only `OPTIONS` is unauthenticated (CORS preflight, no data). |
| 2. Write authorization | **Mostly pass.** Enrollment writes use `requireEnrollmentWrite`/`requireSettingsManager`; staff reads use `requireEnrollmentRead`; student self routes check `user.id`. **Fail at the event boundary:** geofence writes are possible for staff via `PATCH /api/events/:id` (B1). |
| 3. Student cross-access | **Pass.** `GET /students/:id`, 360, transferee, credits and rosters require enrollment read (staff/manager). QR self-read checks `user.id === studentId`; other students are refused. Photo approved reads allow owner, manager or staff, never another student. |
| 4. QR privacy | **Mostly pass.** Token payload is only `{u,v,i}` (opaque user id, version, issued-at), HMAC-SHA256 with timing-safe compare, version/revocation checks, `photoConfirmed === true`, open event, geofence, idempotency, rate limit, open-record uniqueness, and audit without the token. Gaps: no lookup rate limit/refusal audit (M1), token in query + no no-store (M2), existing-token POST unaudited (M3), delegated photo (M4). |
| 5. Photo privacy | **Pass.** Private store, no public URL, authenticated stream with `private, no-store`, magic-byte MIME detection (JPEG/PNG/WebP), 5 MB cap, pending/approved/rejected, owner/manager-only unapproved, manager approval, storage-key traversal guard in both storage backends. Gap: delegated helper photo (M4) and body/decompression limits (M7). |
| 6. Import/export | **Partial.** Auth manager-only, 10 MB/10,000-row limits for CSV/XLSX, formula cells rejected on import, formula neutralization on export, batch transactions, no secrets. Gaps: enrollment import bypasses domain rules (H1), ZIP/XLSX decompression DoS (M7), export formula edge cases (M10), aggregate audit (M6). |
| 7. Audit coverage | **Partial.** Every write route has an `auditWrite` (with the atomicity caveat M8), and QR/photo/360/export/import-commit reads are audited. Gaps: sensitive list/preview reads (M5), refused QR lookups (M1), existing-token POST (M3), aggregate import/QR-sheet audit (M6), unaudited event geofence update (B1). No raw tokens/photos in audited details found. |
| 8. Validation | **Mostly pass, with one control bypass.** Negative units/year levels rejected; self-prerequisite rejected; cross-semester offering rejected in the normal engine; capacity is non-overrideable; overrides require a non-empty reason; max units/prereq/year-level overrides are recorded. Gaps: enrollment import bypasses these entirely (H1), capacity race (M9), unbounded override/drop reasons (low), prerequisite cycles (L3), current-term prerequisite completion (L7). |
| 9. UI is not the guard | **Pass except B1.** Write controls are hidden from staff, but every write is independently guarded server-side. The manager-only geofence UI is cosmetic because the general event PATCH still permits staff (B1). No `v-html`, `innerHTML`, `eval`, or secret env access was found in the new UI. |
| 10. Error leakage | **Mostly pass.** `defineApiHandler` returns generic 500s and does not echo stack traces; photo storage errors are swallowed and replaced with 404/503; QR refusal messages are fixed strings. Gaps: PII can reach logs (L5); token/profile JSON can be cached (M2/L6); no raw tokens/photos in responses beyond the intended token endpoints. |

## 3. Verified positive controls (evidence)

- **Enrollment auth:** every route file under `server/api/enrollment/**` contains `authenticate(`; write routes use `requireSettingsManager` or `requireEnrollmentWrite`; read routes use `requireEnrollmentRead`; `/mine` requires `role === 'student'` and filters `userId: actor.id`.
- **QR token:** `server/utils/student-qr.ts:36-43` payload shape; `101-103` HMAC; `146-195` prefix/shape/signature/payload validation; `203-226` credential version/revocation; `251-277` check-in photo/student status rules. No PII in the payload; no token in audit details (`id-qr.ts:202-218`).
- **ID check-in:** `server/api/attendance/id-qr.ts:49` rate limit; `92-93` `photoConfirmed === true`; `119-160` signature/credential/student; `162-176` event window/status, geofence and duplicate open record; `178-200` create with `qrKind:'id'`, `idQrVersion`, geofence distance/status; partial unique index `attendance_event_open_unique` (`prisma/migrations/20260708181121_add_checkout_and_time_windows/migration.sql:59-61` and `20261020170000_attendance_open_unique/migration.sql`).
- **Photos:** `server/api/enrollment/students/[id]/photo.ts:40` 5 MB; `94-115` filesystem path traversal guard; `249-268` approved/unapproved authorization; `310-318` no-store/nosniff/same-origin; `355-360` magic-byte MIME detection; `370-390` store-then-DB with cleanup; `392-410` pending supersede and audit.
- **Import/export limits:** `server/utils/course-catalog.ts:25-28` 10 MB/10,000/500; `492-537` upload size/extension/row checks; `580-588` formula rejection; `server/utils/enrollment-import.ts:681-688` export neutralization.
- **Audit helper:** `server/utils/audit.ts:150-172` writes actor/target/role/ipHash/requestId; `181-189` `auditRead` refuses an unnamed target; no mutation helpers exist.
- **UI privacy:** no `v-html`, `innerHTML`, `localStorage`, `sessionStorage`, `console.*`, or secret env access in the enrollment UI; `StudentPhoto.vue` and `QrSheetPanel.vue` fetch with the bearer token and use short-lived blob URLs; no public photo URL.

## 4. Blocker remediation order

1. **B1** first: close the event PATCH geofence path and audit it. This is merge-blocking for the geofence/ID-QR portion.
2. **H1** before accepting the enrollment import feature: run the enrollment engine on import rows.
3. **M1–M4** before the QR/ID-QR milestone sign-off: lookup budget/refusal audit, token transport/cache, POST audit, delegated photo.
4. **M5–M10** as hardening before the final `ssot/enrollment` → `develop` review; **L1–L7** can be filed as follow-ups unless the owner wants them in this epic.

## 5. What would need a runtime test (not run here)

These static conclusions should be confirmed by the T-0030 e2e/browser matrix:

- 401/403 matrix for every route as anonymous, staff, manager and student.
- Cross-student photo/QR/360/transferee/credits denial.
- QR token tamper, wrong version, revoked, random, and a token for another student.
- ID-QR: missing `photoConfirmed`, outside geofence, closed event, duplicate open record, idempotent replay, rate limit, delegated helper with/without photo access.
- Import: full offering, inactive student, closed window, zip bomb, 10 MB/10,000-row boundaries, formula payloads.
- Export: `" =1+1"`, `"\n=1+1"`, `"\t@SUM"` cells.
- Audit rows for writes and sensitive reads, with no token/photo/PII in details.
- Staff PATCH geofence → 403 and an audit row after B1 is fixed.

## 6. Scope, files and commands

**Repository state note:** `git status` shows staged index deletions and untracked replacements for the enrollment files (the worktree content was reviewed). `git worktree list` shows the primary `develop` worktree at `S:/Dev/Vue/usc-attendance`, this `ssot/enrollment` worktree, and `S:/Dev/Vue/usc-attendance-ssot2` on `ssot/enrollment-work`. No worktree or branch was modified.

**Documents read (full):**
- `docs/enrollment/SSOT.md`
- `docs/enrollment/ARCHITECTURE.md`
- `docs/enrollment/DECISIONS.md`
- `docs/enrollment/TEST-PLAN.md`
- `plan/tasks/T-0030.md`

**Server routes read (all 44 files under `server/api/enrollment/**`):**
`alumni.ts`, `mine.ts`, `qr-sheet.ts`, `courses/index.ts`, `courses/[id].ts`, `courses/[id]/prerequisites.ts`, `courses/[id]/prerequisites/[prerequisiteId].ts`, `curriculum/index.ts`, `curriculum/[id].ts`, `enrollments/index.ts`, `enrollments/[id].ts`, `enrollments/[id]/complete.ts`, `enrollments/[id]/drop.ts`, `enrollments/[id]/lines.ts`, `enrollments/[id]/lines/[lineId].ts`, `enrollments/[id]/validate.ts`, `export/[kind].ts`, `import/courses.ts`, `import/curriculum.ts`, `import/enrollments.ts`, `import/photos.ts`, `import/students.ts`, `offerings/index.ts`, `offerings/[id].ts`, `offerings/[id]/meetings.ts`, `offerings/[id]/meetings/[meetingId].ts`, `offerings/[id]/roster.ts`, `semesters/index.ts`, `semesters/[id].ts`, `semesters/[id]/activate.ts`, `semesters/[id]/summary.ts`, `students/index.ts`, `students/[id].ts`, `students/by-qr.ts`, `students/[id]/photo.ts`, `students/[id]/photo/approve.ts`, `students/[id]/placement.ts`, `students/[id]/qr.ts`, `students/[id]/qr/regenerate.ts`, `students/[id]/qr/revoke.ts`, `students/[id]/status.ts`, `students/[id]/transferee.ts`, `students/[id]/transferee/credits.ts`, `students/[id]/transferee/credits/[creditId].ts`.

**Adjacent routes read:**
- `server/api/attendance/id-qr.ts`
- `server/api/events/[id].ts` (changed)
- `server/api/events/[id]/geofence.ts`
- `server/api/events/[id]/audience.ts` (changed)
- `server/api/events/audience-options.ts`
- `server/api/documents/audience.ts`
- `server/api/events/index.ts` (auth grep)

**Server utilities read (full or relevant sections):**
`server/utils/auth.ts`, `rbac.ts`, `http.ts`, `audit.ts`, `enrollment.ts`, `enrollment-domain.ts`, `enrollment-import.ts`, `course-catalog.ts`, `offerings.ts`, `semesters.ts`, `students.ts`, `student-qr.ts`, `attendance-rules.ts`, `rate-limit.ts`, `retention.ts`, `delegation.ts`, `academic.ts`, `pagination.ts`, `attendance-photo.ts`.

**Schema/migrations inspected:**
`prisma/schema.prisma` (Attendance, StudentPhoto, StudentQrCredential, ScanRateLimit, enrollment models), `prisma/migrations/20261018140000_add_rbac/migration.sql`, `prisma/migrations/20260708181121_add_checkout_and_time_windows/migration.sql`, `prisma/migrations/20261020170000_attendance_open_unique/migration.sql`.

**UI inspected:**
- `app/pages/scan.vue` (ID-QR flow, confirm, queue, token handling, template)
- `app/utils/scan.ts`
- All 11 files under `app/pages/manage/enrollment/**` (read/grepped security-relevant sections)
- All 36 files under `app/components/enrollment/**` (enumerated; read/grepped security-relevant sections; full reads of `GeofenceCalibration.vue`, `qr/StudentPhoto.vue`, `qr/QrSheetPanel.vue` sections, `shell/enrollment-ui.ts` section)
- `app/components/layout/AppSidebar.vue`
- `app/pages/manage/events/[id].vue` (geofence mount and audience roster)
- `app/stores/auth.ts`, `app/middleware/auth.global.ts`

**Commands used (static inspection only):**
- `git branch --show-current`, `git log -3 --oneline`, `git status --short`, `git worktree list --porcelain`
- `git ls-tree -r --name-only HEAD server/api/enrollment`, `git diff HEAD --stat/--name-status`
- `Get-ChildItem -Recurse -File … | Measure-Object -Line`
- `Select-String` over routes/UI/utils for `authenticate`, `require…`, `auditWrite`, `auditRead`, `v-html`, `localStorage`, `console.`, `token`, `SERVICE_ROLE`, `DATABASE_URL`, etc.
- `Get-Content -LiteralPath` for the cited files.

**Not run:** `npm run typecheck`, `npm run typecheck:legacy`, `npx vitest run`, `npm run build`, `npm run test:e2e`, Playwright/axe, Docker/Postgres, any HTTP call. No runtime claim is made.

## 7. Report path

`docs/enrollment/evidence/SECURITY-REVIEW.md`

## 7. Parent resolution (after the review)

The parent addressed the merge-blocking and highest-risk findings:

| Finding | Status | Change |
|---|---|---|
| **B1** event PATCH geofence bypass | **Fixed** | `server/api/events/[id].ts` now requires `settings.manage` when `lat`, `lng` or `radiusMeters` is present, and writes an `event_updated` audit row. The dedicated `/events/:id/geofence` route remains the manager path. |
| **H1** import bypasses the engine | **Fixed** | `server/api/enrollment/import/enrollments.ts` calls `enrollmentWindowState` and `validateLine` per active row inside the commit transaction. Capacity/waitlist, student status, max units, schedule, prerequisites, year-level and duplicate checks apply. Historical `dropped`/`completed` rows are exempt from seat checks but still recorded. Invalid rows are reported, not written; an all-invalid newly created term is removed. |
| **M1** QR lookup unlimited/unaudited | **Fixed** | `students/by-qr.ts` calls `assertScanBudget` and audits refused signature/credential attempts with a bounded code (never the token). |
| **M2** token caching | **Partially fixed** | `by-qr.ts` and `students/[id]/qr.ts` set `Cache-Control: no-store`. The token still travels in a GET query for scanner compatibility; moving it to a POST body remains a follow-up. |
| **M3** existing-token POST unaudited | **Fixed** | The idempotent existing branch writes `student_qr_existing_returned`. |
| **M9** capacity race | **Fixed** | `addLineInTx` locks the offering row with `SELECT ... FOR UPDATE` before the capacity count/create. |
| **M10** export formula edge cases | **Fixed** | `safeExportCell` now matches leading whitespace/newlines before `= + - @` and prefixes the cell. |
| **L1** invalid graduation date | **Fixed** | `status.ts` validates `graduatedAt` and returns 400 instead of a Prisma 500. |
| **L2** null geofence -> 0,0 | **Fixed** | `geofence.ts` requires present `lat`, `lng` and `radiusMeters` before coercion. |
| **M5** sensitive list/preview audit | **Partially fixed** | Enrollment import preview is audited. The remaining list routes are a follow-up because per-list audit volume needs an owner policy. |

Remaining follow-ups (not merge blockers after the fixes above): M4 delegated photo
access/confirm gating, M5 remaining list reads, M6 per-record import/QR-sheet
audit manifests, M7 ZIP/XLSX decompression bounds, M8 write+audit transactions,
L3 prerequisite cycles, L4 exact UI capability alignment, L5 PII in existing
logs, L6 offline queue token retention, L7 prerequisite completion restricted to
prior semesters.

The enrollment live e2e suite was rerun after B1/H1: **291/291 pass**.
