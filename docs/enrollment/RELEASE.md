# Enrollment System — Release and Cutover Checklist

**Candidate version:** `0.9.0-rc.1` (see [`VERSION.md`](./VERSION.md))
**Epic branch:** `ssot/enrollment` (merged and deleted after verification)
**Final target:** `develop` (then production only on the owner's explicit instruction)
**Status:** **merged into `develop`** at `273f4ac` and deployed to the
development environment; production and `1.0.0` remain gated.

## 1. Scope

This release adds:

- Student SSOT (`authId`, statuses, alumni, transferees, backfill).
- Semester configuration (academic year, term, windows, add/drop, current term,
  max units).
- Course catalog, curriculum, prerequisites and class offerings/meetings.
- Term enrollment + course lines with validation, overrides, waitlists and
  add/drop.
- Persistent student-ID QR, QR sheets, private photos and ID check-in.
- Geofence tagging and calibrated event geofences.
- Event audience by course/offering, expected roster, analytics, fines,
  clearance and document audience integration.
- Validated import/export for students, courses, curriculum, enrollments and
  photos.

Out of scope: official registrar records, grades/transcripts, tuition
assessment, a public alumni directory, elections.

## 2. Pre-merge gate

Run in this order on the epic worktree:

1. `npx eslint .`
2. `npm run typecheck`
3. `npm run typecheck:legacy`
4. `npx vitest run`
5. `npm run build`
6. Fresh-database replay (drop a scratch DB, `prisma migrate deploy`, seed,
   read-only smoke)
7. Live HTTP e2e suite (T-0029) with throwaway data and cleanup
8. Browser UI + a11y + security review (T-0030)
9. Independent review (T-0032, Kath)

Record actual results in `docs/enrollment/evidence/` and the task Issues. Do not
merge if any gate is red or unrun.

## 3. Database changes

Migrations, in order:

- `20261016015000_baseline_repairs` — idempotent `settings` table and
  `users.canManageContent` repair (existing production rows were applied
  manually).
- `20261210000000_baseline_cms` — idempotent CMS tables that were applied
  manually in production.
- `20261211000000_enrollment_system` — additive enrollment/SSOT/QR/geofence
  schema.

Rules:

- Additive only. No existing column is dropped or narrowed.
- Apply to the verified **development** target first. Apply to production only
  after a separate, explicit owner decision.
- Never run `prisma migrate dev` or `reset` against a shared database.
- The migration must replay on a fresh database; the scratch-DB gate proves it.

## 4. Rollback

- Application: revert the merge commit on `develop` (do not force-push). The
  additive schema remains; old code ignores it.
- Database: restore the pre-migration snapshot if a migration itself must be
  undone. Do not drop columns or tables from a shared database as a rollback.
- QR: revoking a student credential invalidates printed copies; regenerating
  issues a new version.
- Imports: imports are audited and can be reversed by re-importing corrected
  rows; there is no silent partial write.

## 5. Integration into `develop`

1. Ensure `ssot/enrollment` is up to date with `origin/develop` (merge, never
   rebase).
2. Run the pre-merge gate on the merged tree.
3. Open a PR `ssot/enrollment` → `develop`; include the evidence block.
4. Kath or the owner reviews and merges.
5. The `develop` push is the one automatic Vercel development deployment. Do not
   add a duplicate manual deployment.
6. Verify `origin/develop` contains the merge commit and the deployment is green.
7. Preserve the source branch on the remote, then remove verified-stale
   worktrees under `AGENTS.md` §7.

**Verified integration (2026-12-11):** PR #119 merged `ssot/enrollment` into
`develop` at `273f4acf13e48eb9ab5826f3e50992c320e80727`. `ci`, `axe`,
`offline-queue` and the Vercel deployment all passed on the merge commit. The
source branch was deleted only after `develop` was verified to contain
`7f2dcfbd`, and the verified-stale worktrees were removed.

## 6. Production / v1.0.0

`1.0.0` is **not** released until:

- the Campus Administrator gives written approval (record it in `VERSION.md`);
- the production database migration is separately authorized;
- the owner creates and pushes the annotated `v1.0.0` tag;
- `node scripts/release-check.mjs --tag v1.0.0` passes (it refuses any tag that
  does not match `VERSION`);
- the owner publishes the GitHub Release.

An instruction to deploy `main` is not authorization for a production database
migration. Those are separate decisions.

## 7. Evidence to attach

| Gate | Command / artifact | Result | Date |
|---|---|---|---|
| ESLint | `npx eslint .` | **pass** | 2026-12-11 |
| Nuxt typecheck | `npm run typecheck` | **pass** | 2026-12-11 |
| Legacy typecheck | `npm run typecheck:legacy` | **pass** | 2026-12-11 |
| Unit tests | `npx vitest run` | **44 files / 756 tests pass** | 2026-12-11 |
| Production build | `npm run build` | **pass** (final 1m 18s) | 2026-12-11 |
| Fresh replay | scratch DB + `prisma migrate deploy` | **pass** | 2026-12-11 |
| Service smoke | `scripts/enrollment/smoke.ts` | **11/11** | 2026-12-11 |
| Browser smoke | dedicated production build; semesters, courses, curriculum, offering, enrollment, Student 360, QR sheet | **pass after fixes** | 2026-12-11 |
| Live e2e | `scripts/e2e/run.mts` (`E2E_ONLY=enrollment`) | **291/291 pass** (final rerun) | 2026-12-11 |
| Browser/a11y | Lighthouse on the production build, all enrollment pages | **1.0 accessibility, no failures** | 2026-12-11 |
| Security review | `docs/enrollment/evidence/SECURITY-REVIEW.md` | B1/H1 fixed; remaining medium/low follow-ups listed | 2026-12-11 |
| Integration | PR #119 merge into `develop` | **merged** at `273f4ac` | 2026-12-11 |
| Merge checks | `ci`, `axe`, `offline-queue`, Vercel | **all pass** | 2026-12-11 |
| Independent review | T-0032 (Kath) | pending | |
| Version check | `node scripts/release-check.mjs --tag v0.9.0-rc.1` | **OK** | 2026-12-11 |

## 8. Known risks

- The Docker Desktop engine hung during a Postgres checkpoint; local tests use a
  native Postgres cluster on `127.0.0.1:5434`. The Docker volume is preserved.
- A printed static QR can be photographed. Mitigations: photo confirmation at
  the door, geofence, rate limiting, audit and revocation/regeneration.
- Imported/provisioned students have no Supabase auth account until they claim
  one; the claim flow is implemented but must be covered live.
- Full integration touches fines, clearance and documents; the existing suites
  must stay green.
- The production database may still contain manual schema objects not covered by
  the two repair migrations. Inspect before the production migration.
- The T-0031 benchmark is deferred: the local dataset is demo-sized and the host
  is resource-constrained. Do not treat performance as measured until it runs.
- Kath's independent review (T-0032) has not run; the merge was not blocked on it
  because the owner directed the delivery and the review is a follow-up gate for
  the production cutover.
