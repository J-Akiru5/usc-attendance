# Enrollment System — Version Policy and Release Record

This file is the authority for the project's version number and for the
`1.0.0` gate. It applies to the whole repository, not only to the enrollment
epic.

## Current version

| Field | Value |
|---|---|
| Version | **`0.9.0-rc.1`** |
| Source of truth | [`VERSION`](../../VERSION) and `package.json` → `version` |
| Changelog section | [`CHANGELOG.md`](../../CHANGELOG.md) → `[0.9.0-rc.1]` |
| State | **Unreleased candidate.** No tag or GitHub Release exists for this version. It is merged into `develop`; it is not approved for production. |
| Branch | `develop` (merged from `ssot/enrollment` by PR #119; only `main` and `develop` deploy) |

The current candidate is the enrollment system, student SSOT and persistent
student-ID QR work. It is not approved for production and it is not `1.0.0`.

## The `0.x` policy

- The project stays on **`0.x.x`** until the Campus Administrator approves
  `1.0.0`.
- `0.x` releases may add features (minor) and fix defects (patch). Pre-release
  identifiers such as `-rc.1` are allowed and sort **before** their base version,
  so `0.9.0-rc.1` is a candidate for `0.9.0`, not a released `0.9.0`.
- `1.0.0` is reserved. It may not be written into `VERSION` or `package.json`,
  added to the changelog as released, tagged or published before the gate below
  is satisfied.
- A version number is not a deployment. Preparing `0.9.0` does not authorise a
  production deployment; deployment eligibility is governed separately.

## `1.0.0` approval record

**Gate:** `1.0.0` requires the **Campus Administrator's written approval**,
recorded in this file. Verbal approval, a chat message that cannot be attached,
a merge approval or an agent's inference does not satisfy the gate.

The record must state all of the following:

1. The approver's **name and title** (Campus Administrator).
2. The **date** of approval.
3. An explicit statement approving **version `1.0.0`** of this system for
   production use (or naming the exact scope approved).
4. The **written instrument**: a signed letter, memo, or an email that the owner
   can retain and reference. Record the reference or attach a copy; do not
   paraphrase it into existence.
5. The **owner's confirmation** that the version files and changelog were
   prepared for `1.0.0` after the approval.

Only the repository owner records this approval. Agents may prepare the
`1.0.0` release files **after** the approval is recorded, but may not record the
approval itself.

### Approval record table

| Approved? | Approver | Title | Date | Instrument / reference | Recorded by |
|---|---|---|---|---|---|
| **No** | — | — | — | — | — |

As of **2026-12-11**, no Campus Administrator approval has been granted or
recorded. The row above must be completed before any `1.0.0` work begins.

## Who may tag and publish

- **The repository owner** (`@J-Akiru5`) creates and pushes annotated tags and
  publishes GitHub Releases. The owner may delegate a named release in writing;
  without that, no one else tags or publishes.
- Kath (`@kabicodo-dev`) may review and merge code, but merging is not releasing
  and does not authorise a tag.
- **Agents prepare; they do not publish.** An agent may update `VERSION`,
  `package.json`, `CHANGELOG.md` and this file, run the gate and open a release
  PR. An agent must not run `git tag`, `git push --tags`, `gh release`, publish
  to npm or trigger a deployment to validate a release.
- The package is `"private": true`; there is no npm publication channel.
- A tag is not a deployment. `main` deployment remains a separate owner
  decision under the deployment policy, except where the owner explicitly
  instructs that specific deployment.

## Release checklist

Run this in order. A release is not ready until every item is true.

1. **Approval (only for `1.0.0`).** The approval record above is complete and
   names version `1.0.0`. For `0.x`, confirm the owner has approved the release.
2. **Version files agree.** `VERSION`, `package.json` → `version`, the changelog
   heading and the intended tag all carry the same `X.Y.Z` (or
   `X.Y.Z-rc.N`). Run `node scripts/release-check.mjs --tag vX.Y.Z`; it refuses a
   mismatch and refuses `v1.0.0` while the version is still 0.x.
3. **Changelog moved.** The entries for the release are under the version
   heading; `Unreleased` is empty or contains only genuinely later work. Every
   entry is true and cites a PR/commit only when it exists.
4. **Full gate.** Run the checks in
   [`TEST-PLAN.md`](./TEST-PLAN.md) §3 and record the actual pass/fail counts:
   `npx eslint .`, `npm run typecheck`, `npm run typecheck:legacy`,
   `npx vitest run`, `npm run build`, then the live e2e suites, browser smoke and
   a11y checks. A deferred check is not a pass.
5. **Fresh replay.** The migration chain builds a new database from zero and the
   seed plus read-only smoke succeed ([`TEST-PLAN.md`](./TEST-PLAN.md) §4).
6. **Evidence.** The issue/PR carries the evidence block, including commands,
   results, risks and deferred checks.
7. **Owner tag.** After review, the owner creates the annotated tag
   (`git tag -a vX.Y.Z -m "vX.Y.Z"`) and publishes the GitHub Release. Tags and
   release assets are immutable; fix forward with a new patch, never re-tag.
8. **Post-release check.** Confirm the tag and release point at the verified
   commit, the version files match, and the release notes match the changelog
   section. Do not deploy just to verify a release.

## Reconstructed version map

These entries are **retrospective**: no tags were created for them. Evidence is
the merge commits in `git log`, the plan tracker §14 and
`plan/milestones/M-0001.md`. The full entries are in `CHANGELOG.md`.

| Version | Scope | Evidence |
|---|---|---|
| `0.1.0` | Nuxt foundation (P0) | PR #26, merged 2026-10-17 |
| `0.2.0` | Core portal and parity (P1) | PRs #29–#37, merged 2026-10-18 |
| `0.3.0` | Events and attendance (P2) | PRs #39–#43, merged 2026-10-18 |
| `0.4.0` | Analytics, audience, notifications (P3) | PRs #44–#47, merged 2026-10-18/19 |
| `0.5.0` | Fines, excuses, payments, clearance, consent, cancellation (P4) | PRs #48–#51, #53, #62–#64, merged 2026-10-19/20 |
| `0.6.0` | Finance (P6) | PR #56, merged 2026-10-19 |
| `0.7.0` | Documents (P7) | PR #54, merged 2026-10-19 |
| `0.8.0` | Launch hardening and benchmark amendments T-0001…T-0012 (P8) | PRs #67–#73, #76–#78, #82–#83, #86–#88, merged 2026-10-20…22 |
| `0.9.0-rc.1` | Enrollment system, student SSOT and ID QR (current epic) | `ssot/enrollment`, branched from `develop` on 2026-12-11 at `c413e9d` (base commit dated 2026-10-22); issues #98–#118. **Unreleased.** |
| `1.0.0` | Reserved | **Not released.** Requires the written approval above. |

Note: P7 (documents, PR #54) merged chronologically a little before P6
(finance, PR #56); the map follows the roadmap's phase order, not merge order.
The plan's §14 checkboxes for P6/P7 are stale — both phases are present in the
code and in the merge history.

## Existing tags

`pre-nuxt` is the only tag in the repository. It marks the legacy Vite build
kept for rollback at the P1 cutover; it is not a SemVer release. No `v*` release
tag exists.
