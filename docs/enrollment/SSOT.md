# Enrollment System — Single Source of Truth (SSOT)

> **Read this first.** This branch (`ssot/enrollment`) is the epic branch for the
> enrollment system, student SSOT and ID-QR attendance work. It contains the
> plan, the decisions, the task board and the implementation. Every agent and
> every human working on this epic starts here.
>
> **Do not deploy this branch.** Only `main` and `develop` are Vercel-eligible.
> `ssot/enrollment` is integrated into `develop` at a stable milestone.

- **Epic branch:** `ssot/enrollment` (from `develop`)
- **Final integration:** `ssot/enrollment` → `develop` (PR; Kath or the owner merges)
- **Worktree (local):** `S:\Dev\Vue\usc-attendance-ssot`
- **GitHub repo:** `J-Akiru5/usc-attendance`
- **Owners:** Jeff (`@J-Akiru5`), Kath (`@kabicodo-dev`)
- **Last updated:** 2026-12-11

## 1. What this epic delivers

A production-grade, admin-side enrollment system for the USC/ISUFST student
body, plus the persistent student-ID QR that makes the student record useful at
the door.

In scope:

1. **Semester configuration** — academic year, term, dates, enrollment window,
   add/drop deadline, current term, max units. Extends the existing `Semester`
   table used by signature retention and budgets.
2. **Programs → Courses → Curriculum → Class offerings** — the full catalog.
   `Program` stays the degree (BSIT, CoEd, …); `Course` is the subject;
   `ProgramCurriculum` says which course belongs to which program/year/term;
   `CourseOffering` is the class actually offered in a semester, with block
   section, schedule, room, instructor and capacity.
3. **Term enrollment + course lines** — one enrollment per student per semester,
   one line per course offering, with full lifecycle statuses, capacity,
   duplicate, max-unit, schedule-conflict, prerequisite and year-level checks,
   admin override with reason, waitlist and add/drop.
4. **Transferees** — previous school, transfer date, credited courses with
   units/grades, prerequisite exemptions, irregular status and no block-section
   requirement.
5. **Student SSOT** — one canonical student record used by enrollment, events,
   attendance, fines, clearance, documents and analytics. Student statuses:
   `active`, `inactive`, `graduated`, `transferred`, `dropped`. Graduated
   students appear in an **Alumni** tab/filter.
6. **Student photos** — private storage, admin upload (single + bulk), student
   self-upload with admin approval, and a private authenticated read route.
7. **Persistent student-ID QR** — a signed, opaque, revocable token printed on a
   QR sheet. Scanning it in the portal opens the full profile; scanning it at an
   event records attendance after photo confirmation. The existing 30-second
   rotating attendance QR keeps working unchanged.
8. **Geofence tagging** — every scan stores the distance and inside/outside
   status; the admin can calibrate an event's geofence (lat/lng/radius) from the
   event page.
9. **Full integration** — event audiences by college/program/year/section/course,
   expected rosters, analytics, fines, clearance and document templates read the
   same student record.
10. **Import/export** — validated CSV/XLSX import with preview and error report
    for students, courses, curriculum and enrollments; exports for the same.
11. **Verification** — unit, API integration, live e2e, browser UI smoke, a11y
    and security/privacy review.

Out of scope for this epic: official registrar transcripts, grade submission,
tuition assessment, a public alumni directory, and elections.

## 2. Non-negotiables

- **Additive migrations only.** Never run `prisma migrate dev` or `reset` against
  a shared database. New columns have defaults or are nullable. New tables are
  additive. A migration must replay on a fresh database.
- **Server-side enforcement.** Every permission and validation is enforced in the
  Nitro API. The UI is cosmetic.
- **Student SSOT.** No module may maintain a second student list, a second
  placement source or a copied `program` string. Read the canonical student
  service.
- **Privacy.** Student photos and QR tokens are private. No PII in public URLs,
  logs, screenshots or the SSOT branch. Never print secrets or real student data.
- **Audit every write and every sensitive QR read.** Use the existing audit
  utilities.
- **Public site freeze.** The frozen public pages and the public parity gate are
  untouched. Enrollment is new dashboard routes only.
- **No deployment from this branch.** Local Docker only until the final merge.

## 3. Decisions

All product decisions are recorded in [`DECISIONS.md`](./DECISIONS.md). The
short version:

