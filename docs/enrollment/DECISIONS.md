# Enrollment System — Decision Register

These decisions were made by the owner on 2026-12-11. They are binding for the
epic. Change one only through a new decision entry and a note in the SSOT, never
silently.

| ID | Decision | Consequence |
|---|---|---|
| **D-ENR-01** | The enrollment record is an **internal USC tracker**, not the registrar's official system. It is the foundation for ISUFST-wide QR attendance. | No transcripts, grades or tuition assessment. The student record must scale to the whole campus. |
| **D-ENR-02** | **Programs stay** (BSIT, CoEd, …); add **Course** (subject), **ProgramCurriculum**, **CourseOffering** and enrollment lines. | `Program` is the degree; `Section` remains the block cohort; `CourseOffering` is the class. |
| **D-ENR-03** | **One term enrollment per student per semester**, with one line per course offering. | `Enrollment` + `EnrollmentCourse`; a term summary is always available. |
| **D-ENR-04** | `super_admin` and holders of `settings.manage` manage enrollment. Staff are read-only. Students see their own record read-only. | New `enrollment.manage` capability is optional; reuse `settings.manage` and `admin.all` for v1. |
| **D-ENR-05** | The printed ID QR is a **signed opaque token** that supports **profile lookup and check-in**. A static QR is a sharing risk, so check-in requires **photo confirmation at the door** and is audited. The token is revocable/regenerable. | New `StudentQrCredential`; new ID-QR scan endpoint; scanner two-step flow; existing 30-second QR unchanged. |
| **D-ENR-06** | An authorized scan shows the **full profile**: photo, name, student number, college/program/year/section, contact, current enrollment, fines/clearance summary. | Student photos are required; private storage + authenticated read. |
| **D-ENR-07** | **QR sheets only**, no ID-card design. | Generate printable QR labels/PDF; the physical ID design stays outside the system. |
| **D-ENR-08** | **Extend the existing `Semester`** table. | Add academic year, term, enrollment window, add/drop deadline, current flag, max units; retention and budgets keep working. |
| **D-ENR-09** | **Full lifecycle + validation**: draft/enrolled/dropped/completed/waitlisted; capacity, duplicate course, max units, schedule conflict, prerequisite, year-level; override with reason; audit. | Pure domain helpers + API enforcement. |
| **D-ENR-10** | **Full integration**: the student list is the single source of truth; graduates become alumni. | `authId`, statuses, canonical student service; events/attendance/fines/clearance/documents/analytics read it. |
| **D-ENR-11** | Real data files will come later; build **validated import/export** and a **labeled demo catalog** now. | Import preview + commit; seed demo courses; no fake production claims. |
| **D-ENR-12** | **Backfill the current semester** from existing student placements. | Backfill script with dry-run report; mark `source: backfill`; requires a current semester. |
| **D-ENR-13** | New **top-level Enrollment section** in the admin portal. | Nav: Enrollment → Semesters, Courses, Curriculum, Offerings, Enrollments, Students/Alumni, ID/QR, Import. |
| **D-ENR-14** | **Full verification gate**: unit + API + live e2e + browser UI smoke + typecheck/lint/build. | M5 tasks; no completion claim without evidence. |
| **D-ENR-15** | **Local Docker Postgres** for development; production migration only after owner approval. | `localhost:5433`; no shared Supabase writes; migration proof on a fresh DB. |
| **D-ENR-16** | `ssot/enrollment` is the **epic branch for docs + code**. | Task PRs target it; final PR to `develop`; not deployed. |
| **D-ENR-17** | Tasks live in **GitHub Issues + `plan/tasks/T-00xx.md`**; approved label taxonomy. | Every task has an Issue, labels, milestone, owner and contract. |
| **D-ENR-18** | **Kath** (`@kabicodo-dev`) is **reviewer + implementer**. The SSOT branch is unprotected; agents may merge after green checks; review is expected when available. | Kath can own tasks, review and merge to SSOT; final `develop` merge is Kath or the owner. |
| **D-ENR-19** | Merge `origin/develop` into `ssot/enrollment` before each workstream. | No rebase, no force-push, no history rewrite. |
| **D-ENR-20** | Five student statuses: **active, inactive, graduated, transferred, dropped**, plus an **Alumni tab**. | `StudentProfile.status`; alumni = graduated; no separate alumni table. |
| **D-ENR-21** | **Transferees**: previous school, transfer date, credited courses with units/grades, prerequisite exemptions, irregular status, no block section required. | `TransfereeRecord` + `TransferredCourse`; `studentType` = regular / irregular / transferee. |
| **D-ENR-22** | **Student photos**: bulk + per-student upload, plus student self-upload with admin approval. | Private storage; pending/approved/rejected; authenticated read only. |
| **D-ENR-23** | **Geofence tagging**: every scan stores distance and inside/outside; admin can calibrate the event geofence. | Add `distanceMeters` + `geofenceStatus` to attendance; event page calibration UI. |
| **D-ENR-24** | **SSOT docs** are a multi-doc pack (SSOT, architecture, decisions, tasks, test plan, runbook). | Each task PR updates the board and the Issue. |
| **D-ENR-25** | **Task IDs continue** from `T-0013`; milestones `M-0002`…`M-0006`. | Keeps the existing AgentOps plan format. |

## Standing constraints inherited from the existing system

- Additive migrations only; no `migrate dev` / `reset` on shared databases.
- Every permission is enforced server-side.
- Never print secrets or real student data.
- New endpoints get unit tests and a live e2e script with throwaway
  `@example.invalid` data and full cleanup.
- The public site is frozen; the parity gate must pass if anything near it
  changes (it should not).
- Only `main` and `develop` deploy. `ssot/enrollment` does not.
