# Enrollment Task Board

Live issues are the notification surface; these contracts are the agent-readable source. Update this table in the same PR that changes a task status.

| ID | Milestone | Task | Owner | Stream | Status | Deps | Issue | PR |
|---|---|---|---|---|---|---|---|---|
| T-0013 | M-0002 | SSOT foundation, local database and task board | opencode | core | done | — | #98 | — |
| T-0014 | M-0002 | Enrollment schema, additive migrations and pure domain helpers | core-agent | core | done | T-0013 | #99 | - |
| T-0015 | M-0002 | Student SSOT, statuses, alumni and transferee records | core-agent | core | done | T-0014 | #100 | — |
| T-0016 | M-0002 | Semester configuration, current term and enrollment windows | core-agent | core | done | T-0014 | #101 | — |
| T-0017 | M-0003 | Course catalog, curriculum, prerequisites and import | core-agent | core | done | T-0014 | #102 | — |
| T-0018 | M-0003 | Course offerings, meetings, capacity and schedule validation | core-agent | core | done | T-0017 | #103 | — |
| T-0019 | M-0003 | Enrollment engine APIs | core-agent | core | done | T-0015, T-0016, T-0018 | #104 | — |
| T-0020 | M-0003 | Admin UI — Enrollment shell and Semesters | kath (UI/UX) | admin-ui | done | T-0016 | #105 | — |
| T-0021 | M-0003 | Admin UI — Courses and Curriculum | kath (UI/UX) | admin-ui | done | T-0017 | #106 | — |
| T-0022 | M-0003 | Admin UI — Offerings and Enrollments | kath (UI/UX) | admin-ui | done | T-0018, T-0019 | #107 | — |
| T-0023 | M-0003 | Admin UI — Students, Alumni and Transferees | kath (UI/UX) | admin-ui | done | T-0015 | #108 | — |
| T-0024 | M-0004 | Student QR credential, QR sheets and photo pipeline | qr-agent | qr-id | done | T-0015 | #109 | — |
| T-0025 | M-0004 | ID QR scan, check-in, geofence tagging and calibration | qr-agent | qr-id | done | T-0019, T-0024 | #110 | — |
| T-0026 | M-0005 | Event audience, expected roster and analytics integration | integration-agent | integration | done | T-0019 | #111 | — |
| T-0027 | M-0005 | Fines, clearance and documents SSOT integration | integration-agent | integration | done | T-0015, T-0019 | #112 | — |
| T-0028 | M-0005 | Import/export and bulk photo upload | data-agent | integration | done | T-0015, T-0017, T-0019 | #113 | — |
| T-0029 | M-0006 | Unit, API and live e2e test suite | test-agent-1 | test | done | T-0014, T-0015, T-0016, T-0017, T-0018, T-0019, T-0020, T-0021, T-0022, T-0023, T-0024, T-0025, T-0026, T-0027, T-0028 | #114 | — |
| T-0030 | M-0006 | Browser UI, accessibility and security review | test-agent-2 | test | done | T-0020, T-0021, T-0022, T-0023, T-0024, T-0025, T-0026, T-0027, T-0028 | #115 | — |
| T-0031 | M-0006 | Hardening, benchmark and release/cutover documentation | hardening-agent | test | in-progress | T-0029, T-0030 | #116 | — |
| T-0032 | M-0006 | Independent review gate (Kath) | kath | test | ready | T-0020, T-0021, T-0022, T-0023, T-0024, T-0025, T-0026, T-0027, T-0028, T-0029, T-0030 | #117 | — |

## Ownership note

Kath owns the UI/UX stream (T-0020-T-0023) and the browser/a11y review (T-0030). Implementation agents may support her, but UI/UX sign-off is hers.

Status notes: T-0030 completed with Lighthouse 1.0 on every enrollment page and a
security review whose one blocker and one high finding were fixed. T-0031 release
docs are complete but the benchmark is deferred (demo dataset, constrained host).
T-0032 awaits Kath's independent review.

## Label taxonomy

- `area:*` — db, api, ui, ssot, qr, integration, tests, docs
- `type:*` — feature, refactor, test, bug, security, chore
- `prio:*` — p0, p1, p2
- `status:*` — ready, in-progress, blocked, review, done
- `size:*` — s, m, l
- `agent:*` — opencode, kath
- `stream:*` — core, admin-ui, qr-id, integration, test

## Milestones

- **M1 Foundation** — T-0013 to T-0016
- **M2 Enrollment core** — T-0017…T-0023
- **M3 QR & ID** — T-0024…T-0025
- **M4 Integration** — T-0026…T-0028
- **M5 Verification** - T-0029 to T-0032
