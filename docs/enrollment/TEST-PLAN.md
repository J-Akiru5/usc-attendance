# Enrollment System — Test Plan

The completion claim is only valid with evidence. This plan defines the levels,
the commands, the data rules and the evidence format.

## 1. Environments

| Environment | Database | Auth | Purpose |
|---|---|---|---|
| Unit | none | none | Pure helpers and parsers |
| Local API | Docker Postgres `localhost:5433` | Supabase project from `.env` | Live route tests |
| Local UI | Docker Postgres `localhost:5433` | Supabase project from `.env` | Browser smoke, a11y |
| CI | Repository secret / test project | Test auth | Full gate |

Never run these suites against production or real student data. Test rows use
`@example.invalid` emails, `E2E-`/`e2e-` prefixes and are deleted in dependency
order.

## 2. Test levels

### 2.1 Unit (`tests/unit/enrollment*.test.ts`)

Pure functions only, no database:

- Academic code/name/unit/year-level parsing.
- Semester window and term validation.
- Schedule overlap and capacity decisions.
- Duplicate course, max units, prerequisite, year-level rules.
- Enrollment status transitions and totals.
- Transferee credit matching and prerequisite satisfaction.
- QR token sign/verify, tamper, expiry/version/revocation.
- Geofence distance and inside/outside/unknown classification.
- Import row parsing, normalization and error reporting.
- Export formula-injection neutralization.

### 2.2 API integration / live e2e

Each suite is a `scripts/e2e/enrollment-*.e2e.mts` file registered in
`scripts/e2e/run.mts`. It calls the real Nitro routes over HTTP and cleans up.

Required suites:

1. **Semesters** — create, edit, activate, overlap rejection, window enforcement,
   single-current, delete/archive rules.
2. **Catalog** — courses, curriculum, prerequisites, archive/delete rules,
   duplicate codes.
3. **Offerings** — CRUD, meetings, capacity, schedule conflicts, roster.
4. **Enrollments** — create term, auto-fill, line add/drop, duplicate, max units,
   capacity/waitlist, schedule conflict, prerequisite, year-level, override,
   complete, drop term, student read-only.
5. **Students SSOT** — statuses, alumni filter, transferee record/credits,
   placement correction, authId claim, backfill dry-run/apply.
6. **QR & photos** — token issue/regenerate/revoke, profile lookup, unauthorized
   access, photo upload/approve/stream, token tamper.
7. **ID check-in** — valid scan, photo confirmation required, geofence refusal,
   duplicate/open record, idempotency, offline sync, rate limit, audit.
8. **Integration** — event audience by course/offering, expected roster snapshot,
   analytics by program/course, fines/clearance read the same student, document
   filters.
9. **Import/export** — preview, invalid rows, commit, re-validate, export columns,
   CSV injection, limits.
10. **Permissions** — super_admin/settings manager/staff/student matrix; student
    own-only access; cross-student denial.

### 2.3 Browser UI smoke

Use Playwright (or the harness browser) against the local dev server:

- Login as manager.
- Enrollment overview loads.
- Create a semester, activate it.
- Create a course, add it to a curriculum.
- Create an offering with a meeting.
- Create an enrollment, add a line, see the validation error for a duplicate,
  override it, drop the line.
- Student list filters to Alumni; open Student 360; change status.
- Generate a QR sheet; preview the PDF/PNG.
- Scan an ID QR (token lookup) and confirm identity; verify the attendance row.
- Import a small CSV in preview; commit; see the result.
- Check console errors, failed network calls and layout at 360 px and 1280 px.

### 2.4 Accessibility

- axe-core on every new route, both viewports.
- Keyboard-only path through the enrollment create/edit forms.
- Visible focus, labels, error announcements, table headers, dialog focus trap
  and escape.
- No colour-only status; text alternatives for icons.
- Target WCAG 2.2 AA.

### 2.5 Security and privacy

- Unauthenticated request to every new route returns 401/403.
- Staff write returns 403; staff read returns 200.
- Student cannot read another student's enrollment/photo/QR.
- QR token tamper, wrong version, revoked token and random token are refused.
- Photo URL without a session is refused; no public object URL.
- Import rejects oversized files, unknown extensions, too many rows and formula
  payloads.
- Export neutralizes spreadsheet formulas.
- Audit rows exist for every write and every QR lookup/check-in.
- Logs contain no tokens, photos, contact details or full student rows.

## 3. Full gate

Run from the task worktree with the local database:

```powershell
$env:DATABASE_URL='postgresql://usc:usc_dev_local@localhost:5433/usc_attendance?schema=public'
$env:DIRECT_URL=$env:DATABASE_URL
npx eslint .
npm run typecheck
npm run typecheck:legacy
npx vitest run
npm run build
```

Then the live suites (one heavy job at a time):

```powershell
$env:DATABASE_URL='postgresql://usc:usc_dev_local@localhost:5433/usc_attendance?schema=public'
$env:DIRECT_URL=$env:DATABASE_URL
$env:E2E_ONLY='enrollment'   # runner must support this filter
npm run test:e2e
```

Then the browser smoke and a11y suite. Record the actual pass/fail counts and
screenshots. Do not claim a deferred check passed.

## 4. Fresh-replay gate

The migration chain must build a new database from zero:

```powershell
docker exec usc-enrollment-pg psql -U usc -d postgres -c 'DROP DATABASE IF EXISTS usc_replay WITH (FORCE);'
docker exec usc-enrollment-pg psql -U usc -d postgres -c 'CREATE DATABASE usc_replay;'
$env:DATABASE_URL='postgresql://usc:usc_dev_local@localhost:5433/usc_replay?schema=public'
$env:DIRECT_URL=$env:DATABASE_URL
npx prisma migrate deploy
```

Run the seed and a read-only smoke. Drop `usc_replay` afterwards. A failure here
blocks integration.

## 5. Evidence format

Every task PR/Issue comment includes:

```
Task: T-00xx
Commit: <sha>
Unit: <n> passed / <n> failed
API/e2e: <suite> — <n> checks passed / <n> failed
Browser: <routes> — <result>, screenshots at <path>
A11y: <routes> — <violations>
Security: <checks> — <result>
Fresh replay: <pass/fail>
Build: <pass/fail>
Deferred: <none or exact reason>
```

A reviewer may ask for a rerun. A rerun uses the same commands and records the new
result; old evidence is not deleted.