| ID | Decision |
|---|---|
| D-ENR-01 | Internal USC tracker; the record is the foundation for ISUFST-wide QR attendance. |
| D-ENR-02 | Programs stay; add Course (subject), curriculum, offerings and enrollment lines. |
| D-ENR-03 | One term enrollment per student per semester, with course lines. |
| D-ENR-04 | super_admin + `settings.manage` manage; staff read-only; students see their own record read-only. |
| D-ENR-05 | Signed opaque ID QR; profile lookup + check-in; photo confirmation at the door; token revocable. |
| D-ENR-06 | Full profile on scan: photo, identity, placement, contact, enrollment, fines/clearance summary. |
| D-ENR-07 | QR sheets only (no ID-card design). |
| D-ENR-08 | Extend the existing `Semester` table. |
| D-ENR-09 | Full lifecycle + validation rules; transferees supported. |
| D-ENR-10 | Full integration; student list is the single source of truth; graduates become alumni. |
| D-ENR-11 | Real files later; build validated import/export and a labeled demo catalog now. |
| D-ENR-12 | Backfill the current semester from existing placements. |
| D-ENR-13 | New top-level Enrollment section in the admin portal. |
| D-ENR-14 | Full verification gate. |
| D-ENR-15 | Local Docker Postgres now; production migration only after owner approval. |
| D-ENR-16 | `ssot/enrollment` is the epic branch for docs + code; final merge to `develop`. |
| D-ENR-17 | Tasks live in GitHub Issues + `plan/tasks/T-00xx.md`; approved label taxonomy. |
| D-ENR-18 | Kath is reviewer + implementer; agents may merge after green checks (unprotected branch), review expected when available. |
| D-ENR-19 | Merge `origin/develop` into the SSOT branch before each workstream; never rewrite shared history. |
| D-ENR-20 | Five student statuses + Alumni tab. |

## 4. Workflow

### Branches

- `ssot/enrollment` — epic branch. Docs + code. Not deployed.
- Task branches — `feat/enr-<task>-<slug>`, `test/enr-<task>-<slug>`,
  `docs/enr-<task>-<slug>`. Branch from `ssot/enrollment`.
- Task PRs target `ssot/enrollment`.
- Before each workstream, merge `origin/develop` into `ssot/enrollment`.
- Final integration: PR `ssot/enrollment` → `develop` after M5. Kath or the owner
  merges. This is the one automatic development deployment.

### Tasks

- Every task has an ID (`T-0013`…), a contract in `plan/tasks/`, a GitHub Issue,
  labels, a milestone and an owner.
- Claim a task by commenting on the Issue, assigning yourself, and setting
  `status: in-progress` plus the SSOT task board.
- A task PR updates the task board and adds evidence to the Issue.
- Definition of done: code + tests + docs + evidence + green checks + reviewed.

### Review

`ssot/enrollment` is unprotected (owner decision), so agents may merge after
green checks. Review is still expected: Kath or a second agent reviews when
available. Every code PR must include the actual commands and results, not a
claim. A reviewer may block a merge with a `status: blocked` label and a comment.

### Sync

- Merge `origin/develop` into `ssot/enrollment` before a workstream and before
  the final PR. No rebase, no force-push.
- If `develop` and the epic conflict, the integrator resolves on the epic branch
  and records the resolution in the PR.

## 5. Task board

The live board is [`TASKS.md`](./TASKS.md). GitHub Issues are the notification
surface; the task contracts are the agent-readable source.

| Milestone | Focus |
|---|---|
| M1 — Foundation | SSOT, schema, migrations, student SSOT, semester config |
| M2 — Enrollment core | Courses, curriculum, offerings, enrollment engine, admin UI |
| M3 — QR & ID | Student QR credential, QR sheets, photos, ID scan, geofencing |
| M4 — Integration | Event audience/roster/analytics, fines/clearance/documents, import/export |
| M5 — Verification | Unit/API/e2e, browser/a11y/security, hardening, release docs |

## 6. Current state (2026-12-11)

- **Current version:** `0.9.0-rc.1`, unreleased — see [`VERSION.md`](./VERSION.md)
  for the 0.x policy, the 1.0.0 gate and the release checklist.
- **Merged into `develop` on 2026-12-11 via PR #119** at merge commit
  `273f4acf13e48eb9ab5826f3e50992c320e80727`; the source branch was deleted
  after the merge was verified. Epic checkpoints:
  - `17245356` — SSOT docs, schema, migrations, pure domain rules, task board.
  - `2ffd6b29` — student SSOT, semester configuration, enrollment engine,
    admin UI, QR/ID, integration and export.
  - `d1339c2c` — data import, live e2e suite, security fixes and release docs.
  - `7f2dcfbd` — final accessibility fixes; merged by PR #119.
- Local database: Docker Desktop's engine hung during a Postgres checkpoint, so
  the test loop uses a **native Postgres 17 cluster on `127.0.0.1:5434`**
  (trust auth, local only). The Docker volume is preserved; the fallback is in
  `RUNBOOK.md`.
- Fresh-database migration replay works end-to-end: **37 migrations**, then the
  four colleges seed. Three baseline gaps were repaired additively:
  - `settings` table was in the Prisma schema but missing from migration history;
  - `users.canManageContent` was missing from migration history;
  - five CMS tables (`public_events`, `cms_officers`, `cms_projects`,
    `site_content`, `contact_submissions`) were missing from migration history.
  - Repair migrations: `20261016015000_baseline_repairs` and
    `20261210000000_baseline_cms`.
