# Enrollment live E2E evidence

**Task:** T-0029 — unit, API and live e2e suite
**Date:** 2026-12-11 20:44 +08:00; rerun 2026-12-11 20:52 +08:00
**Branch / HEAD:** `ssot/enrollment` at `2ffd6b2` plus the local test/fix work
**Owner of this run:** independent live-test agent (test code only); the
partial-PATCH fix was made by the parent after the failure was reported.

## Result

```
npx tsx scripts/e2e/run.mts
E2E_ONLY=enrollment
→ 1 selected suite: enrollment.e2e.mts
→ 290 passed, 1 failed, 0 skipped   (first run)
→ suite exit 1

after the fix:
→ 291 passed, 0 failed, 0 skipped
→ suite exit 0
```

The first run found a real API defect in
`PATCH /api/enrollment/semesters/:id` (partial edit without dates). The parent
fixed the root cause in `server/utils/retention.ts` (`parseDay` now accepts an
already-parsed `Date`), and the suite was rerun: **291/291 pass**.

After the security review, the suite was rerun again with the B1 event-geofence
guard and the H1 import validation in place: **291/291 pass** (same command,
same environment). A final rerun after the M1/M2/M3/M9/M10/L1/L2 fixes also
passed **291/291**.

## Command and environment

```powershell
$env:DATABASE_URL='postgresql://usc@127.0.0.1:5434/usc_attendance?schema=public'
$env:DIRECT_URL=$env:DATABASE_URL
$env:E2E_ONLY='enrollment'
$env:E2E_PORT='3311'
npx tsx scripts/e2e/run.mts
```

- Native Postgres `127.0.0.1:5434/usc_attendance` (trust auth), verified reachable
  by the runner (`[e2e] database reachable`).
- The runner started its own Nuxt dev server on `127.0.0.1:3311` and its local
  email-capture server. The claim/verification email therefore went to the
  capture inbox; no real email was sent.
- `E2E_ONLY=enrollment` selected **exactly one** suite:
  `[e2e] running 1 selected suite(s): enrollment.e2e.mts`.
- Full transcript (including every check label): `e2e-enrollment.log` in this
  directory.

## Section counts (final run)

| Section | Passed | Failed | Skipped |
|---|---:|---:|---:|
| Fixtures | 1 | 0 | 0 |
| Semesters | 20 | 0 | 0 |
| Catalog and curriculum | 31 | 0 | 0 |
| Offerings and meetings | 24 | 0 | 0 |
| Enrollment engine | 33 | 0 | 0 |
| Student SSOT | 23 | 0 | 0 |
| Permissions matrix | 53 | 0 | 0 |
| QR, photos and ID check-in | 51 | 0 | 0 |
| Integration (audience, analytics, fines, documents) | 13 | 0 | 0 |
| Import and export | 23 | 0 | 0 |
| Completion and window enforcement | 6 | 0 | 0 |
| Audit evidence | 13 | 0 | 0 |
| **Total** | **291** | **0** | **0** |

The claim test ran in this run (`0 skipped`) because the runner's own email
capture was in use.

## Defect found and resolved

**Route:** `PATCH /api/enrollment/semesters/:id`
**Request body:** `{ "academicYear": "2027-2028", "maxUnits": 24, "addDropDeadline": "2027-06-20" }`
**Expected:** `200` with the edited semester.
**Actual:** `400`

```json
{"error":"Start and end dates must be valid dates"}
```

Reproducible condition: a PATCH that omits `startsOn` and `endsOn`.
The same route with explicit dates succeeds in the suite
(`PATCH { startsOn: "2027-06-01", endsOn: "2027-12-31", maxUnits: 6 }` → 200),
which isolates the defect to the partial-edit merge path.

**Root cause (code inspection, not a fix):**
`server/utils/semesters.ts` merges the stored row in `parseSemesterConfig`
(`parseSemesterConfig(body, configOf(existing))`), so `startsOn`/`endsOn` arrive
as `Date` objects. `validateSemester` → `parseDay` in `server/utils/retention.ts`
only accepts strings (`typeof v === 'string' ? v : ''`) and therefore parses
`new Date('')` as an invalid date. Any partial semester PATCH fails for this
reason — including changing only `maxUnits`, the enrollment window, or the
academic year.

**Impact:** an admin editing one semester field from the UI without resending
both dates gets a 400. The e2e suite works around it for its setup edits, but
the defect itself was a failing acceptance check.

**Fix:** `parseDay` in `server/utils/retention.ts` now returns an already-parsed
`Date` unchanged. Rerun: **291 passed, 0 failed, 0 skipped**.

## What was covered and passed

1. **Permissions matrix** — anonymous 401 on 11 enrollment/analytics/QR/import
   routes; staff read 200 on 16 routes and 403 on 13 writes; `settings_manager`
   (role `staff` + `canConfigure`) writes 201/200; student 403 on module reads
   and other-student records, 200 on their own `/mine`, QR and photo.
2. **Semesters** — create, explicit-date edit, activate, single-current
   enforcement across two activations, overlap 409, invalid dates/term/units
   400, enrolment-window and add/drop deadline validation 400, summary counts,
   hard delete when unreferenced.
