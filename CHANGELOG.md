# Changelog

All notable changes to the USC Digital Portal are recorded here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
The standard categories are Added, Changed, Deprecated, Removed, Fixed and
Security; a category appears only when it has a true entry for that version.

> **No release has been tagged or published.** `0.9.0-rc.1` is an unreleased
> candidate, and every version below it is **retrospective**: reconstructed from
> `docs/PROFESSIONAL-SYSTEM-PLAN.md` §14, `plan/milestones/M-0001.md` and the
> merge commits in `git log`. Those earlier versions were never tagged, so their
> dates are the dates the work merged, not release dates. PR numbers are cited
> only where the merge commit is present in this repository's history.
>
> The version policy, the `1.0.0` approval gate and the release checklist live in
> [`docs/enrollment/VERSION.md`](docs/enrollment/VERSION.md).

## [Unreleased]

_Nothing yet. Add new work here; move it into a version section only when the
version files and the changelog are prepared together._

## [0.9.0-rc.1] — unreleased candidate (branch created 2026-12-11)

Enrollment system, student SSOT and persistent student-ID QR. This is the
current enrollment epic on `ssot/enrollment`; it is **not tagged, released or
deployed**. The APIs, admin UI, QR flow and import/export described in the epic
plan are still being built — the items below are what exists in the candidate so
far.

### Added

- Enrollment SSOT documentation pack: `docs/enrollment/SSOT.md`,
  `DECISIONS.md` (D-ENR-01…D-ENR-25), `TEST-PLAN.md`, `TASKS.md`,
  `ARCHITECTURE.md` and `RUNBOOK.md`.
- Task contracts `plan/tasks/T-0013.md`…`T-0033.md` and GitHub issues #98–#118.
- Additive enrollment schema and migration `20261211000000_enrollment_system`
  for semesters, the course catalog, curriculum, offerings, term enrollments and
  enrollment lines, transferee records, student QR credentials and geofence
  tagging.
- Pure enrollment domain helpers in `server/utils/enrollment-domain.ts`, with 23
  unit tests in `tests/unit/enrollment-domain.test.ts`.
- Local Docker Postgres via `compose.enrollment.yml` (`localhost:5433`) for
  development and fresh-replay checks.
- Baseline repair migrations `20261016015000_baseline_repairs` and
  `20261210000000_baseline_cms`, closing schema objects that were in the Prisma
  schema but missing from migration history.

### Changed

- The student record becomes the single source of truth for enrollment, events,
  attendance, fines, clearance, documents and analytics.
- `Semester` is extended for academic year, term, enrollment window, add/drop
  deadline, current term and maximum units; the existing retention and budget
  uses keep working.

### Security

- The persistent student-ID QR is specified as a signed, opaque, revocable
  token; profile reads and check-ins are audited, photos stay private and the
  existing 30-second attendance QR is unchanged.
- No deployment from `ssot/enrollment`; only `main` and `develop` are eligible.

## [0.8.0] — retrospective; merged 2026-10-20 to 2026-10-22

Launch hardening and the industry-benchmark amendments T-0001…T-0012
(`plan/milestones/M-0001.md`). Never tagged.

### Added