- Verification actually observed:
  - `npm run typecheck` — **pass**
  - `npm run typecheck:legacy` — **pass**
  - `npx vitest run` — **44 files / 756 tests pass**
  - `npm run build` — **pass** (final build 1m 18s) after all fixes.
  - `scripts/enrollment/smoke.ts` — **11/11 checks pass** (auto-fill, duplicate,
    max units, override, waitlist promotion, completion).
  - Live HTTP e2e (`E2E_ONLY=enrollment`) — **291/291 checks pass**. The first
    run found a partial-semester-PATCH defect; fixed in
    `server/utils/retention.ts` and rerun green.
  - Independent security review (`evidence/SECURITY-REVIEW.md`) found one
    blocker (staff geofence bypass) and one high (import bypassing the engine).
    Both are fixed and the suite was rerun **291/291**; remaining medium/low
    findings are listed in the report as follow-ups.
  - Lighthouse on the final production build: accessibility/best-practices/SEO
    **1.0** with no failures on the overview, semesters, courses, curriculum,
    offerings, enrollments, students, ID/QR and import pages.
  - Browser smoke on a dedicated port: semesters create + activate, course
    catalog listing, curriculum matrix, offering create with a meeting,
    enrollment create with auto-fill, Student 360 placement, and QR sheet
    generation. The first smoke found and fixed:
    - dashboard chrome hydration mismatch (client-only authenticated shell);
    - `readList(...).rows` envelope misuse in several UI pages;
    - duplicate initial load watchers in offerings/curriculum;
    - a port-3000 collision with another local Next.js app;
    - Student 360 placement selects not initializing (watchEffect);
    - missing local `QR_SECRET` / `STUDENT_QR_SECRET`.
- Task board: #98–#118. #100–#115 are closed. #116 (hardening, benchmark and
  release docs) stays open because the benchmark is deferred; #117 (Kath's
  independent review) stays open until she completes it.
- Version baseline: `0.9.0-rc.1` in `VERSION` and `package.json`;
  `CHANGELOG.md` reconstructs 0.1.0–0.9.0-rc.1. **1.0.0 is blocked until the
  Campus Administrator's written approval is recorded in `VERSION.md`.**
- **Final state:** merged into `develop`; the automatic development deployment
  completed (Vercel success) and `ci`, `axe` and `offline-queue` passed on the
  merge commit. Both verified-stale worktrees and the source branches were
  removed under `AGENTS.md` §7.
- **Remaining follow-ups:** the benchmark in T-0031 (#116) is deferred (the
  dataset is demo-sized and the host is resource-constrained); Kath's
  independent review in T-0032 (#117) is still open. Production and `1.0.0`
  remain gated on the Campus Administrator's written approval and a separate
  production database decision.

## 7. How an agent starts

1. Read this file, `DECISIONS.md`, `ARCHITECTURE.md`, `TASKS.md`, and the task
   contract in `plan/tasks/`.
2. Confirm the task is `ready` and its dependencies are `done`.
3. Use the task's worktree/branch. Do not edit another task's files.
4. Read the existing code and tests before changing them.
5. Implement, test, run the task's verification commands, update the task board
   and add evidence to the Issue.
6. Open a PR to `ssot/enrollment`. Include the evidence block.
7. Do not deploy. Do not touch the frozen public pages. Do not print secrets.

## 8. Evidence block (required in every PR)

```
Task: T-00xx
Branch: feat/enr-...
Commit: <sha>
Commands:
  - npx eslint .
  - npm run typecheck
  - npm run typecheck:legacy
  - npx vitest run
  - <task-specific e2e / browser / a11y>
Results: <pass/fail counts, artifacts, screenshots path>
Risks: <known limitations or "none">
Docs updated: docs/enrollment/TASKS.md, plan/tasks/T-00xx.md, Issue #...
```

## 9. Links

- Architecture: [`ARCHITECTURE.md`](./ARCHITECTURE.md)
- Decisions: [`DECISIONS.md`](./DECISIONS.md)
- Task board: [`TASKS.md`](./TASKS.md)
- Test plan: [`TEST-PLAN.md`](./TEST-PLAN.md)
- Runbook: [`RUNBOOK.md`](./RUNBOOK.md)
- Existing system plan: [`../PROFESSIONAL-SYSTEM-PLAN.md`](../PROFESSIONAL-SYSTEM-PLAN.md)
- Public freeze: [`../PUBLIC-SITE-FREEZE.md`](../PUBLIC-SITE-FREEZE.md)

## 10. Risks and open items

- The existing dev/production databases had manual schema objects; the repair
  migration closes the known gaps, but more may surface when the full chain is
  replayed from scratch. Keep the fresh-replay check in CI.
- A static printed QR can be photographed. The chosen mitigation is photo
  confirmation at the door, a server-side geofence, rate limiting and audit.
  The QR token is revocable/regenerable.
- Imported students may not have Supabase auth accounts. The `authId` link lets
  them be provisioned now and claim their account later; the claim flow must be
  tested.
- Full integration touches fines, clearance and documents. Those modules have
  their own invariants; integration must be additive and tested against the
  existing suites.
- Kath's tasks depend on her availability; the task board must not assume she is
  the only reviewer.