3. **Catalog / curriculum / offerings** — course create/edit/search/archive/
   delete guards, duplicate code 409, prerequisite edge + duplicate + self-edge,
   curriculum matrix add/edit/duplicate/delete, offering placement derivation,
   meetings add/overlap 409/adjacent edit/delete/invalid, list/detail, capacity
   edit, roster, archive-not-delete.
4. **Enrollment engine** — auto-fill of required curriculum only, duplicate term
   409, duplicate course 409, dry-run validation, full-section waitlist, drop +
   promotion, max units 409 + override, schedule conflict + override, missing
   prerequisite + override, year-level mismatch + override, totals, term drop,
   refused post-drop writes, student `/mine`.
5. **Student SSOT** — search, Student 360, statuses (`inactive`, `graduated`,
   restore), Alumni filter, year-level/placement correction, transferee record
   and credits, credited-course prerequisite satisfaction, provisioned row
   claimed in place through `/api/auth/register` (same internal id, `authId`
   linked, `provisioned=false`, `claimedAt` set) and signed-in `/mine`.
6. **QR and photos** — issue/idempotent issue/read self, staff refusal, profile
   lookup, tamper 403, malformed 400, regenerate version bump, old token 403
   `wrong_version`, revoke, revoked lookups/sheets 403/409, regenerate clears
   revocation; PNG and PDF sheets; private photo upload/pending/queue/owner
   read/approval/approved stream; cross-student photo 403; anonymous 401.
7. **ID check-in** — no photo confirmation 400, malformed token 400, replaced
   version 403, valid check-in 201 (`method=qr`, `qrKind=id`, geofence inside,
   version 3), idempotent replay 200 `replayed`, reused key for another student
   409, duplicate open record 403, outside geofence 403, student caller 403,
   inactive student 403, geofence calibration 200/restore.
8. **Integration** — offering and course audiences resolve only enrolled
   students; audience description; expected-roster snapshot frozen and read
   back; analytics by program and course include the canonical placement and
   ID-QR attendance; fines stay readable for a graduate; document audience
   selector by program and by enrolled course.
9. **Import/export** — course preview/commit (formula cell rejected, not
   executed), curriculum preview/commit, student import preview/commit
   (provisioned `authId=null`), enrollment import preview/commit
   (`source=import`, C5 line), missing-column 400; course/student/enrollment CSV
   export headers and rows, staff export 200, anonymous export 401, and formula
   neutralization (`'=1+1…`, `'+SUM(…`) in an exported cell.
10. **Audit** — rows observed for semester/course/offering/enrollment creation,
    QR issue/regenerate/revoke, photo approval, ID check-in, QR profile read,
    course/student/enrollment import, and enrollment export.

## Cleanup evidence

Before the run, the local database held the pre-existing demo fixture:
`2 users`, `1 student`, `1 semester` (`First Semester 2026-2027`, current),
`4 DEMO-* courses`, `1 offering`, `1 enrollment`.

After the run (same database):

```json
{"testUsers":0,"testStudents":0,"testSemesters":0,"testCourses":0,"testOfferings":0,"testEnrollments":0,"testEvents":0,"demoUsers":2,"demoCourses":4,"current":["First Semester 2026-2027"]}
```

The suite also restores the semester that was current before the run, and
deletes the uploaded student-photo files from the private filesystem store.

## Lint

```
npx eslint scripts/e2e/enrollment.e2e.mts --fix   # applied formatting
npx eslint scripts/e2e/enrollment.e2e.mts          # 0 errors
npx eslint scripts/e2e/run.mts                     # 0 errors
```

## Files changed by this test work

- `scripts/e2e/enrollment.e2e.mts` — new 12-section live suite (290 checks).
- `scripts/e2e/run.mts` — registered `enrollment.e2e.mts`; `E2E_ONLY` now accepts
  an exact suite, a name without `.e2e.mts`, or a prefix
  (`E2E_ONLY=enrollment` selects it).
- `docs/enrollment/evidence/E2E.md` — this report.
- `docs/enrollment/evidence/e2e-enrollment.log` — full transcript.

No feature, schema, migration or package file was edited. No unit test was added:
the existing pure-helper suites (`enrollment-domain`, `catalog`, `offerings`,
`student-qr`, `student-qr-checkin`, `audience-enrollment`, `expected`) already
cover the pure rules; this work adds the live HTTP layer they lacked.

## Notes / limitations

- An earlier attempt pointed the suite at a manually-started dev server on port
  3200. That server was connected to the same local database, so the suite was
  run there with `E2E_CLAIM=off` (its email capture was not guaranteed). It
  aborted when the server was stopped by its owner; that partial run is not the
  source of the result above. The authoritative run is the runner run recorded
  here, with the claim test enabled and `0 skipped`.
- Browser UI, accessibility and performance benchmarks are T-0030/T-0031 and
  are out of scope for this suite.
- The one failure is a real product bug, not a test defect: `PATCH` semesters
  with a partial body. Every other required behavior in this pass list was
  observed over real HTTP with the statuses shown in the transcript.