- Expected-roster snapshot frozen at window close, so reports and fines
  reproduce after a transfer (T-0001 / BC-4; PR #67).
- Offline-queue durability: `storage.persist()`, unsynced banner, storage
  pressure warning, hard cap at 500 scans and the golden-path reload test in CI
  (T-0004 / BC-6; PR #68, workflow PR #69).
- Document classification, redacted public copies, audited publishing and
  redaction-aware search (T-0005 / BC-9; PR #70).
- Audit-log integrity: target type/id, actor role, salted IP hash, request id,
  audited sensitive reads and an audit-health endpoint (T-0002 / BC-10;
  PR #73).
- Self-service privacy export and a rectification queue (T-0007 / BC-11;
  PR #76).
- Both scan moments and a per-scan idempotency key (T-0006 / BC-5; PR #77,
  authorization ordering fixed in PR #78).
- Officer-bound attendance queue, one open record per officer and a scan rate
  limit (T-0008; PR #82).
- Manual check-in photo evidence with a 90-day retention rule (T-0009; PR #83).
- Email-eligible audience shown against the daily budget (T-0010; PR #86).
- Plain-language privacy and rights page, readable without a session (T-0011;
  PR #88).
- Scanner feedback by touch, haptics, torch and QR countdown (T-0012; PR #87).

### Changed

- Accessibility gate upgraded to WCAG 2.2 AA with axe in CI (T-0003 / BC-13;
  PR #71); its first run found and fixed the missing `main` landmark on
  `/register` (PR #72).
- Final pre-cutover verification recorded: public parity 28/28, live batch
  27 suites / 820 checks with zero failures, offline-queue golden path green,
  migrations 34/34 applied (M-0001; docs commit `6affe25`).

### Fixed

- The BC-5 batch exposed an authorization-ordering regression; fixed in PR #78.
- `fix(r2)`: the attendance photo store uses its own bucket (PR #96).

### Security

- Audit rows are append-only in code and asserted by a test; raw client
  addresses are never persisted (BC-10; PR #73).
- Public document readers serve a redacted version instead of the original when
  one exists (BC-9; PR #70).

_The production cutover of `usc.syntaxure.dev` from the legacy Vite app to Nuxt
was still outstanding at this point (plan §14; `docs/CUTOVER.md`). Nothing in
this entry claims that cutover happened._

## [0.7.0] — retrospective; merged 2026-10-19

Documents and resolutions archive (P7). Never tagged.

### Added

- Documents schema with types, auto-numbering, versions, attachments, tags,
  visibility (`public` / `officers`) and full-text search (PR #54).
- Officer archive, public archive and the management UI, covered by the live
  documents suite (PR #54).

## [0.6.0] — retrospective; merged 2026-10-19

Finance, budget and liquidation (P6). Never tagged.

### Added

- Finance schema, capabilities and additive migration (PR #56).
- Budget lines, ledger entries, the proposal state machine with external
  noted/approved steps, receipts and the liquidation report (PR #56).
- Finance API and workspace, plus the public transparency board (PR #56).
- Unit tests for the state machine, money handling and liquidation document,
  and a live finance e2e suite (PR #56).

## [0.5.0] — retrospective; merged 2026-10-19 to 2026-10-20

Fines, excuses, payments, clearance, integrity/consent and event cancellation
(P4). Never tagged.

### Added

- Fine rules resolved event → category → global, integer-centavo money, nightly
  auto-generation and the fines UI (PR #48).
- Excuse requests with object-storage evidence, approval/denial and automatic
  waiver (PR #49).
- Payments, clearance certificates, public verification with live
  recomputation, and issue/revoke actions (PR #51).
- Consent captured with its version, and the reminder, announcement and fine
  crons moved to GitHub Actions so they are Hobby-safe (PR #50).
- One-way event cancellation that makes a cancelled event inert for check-in,
  registration, reminders and fines (PR #53).

### Changed

- The council decision deltas D-01…D-08: sanction map, platform-aware scanner,
  late threshold 15 minutes, payment capability, trimmed `/verify` response and
  inbox-first announcement email (PR #62, #63, #64).
- Audience resolution follows the student profile, so an officer who is also a
  student reaches the monetary path (PR #64).

## [0.4.0] — retrospective; merged 2026-10-18 to 2026-10-19

Analytics, audience, notifications and announcements (P3). Never tagged.

### Added

- Analytics dashboards and Student 360, with a live reconciliation against the
  CSV export (PR #44).
- Event audience by college, year level or section, with one shared resolver
  used by analytics, the door and fines (PR #45).
- Notification core: inbox, email, preferences, dedupe-safe reminders and
  waitlist-promotion notices (PR #46).
- Announcements with compose/preview, scheduling, pinning and per-recipient
  delivery logs (PR #47).

## [0.3.0] — retrospective; merged 2026-10-18

Events and attendance (P2). Never tagged.

### Added

- Event calendar with categories and per-category colours (PR #39).
- Registration, capacity and a first-come-first-served waitlist (PR #40).
- Recurring events using a documented RFC 5545 subset, with one real event row
  per occurrence (PR #41).
- Student-ID barcode scanning and a scoped student lookup, alongside QR
  scanning (PR #42).
- Offline scanner queue that preserves scan order and judges each scan as of
  the moment it was taken (PR #43).

## [0.2.0] — retrospective; merged 2026-10-18

Core portal and parity (P1). Never tagged.

### Added

- H3 ports of the legacy `api/_lib` modules into `server/utils/`, with the
  existing unit suite green (PR #29).
- Public site ported verbatim, public-parity gate 28/28 across 14 routes and two
  viewports (PR #30).
- Portal pages ported: dashboard, events, check-in, QR, scan, duty, attendance,
  settings, students, users and registration (PR #31).
- QR token lifetime reduced to 30 seconds with a matching portal countdown
  (PR #32).
- Academic reference data (colleges, programs, year levels, sections) and the
  student profile placement fields (PR #33).
- RBAC roles, capabilities and backfill of existing accounts (PR #34).
- `useDataTable` with server paging, filters, saved views and CSV export
  (PR #35).
- Signature images moved from Postgres to object storage per row, keeping the
  database backend as a fallback (PR #37).
- Database-backed `/api/health` and the daily Resend email-quota guard
  (PR #36).

## [0.1.0] — retrospective; merged 2026-10-17

Nuxt foundation (P0). Never tagged.

### Added

- Nuxt 4 + Nuxt UI dashboard scaffold on `feat/p0-nuxt-foundation`, replacing
  the Vite app on the branch while keeping the legacy app recoverable at the
  `pre-nuxt` tag (PR #26).
- Supabase auth and route middleware, including login, OAuth/PKCE confirmation
  and password reset.
- USC navy/gold theme and the dashboard, public and auth layouts.
- CI for lint, Nuxt typecheck, legacy typecheck and unit tests.
- Vercel preview output while the live site remained on the legacy app.

## [1.0.0] — Reserved, not released

No entries. `1.0.0` may not be prepared, tagged or published until the Campus
Administrator's **written approval** is recorded in
[`docs/enrollment/VERSION.md`](docs/enrollment/VERSION.md#100-approval-record).
Until then the project stays on `0.x.x`.
